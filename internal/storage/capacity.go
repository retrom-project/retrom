package storage

import (
	"errors"
	"fmt"
	"path/filepath"
	"syscall"

	"retrom/internal/model"
)

// statfs is replaced only by tests that need a deterministic free-space boundary.
var statfs = syscall.Statfs

func (s *Store) FreeBytes() (int64, error) {
	var status syscall.Statfs_t
	if err := statfs(filepath.Join(s.directory, managedZone), &status); err != nil {
		return 0, fmt.Errorf("managed free space: %w", err)
	}
	return int64(status.Bavail) * status.Bsize, nil
}

func diskFailure(action string, err error) error {
	if errors.Is(err, syscall.ENOSPC) || errors.Is(err, syscall.EDQUOT) {
		err = errors.Join(model.ErrStorageFull, err)
	}
	return fmt.Errorf("%s: %w", action, err)
}
