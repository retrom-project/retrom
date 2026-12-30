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
	return s.ensureMediaVariant(ctx, model.CoverSmallThumbnailVariant, sourceKey, sourceSHA256,
		thumbnail.RenderCoverSmall)
}

// EnsureCoverDisplay returns the managed storage key of the 720x1008 q90 WebP cover derivative
// for sourceSHA256, generating and atomically caching it from sourceKey if not already present.
func (s *Store) EnsureCoverDisplay(ctx context.Context, sourceKey, sourceSHA256 string) (string, error) {
	return s.ensureMediaVariant(ctx, model.CoverDisplayVariant, sourceKey, sourceSHA256,
		thumbnail.RenderCoverDisplay)
}

// EnsureScreenshotDisplay returns the managed storage key of the 1280px max-edge q90 WebP
// screenshot derivative for sourceSHA256, generating and atomically caching it if needed.
func (s *Store) EnsureScreenshotDisplay(ctx context.Context, sourceKey, sourceSHA256 string) (string, error) {
	return s.ensureMediaVariant(ctx, model.ScreenshotDisplayVariant, sourceKey, sourceSHA256,
		thumbnail.RenderScreenshotDisplay)
}

func (s *Store) ensureMediaVariant(ctx context.Context, variant, sourceKey, sourceSHA256 string,
	render func(io.ReadSeeker) ([]byte, error),
) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", fmt.Errorf("ensure media %s: %w", variant, err)
	}
	cacheKey, err := model.ThumbnailStorageKey(variant, sourceSHA256)
	if err != nil {
		return "", fmt.Errorf("media %s key: %w", variant, err)
	}
	if s.thumbnailExists(cacheKey) {
		return cacheKey, nil
	}
	writeCtx := context.WithoutCancel(ctx)
	_, err, _ = s.thumbs.Do(cacheKey, func() (any, error) {
		if s.thumbnailExists(cacheKey) {
			return cacheKey, nil
		}
		if buildErr := s.buildMediaVariant(writeCtx, sourceKey, cacheKey, render); buildErr != nil {
			return "", buildErr
		}
		return cacheKey, nil
	})
	if err != nil {
		return "", fmt.Errorf("ensure media %s: %w", variant, err)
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

func (s *Store) buildMediaVariant(ctx context.Context, sourceKey, cacheKey string,
	render func(io.ReadSeeker) ([]byte, error),
) error {
	src, err := s.Read(sourceKey)
	if err != nil {
		return err
	}
	defer closeFile(src)

	rendered, err := render(src)
	if err != nil {
		return fmt.Errorf("render media variant: %w", err)
	}
	if err = s.root.MkdirAll(cacheZone+"/thumbnails/.tmp", 0o700); err != nil {
		return fmt.Errorf("create thumbnail temporary directory: %w", err)
	}
	tempKey := "thumbnails/.tmp/" + uuid.NewString()
	_, err = s.copyPayload(ctx, tempKey, bytes.NewReader(rendered), int64(len(rendered)), true)
	if err != nil {
		return errors.Join(err, s.Remove(tempKey))
	}
	if err = s.publishCacheFile(tempKey, cacheKey); err != nil {
		return errors.Join(err, s.Remove(tempKey))
	}
	return nil
}

func (s *Store) publishCacheFile(temporary, key string) error {
	tempPath, err := resolvePath(temporary)
	if err != nil {
		return err
	}
	targetPath, err := resolvePath(key)
	if err != nil {
		return err
	}
	ownerPath := path.Dir(targetPath)
	if err = s.root.MkdirAll(ownerPath, 0o700); err != nil {
		return diskFailure("create cache directory", err)
	}
	if err = s.syncDirectory(path.Dir(ownerPath)); err != nil {
		return err
	}
	if err = s.root.Rename(tempPath, targetPath); err != nil {
		return diskFailure("publish cache file", err)
	}
	if err = s.syncDirectory(ownerPath); err != nil {
		return err
	}
	return s.syncDirectory(path.Dir(tempPath))
}
