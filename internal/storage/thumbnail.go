package storage

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"path"

	"retrom/internal/format/thumbnail"
	"retrom/internal/model"

	"github.com/google/uuid"
)

// EnsureCoverThumbnail returns the managed storage key of the compact 5:7 cover thumbnail for
// sourceSHA256, generating and atomically caching it from sourceKey if not already present.
func (s *Store) EnsureCoverThumbnail(ctx context.Context, sourceKey, sourceSHA256 string) (string, error) {
	return s.ensureCoverVariant(ctx, model.CoverSmallThumbnailVariant, sourceKey, sourceSHA256,
		thumbnail.RenderCoverSmall)
}

// EnsureCoverOptimized returns the managed storage key of the full-resolution quality-95 WebP
// optimization for a PNG cover, generating and atomically caching it from sourceKey if needed.
// Returns thumbnail.ErrOptimizationSkipped when the source is not eligible or does not shrink.
func (s *Store) EnsureCoverOptimized(ctx context.Context, sourceKey, sourceSHA256 string) (string, error) {
	return s.ensureCoverVariant(ctx, model.CoverOptimizedVariant, sourceKey, sourceSHA256,
		thumbnail.RenderCoverOptimized)
}

func (s *Store) ensureCoverVariant(ctx context.Context, variant, sourceKey, sourceSHA256 string,
	render func(io.ReadSeeker) ([]byte, error),
) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", fmt.Errorf("ensure cover %s: %w", variant, err)
	}
	cacheKey, err := model.ThumbnailStorageKey(variant, sourceSHA256)
	if err != nil {
		return "", fmt.Errorf("cover %s key: %w", variant, err)
	}
	if s.thumbnailExists(cacheKey) {
		return cacheKey, nil
	}
	writeCtx := context.WithoutCancel(ctx)
	_, err, _ = s.thumbs.Do(cacheKey, func() (any, error) {
		if s.thumbnailExists(cacheKey) {
			return cacheKey, nil
		}
		if buildErr := s.buildCoverVariant(writeCtx, sourceKey, cacheKey, render); buildErr != nil {
			return "", buildErr
		}
		return cacheKey, nil
	})
	if err != nil {
		return "", fmt.Errorf("ensure cover %s: %w", variant, err)
	}
	return cacheKey, nil
}

func (s *Store) thumbnailExists(key string) bool {
	physical, err := resolvePath(key)
	if err != nil {
		return false
	}
	info, err := s.root.Stat(physical)
	return err == nil && info.Mode().IsRegular()
}

func (s *Store) buildCoverVariant(ctx context.Context, sourceKey, cacheKey string,
	render func(io.ReadSeeker) ([]byte, error),
) error {
	src, err := s.Read(sourceKey)
	if err != nil {
		return err
	}
	defer closeFile(src)

	rendered, err := render(src)
	if err != nil {
		return fmt.Errorf("render cover variant: %w", err)
	}
	if err = s.root.MkdirAll(cacheZone+"/thumbnails/.tmp", 0o700); err != nil {
		return fmt.Errorf("create thumbnail temporary directory: %w", err)
	}
	tempKey := "thumbnails/.tmp/" + uuid.NewString()
	_, err = s.copyPayload(ctx, tempKey, bytes.NewReader(rendered), int64(len(rendered)), true)
	if err != nil {
		return errors.Join(err, s.Remove(tempKey))
	}
	owner := path.Dir(cacheKey)
	if err = s.publishThumbnail(tempKey, cacheKey, owner); err != nil {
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
