package storage

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"path"

	"retrom/internal/format/thumbnail"
	"retrom/internal/model"

	"github.com/google/uuid"
)

// EnsureCoverThumbnail returns the managed storage key of the compact 5:7 cover thumbnail for
// sourceSHA256, generating and atomically caching it from sourceKey if not already present.
func (s *Store) EnsureCoverThumbnail(ctx context.Context, sourceKey, sourceSHA256 string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", fmt.Errorf("ensure cover thumbnail: %w", err)
	}
	thumbKey, err := model.ThumbnailStorageKey(model.CoverSmallThumbnailVariant, sourceSHA256)
	if err != nil {
		return "", fmt.Errorf("cover thumbnail key: %w", err)
	}
	if s.thumbnailExists(thumbKey) {
		return thumbKey, nil
	}
	writeCtx := context.WithoutCancel(ctx)
	_, err, _ = s.thumbs.Do(thumbKey, func() (any, error) {
		if s.thumbnailExists(thumbKey) {
			return thumbKey, nil
		}
		if buildErr := s.buildCoverThumbnail(writeCtx, sourceKey, thumbKey); buildErr != nil {
			return "", buildErr
		}
		return thumbKey, nil
	})
	if err != nil {
		return "", fmt.Errorf("ensure cover thumbnail: %w", err)
	}
	return thumbKey, nil
}

func (s *Store) thumbnailExists(key string) bool {
	physical, err := resolvePath(key)
	if err != nil {
		return false
	}
	info, err := s.root.Stat(physical)
	return err == nil && info.Mode().IsRegular()
}

func (s *Store) buildCoverThumbnail(ctx context.Context, sourceKey, thumbKey string) error {
	src, err := s.Read(sourceKey)
	if err != nil {
		return err
	}
	defer closeFile(src)

	rendered, err := thumbnail.RenderCoverSmall(src)
	if err != nil {
		return fmt.Errorf("render cover thumbnail: %w", err)
	}
	if err = s.root.MkdirAll(cacheZone+"/thumbnails/.tmp", 0o700); err != nil {
		return fmt.Errorf("create thumbnail temporary directory: %w", err)
	}
	tempKey := "thumbnails/.tmp/" + uuid.NewString()
	_, err = s.copyPayload(ctx, tempKey, bytes.NewReader(rendered), int64(len(rendered)), true)
	if err != nil {
		return errors.Join(err, s.Remove(tempKey))
	}
	owner := path.Dir(thumbKey)
	if err = s.publishThumbnail(tempKey, thumbKey, owner); err != nil {
		return errors.Join(err, s.Remove(tempKey))
	}
	return nil
}

func (s *Store) publishThumbnail(temporary, key, owner string) error {
	tempPath, err := resolvePath(temporary)
	if err != nil {
		return err
	}
	targetPath, err := resolvePath(key)
	if err != nil {
		return err
	}
	ownerPath, err := resolvePath(owner)
	if err != nil {
		return err
	}
	if err = s.root.MkdirAll(ownerPath, 0o700); err != nil {
		return diskFailure("create thumbnail directory", err)
	}
	if err = s.syncDirectory(path.Dir(ownerPath)); err != nil {
		return err
	}
	if err = s.root.Rename(tempPath, targetPath); err != nil {
		return diskFailure("publish cover thumbnail", err)
	}
	if err = s.syncDirectory(ownerPath); err != nil {
		return err
	}
	return s.syncDirectory(path.Dir(tempPath))
}
