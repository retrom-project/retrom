package storage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"

	"retrom/internal/model"
)

const (
	SnapshotPhasePin      = "pin"
	SnapshotPhaseFinalize = "finalize"
	accountLinkKeyName    = "account-link.key"
	accountLinkKeyBytes   = 32
)

// ErrSnapshotConflict reports an incompatible existing snapshot directory for the requested phase.
var ErrSnapshotConflict = errors.New("snapshot durable directory conflicts with phase")

// SnapshotResult summarizes one phase of a two-pass hardlink backup snapshot.
type SnapshotResult struct {
	Phase           string `json:"phase"`
	Output          string `json:"output"`
	LinkedFiles     int64  `json:"linkedFiles"`
	SkippedExisting int64  `json:"skippedExisting"`
	VanishedFiles   int64  `json:"vanishedFiles"`
	LinkKeyCopied   bool   `json:"linkKeyCopied"`
}

// SnapshotDurable hardlinks only durable business assets (games, saves, bios) from managed/
// into <outputDir>/durable/. Run "pin" before pg_dump and "finalize" immediately after pg_dump
// to obtain a frozen, consistent snapshot without stopping live writes.
func (s *Store) SnapshotDurable(ctx context.Context, outputDir, phase string) (SnapshotResult, error) {
	if !model.OneOf(phase, SnapshotPhasePin, SnapshotPhaseFinalize) {
		return SnapshotResult{}, model.ErrInvalid
	}
	absOutput, err := s.validateSnapshotOutput(outputDir)
	if err != nil {
		return SnapshotResult{}, err
	}
	durableDir, err := prepareSnapshotDurableDir(absOutput, phase)
	if err != nil {
		return SnapshotResult{}, err
	}
	result := SnapshotResult{Phase: phase, Output: absOutput}
	for _, kind := range []string{"games", "saves", "bios"} {
		if err = s.linkDurableSubtree(ctx, kind, durableDir, phase, &result); err != nil {
			return result, err
		}
	}
	if phase == SnapshotPhaseFinalize {
		copied, copyErr := s.copyAccountLinkKey(durableDir)
		if copyErr != nil {
			return result, copyErr
		}
		result.LinkKeyCopied = copied
	}
	return result, nil
}

func (s *Store) validateSnapshotOutput(outputDir string) (string, error) {
	absOutput, err := s.validateSnapshotPath(outputDir)
	if err != nil {
		return "", err
	}
	if err = os.MkdirAll(absOutput, 0o700); err != nil {
		return "", fmt.Errorf("create snapshot output: %w", err)
	}
	if err = s.ensureSameSnapshotDevice(absOutput); err != nil {
		return "", err
	}
	return absOutput, nil
}

func (s *Store) validateSnapshotPath(outputDir string) (string, error) {
	if strings.TrimSpace(outputDir) == "" {
		return "", model.ErrInvalid
	}
	absOutput, err := filepath.Abs(outputDir)
	if err != nil {
		return "", fmt.Errorf("resolve snapshot output: %w", err)
	}
	if absOutput == s.directory || isWithinPath(s.directory, absOutput) {
		return "", fmt.Errorf("snapshot output overlaps data root: %w", model.ErrInvalid)
	}
	for _, zone := range []string{managedZone, workZone, cacheZone} {
		zonePath := filepath.Join(s.directory, zone)
		if absOutput == zonePath || isWithinPath(absOutput, zonePath) {
			return "", fmt.Errorf("snapshot output inside %s zone: %w", zone, model.ErrInvalid)
		}
	}
	return absOutput, nil
}

func (s *Store) ensureSameSnapshotDevice(absOutput string) error {
	outputInfo, err := os.Lstat(absOutput)
	if err != nil {
		return fmt.Errorf("stat snapshot output: %w", err)
	}
	if !outputInfo.IsDir() || outputInfo.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("snapshot output must be a real directory: %w", model.ErrInvalid)
	}
	managedInfo, err := s.root.Lstat(managedZone)
	if err != nil {
		return fmt.Errorf("stat managed zone: %w", err)
	}
	outputDev, err := deviceID(outputInfo)
	if err != nil {
		return fmt.Errorf("inspect snapshot device: %w", err)
	}
	managedDev, err := deviceID(managedInfo)
	if err != nil {
		return fmt.Errorf("inspect managed device: %w", err)
	}
	if outputDev != managedDev {
		return ErrCrossDevice
	}
	return nil
}

func isWithinPath(candidate, ancestor string) bool {
	rel, err := filepath.Rel(ancestor, candidate)
	if err != nil {
		return false
	}
	return rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func prepareSnapshotDurableDir(absOutput, phase string) (string, error) {
	durableDir := filepath.Join(absOutput, "durable")
	if phase == SnapshotPhasePin {
		err := os.Mkdir(durableDir, 0o700)
		if errors.Is(err, os.ErrExist) {
			return "", fmt.Errorf("pin requires fresh durable directory: %w", ErrSnapshotConflict)
		}
		if err != nil {
			return "", fmt.Errorf("create snapshot durable directory: %w", err)
		}
		return durableDir, nil
	}
	info, err := os.Lstat(durableDir)
	if errors.Is(err, os.ErrNotExist) {
		return "", fmt.Errorf("finalize requires prior pin directory: %w", ErrSnapshotConflict)
	}
	if err != nil {
		return "", fmt.Errorf("stat snapshot durable directory: %w", err)
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return "", fmt.Errorf("snapshot durable path must be a directory: %w", ErrSnapshotConflict)
	}
	return durableDir, nil
}

func (s *Store) linkDurableSubtree(ctx context.Context, kind, durableDir, phase string,
	result *SnapshotResult,
) error {
	return s.walkSnapshotDir(ctx, managedZone+"/"+kind, kind, durableDir, phase, 0, result)
}

func (s *Store) walkSnapshotDir(ctx context.Context, physicalDir, logicalDir, durableDir, phase string,
	depth int, result *SnapshotResult,
) error {
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("snapshot cancelled: %w", err)
	}
	if depth > 32 {
		return fmt.Errorf("managed directory depth exceeded: %w", model.ErrInvalid)
	}
	info, err := s.root.Lstat(physicalDir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("stat durable directory: %w", err)
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("durable path must be a real directory: %w", model.ErrInvalid)
	}
	dir, err := s.root.Open(physicalDir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("open durable directory: %w", err)
	}
	defer closeFile(dir)
	for {
		entries, readErr := dir.ReadDir(256)
		if errors.Is(readErr, os.ErrNotExist) {
			return nil
		}
		for _, entry := range entries {
			if err = s.handleSnapshotEntry(ctx, physicalDir, logicalDir, durableDir, phase, depth, entry, result); err != nil {
				return err
			}
		}
		if errors.Is(readErr, io.EOF) {
			return nil
		}
		if readErr != nil {
			return fmt.Errorf("read durable directory: %w", readErr)
		}
	}
}

func (s *Store) handleSnapshotEntry(ctx context.Context, physicalDir, logicalDir, durableDir, phase string,
	depth int, entry os.DirEntry, result *SnapshotResult,
) error {
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("snapshot cancelled: %w", err)
	}
	name := entry.Name()
	if entry.Type()&os.ModeSymlink != 0 {
		return fmt.Errorf("symlink forbidden in durable storage: %w", model.ErrInvalid)
	}
	childPhysical := path.Join(physicalDir, name)
	childLogical := path.Join(logicalDir, name)
	if entry.IsDir() {
		return s.walkSnapshotDir(ctx, childPhysical, childLogical, durableDir, phase, depth+1, result)
	}
	return s.linkSnapshotFile(childPhysical, childLogical, durableDir, phase, result)
}

func (s *Store) linkSnapshotFile(physical, logical, durableDir, phase string, result *SnapshotResult) error {
	srcInfo, err := s.root.Lstat(physical)
	if errors.Is(err, os.ErrNotExist) {
		result.VanishedFiles++
		return nil
	}
	if err != nil {
		return fmt.Errorf("stat durable file: %w", err)
	}
	if !srcInfo.Mode().IsRegular() || srcInfo.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("non-regular entry in durable storage: %w", model.ErrInvalid)
	}
	dst := filepath.Join(durableDir, filepath.FromSlash(logical))
	if err = os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return fmt.Errorf("create snapshot parent directory: %w", err)
	}
	src := filepath.Join(s.directory, filepath.FromSlash(physical))
	err = os.Link(src, dst)
	if err == nil {
		result.LinkedFiles++
		return nil
	}
	if errors.Is(err, os.ErrNotExist) {
		result.VanishedFiles++
		return nil
	}
	if errors.Is(err, os.ErrExist) {
		return verifyExistingSnapshotLink(srcInfo, dst, phase, result)
	}
	return fmt.Errorf("hardlink durable file: %w", err)
}

func verifyExistingSnapshotLink(srcInfo os.FileInfo, dst, phase string, result *SnapshotResult) error {
	if phase != SnapshotPhaseFinalize {
		return fmt.Errorf("unexpected existing file during pin: %w", ErrSnapshotConflict)
	}
	dstInfo, err := os.Lstat(dst)
	if err != nil {
		return fmt.Errorf("stat existing snapshot file: %w", err)
	}
	if !dstInfo.Mode().IsRegular() || dstInfo.Mode()&os.ModeSymlink != 0 || !os.SameFile(srcInfo, dstInfo) {
		return fmt.Errorf("existing snapshot entry does not match durable inode: %w", ErrSnapshotConflict)
	}
	result.SkippedExisting++
	return nil
}

func (s *Store) copyAccountLinkKey(durableDir string) (bool, error) {
	info, err := s.root.Lstat(accountLinkKeyName)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("stat account link key: %w", err)
	}
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 || info.Size() != accountLinkKeyBytes {
		return false, fmt.Errorf("invalid account link key: %w", model.ErrInvalid)
	}
	src, err := s.root.Open(accountLinkKeyName)
	if err != nil {
		return false, fmt.Errorf("open account link key: %w", err)
	}
	defer closeFile(src)
	data, err := io.ReadAll(io.LimitReader(src, accountLinkKeyBytes+1))
	if err != nil {
		return false, fmt.Errorf("read account link key: %w", err)
	}
	if len(data) != accountLinkKeyBytes {
		return false, fmt.Errorf("account link key size changed: %w", model.ErrInvalid)
	}
	target := filepath.Join(durableDir, accountLinkKeyName)
	temp := target + ".tmp"
	out, err := os.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return false, fmt.Errorf("create snapshot account link key: %w", err)
	}
	_, writeErr := out.Write(data)
	syncErr := out.Sync()
	closeErr := out.Close()
	if err = errors.Join(writeErr, syncErr, closeErr); err != nil {
		_ = os.Remove(temp)
		return false, fmt.Errorf("write snapshot account link key: %w", err)
	}
	if err = os.Rename(temp, target); err != nil {
		_ = os.Remove(temp)
		return false, fmt.Errorf("publish snapshot account link key: %w", err)
	}
	return true, nil
}
