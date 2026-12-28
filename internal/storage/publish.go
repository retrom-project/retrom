package storage

import (
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"

	"retrom/internal/model"
)

// PublishAtKey atomically moves a staged file (logical key under "temporary/" or "backup-restore/")
// into an exact durable library target key under "games/" or "bios/", replacing any existing regular file.
func (s *Store) PublishAtKey(stagedKey, targetKey string) error {
	if !strings.HasPrefix(stagedKey, "temporary/") && !strings.HasPrefix(stagedKey, "backup-restore/") {
		return model.ErrInvalid
	}
	if !isRestorableLibraryKey(targetKey) {
		return model.ErrInvalid
	}
	tempPath, err := resolvePath(stagedKey)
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

// BackupRestoreDir ensures work/backup-restore/<jobID> exists and returns its absolute path.
func (s *Store) BackupRestoreDir(jobID string) (string, error) {
	if !model.UUID(jobID) {
		return "", model.ErrInvalid
	}
	rel := workZone + "/backup-restore/" + jobID
	if err := s.root.MkdirAll(rel, 0o700); err != nil {
		return "", diskFailure("create backup restore directory", err)
	}
	return filepath.Join(s.directory, filepath.FromSlash(rel)), nil
}

// PromoteTemporaryToBackupRestore atomically moves a temporary file (logical key under "temporary/")
// into work/backup-restore/<jobID>/<filename>, returning its logical key and absolute path.
func (s *Store) PromoteTemporaryToBackupRestore(tempKey, jobID, filename string) (string, string, error) {
	if !strings.HasPrefix(tempKey, "temporary/") || !model.UUID(jobID) || !isSimpleFilename(filename) {
		return "", "", model.ErrInvalid
	}
	tempPath, err := resolvePath(tempKey)
	if err != nil {
		return "", "", err
	}
	destKey := "backup-restore/" + jobID + "/" + filename
	destPath, err := resolvePath(destKey)
	if err != nil {
		return "", "", err
	}
	if err = s.root.MkdirAll(path.Dir(destPath), 0o700); err != nil {
		return "", "", diskFailure("create backup restore job directory", err)
	}
	if err = s.root.Rename(tempPath, destPath); err != nil {
		return "", "", diskFailure("promote backup restore file", err)
	}
	if err = s.syncDirectory(path.Dir(destPath)); err != nil {
		return "", "", err
	}
	return destKey, filepath.Join(s.directory, filepath.FromSlash(destPath)), nil
}

// BackupRestoreAbsolutePath resolves a logical key under "backup-restore/" to its absolute disk path.
func (s *Store) BackupRestoreAbsolutePath(key string) (string, error) {
	if !strings.HasPrefix(key, "backup-restore/") {
		return "", model.ErrInvalid
	}
	physical, err := resolvePath(key)
	if err != nil {
		return "", err
	}
	return filepath.Join(s.directory, filepath.FromSlash(physical)), nil
}

// RemoveBackupRestoreDir deletes work/backup-restore/<jobID> and all staged files within it.
func (s *Store) RemoveBackupRestoreDir(jobID string) error {
	if !model.UUID(jobID) {
		return model.ErrInvalid
	}
	if err := s.root.RemoveAll(workZone + "/backup-restore/" + jobID); err != nil {
		return fmt.Errorf("remove backup restore directory %s: %w", jobID, err)
	}
	return nil
}

// PruneBackupRestoreDirs removes all subdirectories under work/backup-restore/ except those in keepJobIDs.
func (s *Store) PruneBackupRestoreDirs(keepJobIDs map[string]struct{}) error {
	base := filepath.Join(s.directory, workZone, "backup-restore")
	entries, err := os.ReadDir(base)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read backup restore directory: %w", err)
	}
	for _, entry := range entries {
		name := entry.Name()
		if _, keep := keepJobIDs[name]; keep {
			continue
		}
		if rmErr := s.root.RemoveAll(workZone + "/backup-restore/" + name); rmErr != nil {
			return fmt.Errorf("prune backup restore entry %s: %w", name, rmErr)
		}
	}
	return nil
}

func isSimpleFilename(name string) bool {
	return name != "" && name != "." && name != ".." && !strings.ContainsAny(name, "/\\")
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
