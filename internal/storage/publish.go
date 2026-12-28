package storage

import (
	"errors"
	"fmt"
	"os"
	"path"
	"strings"

	"retrom/internal/model"
)

// PublishAtKey atomically moves a temporary file (logical key under "temporary/") into an exact
// durable library target key under "games/" or "bios/", replacing any existing regular file at targetKey.
func (s *Store) PublishAtKey(temporaryKey, targetKey string) error {
	if !strings.HasPrefix(temporaryKey, "temporary/") {
		return model.ErrInvalid
	}
	if !isRestorableLibraryKey(targetKey) {
		return model.ErrInvalid
	}
	tempPath, err := resolvePath(temporaryKey)
	if err != nil {
		return err
	}
	targetPath, err := resolvePath(targetKey)
	if err != nil {
		return err
	}
	if err = s.ensureTargetNotSymlink(targetPath); err != nil {
		return err
	}
	ownerDir := path.Dir(targetPath)
	if err = s.root.MkdirAll(ownerDir, 0o700); err != nil {
		return diskFailure("create restore owner directory", err)
	}
	if err = s.syncDirectory(path.Dir(ownerDir)); err != nil {
		return err
	}
	if err = s.syncDirectory(path.Dir(path.Dir(ownerDir))); err != nil {
		return err
	}
	if err = s.root.Rename(tempPath, targetPath); err != nil {
		return diskFailure("publish restored file", err)
	}
	if err = s.syncDirectory(ownerDir); err != nil {
		return err
	}
	return s.syncDirectory(path.Dir(tempPath))
}

func (s *Store) ensureTargetNotSymlink(targetPath string) error {
	info, err := s.root.Lstat(targetPath)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("stat restore target: %w", err)
	}
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("restore target is not a regular file: %w", model.ErrInvalid)
	}
	return nil
}

func isRestorableLibraryKey(key string) bool {
	if !SafeRelative(key) {
		return false
	}
	parts := strings.Split(key, "/")
	if len(parts) != 3 {
		return false
	}
	if !model.OneOf(parts[0], "games", "bios") {
		return false
	}
	return model.UUID(parts[1]) && model.UUID(parts[2])
}
