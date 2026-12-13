package storage

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path"
	"strings"

	"retrom/internal/model"

	"github.com/google/uuid"
)

// StageOrigin accepts an outer archive's project-sized bytes without widening the
// limits used for logical content, saves or BIOS. The size is checked by the caller.
func (s *Store) StageOrigin(ctx context.Context, operation string, reader io.Reader, size int64) (File, error) {
	if size < 0 || size > MaximumPackageSize {
		return File{}, model.ErrInvalid
	}
	free, err := s.FreeBytes()
	if err != nil {
		return File{}, err
	}
	if free < size+1024*1024*1024 {
		return File{}, model.ErrStorageFull
	}
	file, err := s.stageLimit(ctx, operation, reader, size)
	if err == nil && file.Size != size {
		err = fmt.Errorf("original source size changed: %w", model.ErrInvalid)
	}
	return file, err
}

// InspectOrigin validates the canonical attachment path without following
// symlinks and reports its on-disk byte size when present.
func (s *Store) InspectOrigin(gameID, fileID string) (int64, bool, error) {
	key, err := model.OriginStorageKey(gameID, fileID)
	if err != nil {
		return 0, false, fmt.Errorf("original owner: %w", err)
	}
	physical, err := resolvePath(key)
	if err != nil {
		return 0, false, fmt.Errorf("original path: %w", err)
	}
	err = s.originParents(gameID, false)
	if errors.Is(err, os.ErrNotExist) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, err
	}
	dirInfo, err := s.root.Lstat(path.Dir(physical))
	if errors.Is(err, os.ErrNotExist) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, fmt.Errorf("stat original directory: %w", err)
	}
	if !dirInfo.IsDir() || dirInfo.Mode()&os.ModeSymlink != 0 {
		return 0, false, model.ErrInvalid
	}
	fileInfo, err := s.root.Lstat(physical)
	if errors.Is(err, os.ErrNotExist) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, fmt.Errorf("stat original attachment: %w", err)
	}
	if !fileInfo.Mode().IsRegular() || fileInfo.Mode()&os.ModeSymlink != 0 {
		return 0, false, model.ErrInvalid
	}
	return fileInfo.Size(), true, nil
}

// PublishOrigin consumes operation-owned staging after the result row's ID is known.
// An exclusive attachment directory prevents overwriting another row's original.
func (s *Store) PublishOrigin(ctx context.Context, gameID, fileID, logical string,
	staged File,
) (*model.OriginGameInfo, error) {
	key, err := model.OriginStorageKey(gameID, fileID)
	if err != nil {
		return nil, fmt.Errorf("original owner: %w", err)
	}
	info := &model.OriginGameInfo{StorageKey: key, LogicalKey: logical, SizeBytes: staged.Size, SHA256: staged.SHA256}
	test := model.GameFile{
		ID: fileID, Role: "project_package",
		ExtInfo: model.GameFileTabExtInfo{ConversionInfo: &model.GameFileConversionInfo{OriginInfo: info}},
	}
	parts := strings.Split(staged.Key, "/")
	if model.ValidateGameFileExtInfo(gameID, test) != nil || len(parts) != 3 || parts[0] != "temporary" ||
		!model.UUID(parts[1]) || !model.UUID(parts[2]) {
		return nil, model.ErrInvalid
	}
	if err = ctx.Err(); err != nil {
		return nil, fmt.Errorf("publish original cancelled: %w", err)
	}
	if err = s.syncOrigin(ctx, staged); err != nil {
		return nil, err
	}
	owner := path.Dir(key)
	ownerPhysical, err := resolvePath(owner)
	if err != nil {
		return nil, err
	}
	if err = s.originParents(gameID, true); err != nil {
		return nil, err
	}
	if err = s.root.Mkdir(ownerPhysical, 0o700); err != nil {
		return nil, diskFailure("create original owner", err)
	}
	if err = s.publish(staged.Key, key, owner); err != nil {
		return nil, errors.Join(err, s.RemoveOrigin(gameID, fileID))
	}
	// Persist every newly created ancestor, including games/<id> itself.
	for _, directory := range []string{managedZone + "/games/" + gameID, managedZone + "/games", managedZone} {
		if err = s.syncDirectory(directory); err != nil {
			return nil, errors.Join(err, s.RemoveOrigin(gameID, fileID))
		}
	}
	return info, nil
}

func (s *Store) syncOrigin(ctx context.Context, staged File) error {
	f, err := s.Read(staged.Key)
	if err != nil {
		return err
	}
	defer closeFile(f)
	info, err := f.Stat()
	if err != nil {
		return fmt.Errorf("stat original staging: %w", err)
	}
	if !info.Mode().IsRegular() || info.Size() != staged.Size {
		return model.ErrInvalid
	}
	hash := sha256.New()
	reader := io.LimitReader(&contextReader{ctx: ctx, reader: f}, staged.Size+1)
	size, err := io.Copy(hash, reader)
	if err != nil {
		return fmt.Errorf("verify original staging: %w", err)
	}
	if size != staged.Size || hex.EncodeToString(hash.Sum(nil)) != staged.SHA256 {
		return fmt.Errorf("original staging changed: %w", model.ErrInvalid)
	}
	if err = f.Sync(); err != nil {
		return diskFailure("sync original", err)
	}
	return nil
}

func (s *Store) RemoveOrigin(gameID, fileID string) error {
	key, err := model.OriginStorageKey(gameID, fileID)
	if err != nil {
		return fmt.Errorf("original owner: %w", err)
	}
	physical, err := resolvePath(key)
	if err != nil {
		return fmt.Errorf("original path: %w", err)
	}
	if err = s.originParents(gameID, false); errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	if err = s.root.RemoveAll(path.Dir(physical)); err != nil {
		return fmt.Errorf("remove original attachment: %w", err)
	}
	for _, directory := range []string{
		managedZone + "/games/" + gameID + "/origins",
		managedZone + "/games/" + gameID,
	} {
		if err = s.removeEmptyDirectory(directory); err != nil {
			return err
		}
	}
	return nil
}

// Original attachments may not traverse a symlink into another owner's tree.
func (s *Store) originParents(gameID string, create bool) error {
	for _, directory := range []string{
		managedZone,
		managedZone + "/games",
		managedZone + "/games/" + gameID,
		managedZone + "/games/" + gameID + "/origins",
	} {
		if create {
			if err := s.root.Mkdir(directory, 0o700); err != nil && !errors.Is(err, os.ErrExist) {
				return diskFailure("create original parent", err)
			}
		}
		info, err := s.root.Lstat(directory)
		if err != nil {
			return fmt.Errorf("stat original parent: %w", err)
		}
		if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return model.ErrInvalid
		}
	}
	return nil
}

// CopyOrigin gives a replacement physical row its own bytes, leaving the source
// row and its retirement grace independent of the new row.
func (s *Store) CopyOrigin(ctx context.Context, gameID string, source model.GameFile,
	targetID string,
) (*model.GameFileConversionInfo, error) {
	if err := model.ValidateGameFileExtInfo(gameID, source); err != nil {
		return nil, fmt.Errorf("original source: %w", err)
	}
	conversion := source.ExtInfo.ConversionInfo
	if conversion == nil || conversion.OriginInfo == nil {
		return conversion, nil
	}
	original := conversion.OriginInfo
	if err := s.originParents(gameID, false); err != nil {
		return nil, err
	}
	originalPhysical, err := resolvePath(original.StorageKey)
	if err != nil {
		return nil, err
	}
	for _, key := range []string{path.Dir(originalPhysical), originalPhysical} {
		info, err := s.root.Lstat(key)
		if err != nil {
			return nil, fmt.Errorf("stat original attachment: %w", err)
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return nil, model.ErrInvalid
		}
	}
	reader, err := s.Read(original.StorageKey)
	if err != nil {
		return nil, err
	}
	defer closeFile(reader)
	operation := uuid.NewString()
	defer func() {
		if removeErr := s.RemoveTemporary("temporary/" + operation); removeErr != nil {
			slog.Error("remove original copy staging", "error", removeErr)
		}
	}()
	staged, err := s.StageOrigin(ctx, operation, reader, original.SizeBytes)
	if err != nil {
		return nil, err
	}
	if staged.SHA256 != original.SHA256 {
		return nil, fmt.Errorf("original attachment changed: %w", model.ErrInvalid)
	}
	info, err := s.PublishOrigin(ctx, gameID, targetID, original.LogicalKey, staged)
	if err != nil {
		return nil, err
	}
	return &model.GameFileConversionInfo{OriginInfo: info, Fingerprint: conversion.Fingerprint}, nil
}
