package backup

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"strings"

	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/storage"
)

const (
	verifyPageSize  = 1000
	maxVerifyIssues = 100
)

// ErrVerificationFailed is returned alongside a populated VerifyReport when any active
// database reference fails durability verification.
var ErrVerificationFailed = errors.New("backup durability verification failed")

type Service struct {
	Repository *persistence.Repository
	Storage    *storage.Store
}

type VerifyIssue struct {
	Table      string `json:"table"`
	RowID      string `json:"rowId"`
	Kind       string `json:"kind"`
	StorageKey string `json:"storageKey"`
	Reason     string `json:"reason"`
}

type VerifyReport struct {
	DurableDir      string        `json:"durableDir"`
	VerifySHA256    bool          `json:"verifySha256"`
	OK              bool          `json:"ok"`
	CheckedFiles    int64         `json:"checkedFiles"`
	VerifiedBytes   int64         `json:"verifiedBytes"`
	MissingFiles    int64         `json:"missingFiles"`
	InvalidFiles    int64         `json:"invalidFiles"`
	CorruptedFiles  int64         `json:"corruptedFiles"`
	TruncatedIssues bool          `json:"truncatedIssues,omitempty"`
	Issues          []VerifyIssue `json:"issues,omitempty"`
}

func (s *Service) Snapshot(ctx context.Context, outputDir, phase string) (storage.SnapshotResult, error) {
	if s.Storage == nil {
		return storage.SnapshotResult{}, model.ErrInvalid
	}
	result, err := s.Storage.SnapshotDurable(ctx, outputDir, phase)
	if err != nil {
		return result, fmt.Errorf("backup snapshot: %w", err)
	}
	return result, nil
}

// Verify checks every active durable payload reference in PostgreSQL against durableDir
// (defaulting to the live managed/ zone when durableDir is empty).
func (s *Service) Verify(ctx context.Context, durableDir string, verifySHA256 bool) (VerifyReport, error) {
	if s.Repository == nil {
		return VerifyReport{}, model.ErrInvalid
	}
	if durableDir == "" {
		if s.Storage == nil {
			return VerifyReport{}, model.ErrInvalid
		}
		durableDir = s.Storage.ManagedRoot()
	}
	root, err := os.OpenRoot(durableDir)
	if err != nil {
		return VerifyReport{DurableDir: durableDir, VerifySHA256: verifySHA256},
			fmt.Errorf("open durable directory: %w", err)
	}
	defer closeRoot(root)
	report := VerifyReport{DurableDir: durableDir, VerifySHA256: verifySHA256}
	for _, table := range []string{
		"game_file_tab", "game_media_tab", "bios_file_tab", "save_tab",
		"game_translation_tab", "game_translation_source_tab",
	} {
		if err = s.verifyTable(ctx, root, table, verifySHA256, &report); err != nil {
			return report, err
		}
	}
	report.OK = report.MissingFiles == 0 && report.InvalidFiles == 0 && report.CorruptedFiles == 0
	if !report.OK {
		return report, ErrVerificationFailed
	}
	return report, nil
}

func (s *Service) verifyTable(ctx context.Context, root *os.Root, table string, verifySHA256 bool,
	report *VerifyReport,
) error {
	after := ""
	for {
		if err := ctx.Err(); err != nil {
			return fmt.Errorf("verify cancelled: %w", err)
		}
		refs, next, err := s.Repository.ActiveBackupReferences(ctx, table, after, verifyPageSize)
		if err != nil {
			return fmt.Errorf("read backup references: %w", err)
		}
		for _, ref := range refs {
			if err = verifyRef(ctx, root, ref, verifySHA256, report); err != nil {
				return err
			}
		}
		if next == "" {
			return nil
		}
		after = next
	}
}

func verifyRef(ctx context.Context, root *os.Root, ref model.BackupFileRef, verifySHA256 bool,
	report *VerifyReport,
) error {
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("verify cancelled: %w", err)
	}
	report.CheckedFiles++
	if !isDurableStorageKey(ref.StorageKey) {
		report.InvalidFiles++
		recordIssue(report, ref, "invalid_key")
		return nil
	}
	info, err := root.Lstat(ref.StorageKey)
	if errors.Is(err, os.ErrNotExist) {
		report.MissingFiles++
		recordIssue(report, ref, "missing")
		return nil
	}
	if err != nil {
		return fmt.Errorf("stat durable reference %s: %w", ref.StorageKey, err)
	}
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		report.InvalidFiles++
		recordIssue(report, ref, "non_regular")
		return nil
	}
	if !sizeMatches(ref.SizeBytes, info.Size()) {
		report.CorruptedFiles++
		recordIssue(report, ref, "size_mismatch")
		return nil
	}
	if verifySHA256 && ref.SHA256 != "" {
		digest, hashErr := hashRootFile(ctx, root, ref.StorageKey)
		if hashErr != nil {
			return hashErr
		}
		if digest != ref.SHA256 {
			report.CorruptedFiles++
			recordIssue(report, ref, "sha256_mismatch")
			return nil
		}
	}
	report.VerifiedBytes += info.Size()
	return nil
}

func isDurableStorageKey(key string) bool {
	if !storage.SafeRelative(key) {
		return false
	}
	top, _, hasSlash := strings.Cut(key, "/")
	return hasSlash && model.OneOf(top, "games", "saves", "bios")
}

func sizeMatches(expected, actual int64) bool {
	if expected < 0 {
		return actual > 0
	}
	return actual == expected
}

func recordIssue(report *VerifyReport, ref model.BackupFileRef, reason string) {
	if len(report.Issues) >= maxVerifyIssues {
		report.TruncatedIssues = true
		return
	}
	report.Issues = append(report.Issues, VerifyIssue{
		Table: ref.Table, RowID: ref.RowID, Kind: ref.Kind,
		StorageKey: ref.StorageKey, Reason: reason,
	})
}

func hashRootFile(ctx context.Context, root *os.Root, key string) (string, error) {
	file, err := root.Open(key)
	if err != nil {
		return "", fmt.Errorf("open durable file %s: %w", key, err)
	}
	defer closeFile(file)
	digest := sha256.New()
	buffer := make([]byte, 64*1024)
	for {
		if err = ctx.Err(); err != nil {
			return "", fmt.Errorf("hash cancelled: %w", err)
		}
		count, readErr := file.Read(buffer)
		if count > 0 {
			_, _ = digest.Write(buffer[:count])
		}
		if errors.Is(readErr, io.EOF) {
			return hex.EncodeToString(digest.Sum(nil)), nil
		}
		if readErr != nil {
			return "", fmt.Errorf("read durable file %s: %w", key, readErr)
		}
	}
}

func closeRoot(root *os.Root) {
	if err := root.Close(); err != nil {
		slog.Error("close backup durable root", "error", err)
	}
}

func closeFile(file io.Closer) {
	if err := file.Close(); err != nil {
		slog.Error("close backup file", "error", err)
	}
}
