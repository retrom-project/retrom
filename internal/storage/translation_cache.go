package storage

import (
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"

	"github.com/andybalholm/brotli"
	"github.com/google/uuid"

	"retrom/internal/model"
)

const (
	translationEncodingBrotli = "br"
	translationEncodingGzip   = "gzip"
	translationBrotliLevel    = 5
	translationSkipSuffix     = ".skip"
)

// StoreTranslationTextHook atomically copies and publishes a precompiled .rthk binary
// into cache/translations/texthook/<aa>/<sourceSHA256>.rthk and caches its metadata.
func (s *Store) StoreTranslationTextHook(
	ctx context.Context, sourceSHA256, compiledAbsPath string,
) (File, error) {
	if err := ctx.Err(); err != nil {
		return File{}, fmt.Errorf("store translation texthook: %w", err)
	}
	cacheKey, err := model.TranslationCacheKey(model.TranslationTextHookVariant, sourceSHA256)
	if err != nil {
		return File{}, fmt.Errorf("translation texthook key: %w", err)
	}
	src, err := os.Open(compiledAbsPath)
	if err != nil {
		return File{}, fmt.Errorf("open compiled translation hook: %w", err)
	}
	defer closeFile(src)
	info, err := src.Stat()
	if err != nil {
		return File{}, fmt.Errorf("stat compiled translation hook: %w", err)
	}
	if !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > model.MaximumTranslationBytes {
		return File{}, model.ErrInvalid
	}
	if err = s.ensureTranslationTmpDir(); err != nil {
		return File{}, err
	}
	tempKey := "translations/.tmp/" + uuid.NewString() + ".rthk"
	copied, err := s.copyPayload(ctx, tempKey, src, model.MaximumTranslationBytes, true)
	if err != nil {
		return File{}, errors.Join(err, s.Remove(tempKey))
	}
	if err = s.publishCacheFile(tempKey, cacheKey); err != nil {
		return File{}, errors.Join(err, s.Remove(tempKey))
	}
	result := File{Key: cacheKey, Size: copied.Size, SHA256: copied.SHA256}
	s.putTranslationMeta(cacheKey, result)
	return result, nil
}

// EnsureTranslationTextHook returns cached .rthk metadata for sourceSHA256,
// hashing an existing on-disk file after restart or singleflight-compiling from sourceKey.
// Returns a zero-size File when compile completes without producing a non-empty binary.
func (s *Store) EnsureTranslationTextHook(
	ctx context.Context, sourceKey, sourceSHA256 string,
	compile func(ctx context.Context, srcAbs, dstAbs string) error,
) (File, error) {
	if err := ctx.Err(); err != nil {
		return File{}, fmt.Errorf("ensure translation texthook: %w", err)
	}
	cacheKey, err := model.TranslationCacheKey(model.TranslationTextHookVariant, sourceSHA256)
	if err != nil {
		return File{}, fmt.Errorf("translation texthook key: %w", err)
	}
	if cached, ok := s.cachedTranslationMeta(cacheKey); ok {
		return cached, nil
	}
	writeCtx := context.WithoutCancel(ctx)
	value, err, _ := s.transCache.Do(cacheKey, func() (any, error) {
		if cached, ok := s.cachedTranslationMeta(cacheKey); ok {
			return cached, nil
		}
		if existing, ok, readErr := s.reopenTranslationTextHook(writeCtx, cacheKey); readErr != nil {
			return File{}, readErr
		} else if ok {
			return existing, nil
		}
		return s.compileTranslationTextHook(writeCtx, sourceKey, cacheKey, compile)
	})
	if err != nil {
		return File{}, fmt.Errorf("ensure translation texthook: %w", err)
	}
	result, ok := value.(File)
	if !ok {
		return File{}, model.ErrInvalid
	}
	return result, nil
}

// EnsureTranslationCompressed returns the cache key of a Brotli (level 5) or gzip
// representation of sourceKey under cache/translations/<variant>/<aa>/<sourceSHA256><ext>.
// Returns ("", false, nil) when compression does not shrink the payload by at least 5%.
func (s *Store) EnsureTranslationCompressed(
	ctx context.Context, sourceKey, variantPrefix, encoding, sourceSHA256 string, rawSize int64,
) (string, bool, error) {
	if err := ctx.Err(); err != nil {
		return "", false, fmt.Errorf("ensure compressed translation: %w", err)
	}
	if rawSize <= 0 || rawSize > model.MaximumTranslationBytes {
		return "", false, model.ErrInvalid
	}
	variant, ok := translationCompressedVariant(variantPrefix, encoding)
	if !ok {
		return "", false, model.ErrInvalid
	}
	cacheKey, err := model.TranslationCacheKey(variant, sourceSHA256)
	if err != nil {
		return "", false, fmt.Errorf("compressed translation key: %w", err)
	}
	skipKey := cacheKey + translationSkipSuffix
	if s.cacheFileExists(cacheKey) {
		return cacheKey, true, nil
	}
	if s.cacheFileExists(skipKey) {
		return "", false, nil
	}
	writeCtx := context.WithoutCancel(ctx)
	value, err, _ := s.transCache.Do(cacheKey, func() (any, error) {
		if s.cacheFileExists(cacheKey) {
			return cacheKey, nil
		}
		if s.cacheFileExists(skipKey) {
			return "", nil
		}
		return s.buildTranslationCompressed(writeCtx, sourceKey, cacheKey, skipKey, encoding, rawSize)
	})
	if err != nil {
		return "", false, fmt.Errorf("ensure compressed translation: %w", err)
	}
	resolved, ok := value.(string)
	if !ok || resolved == "" {
		return "", false, nil
	}
	return resolved, true, nil
}

func (s *Store) ensureTranslationTmpDir() error {
	if err := s.root.MkdirAll(cacheZone+"/translations/.tmp", 0o700); err != nil {
		return fmt.Errorf("create translation cache temporary directory: %w", err)
	}
	return nil
}

func (s *Store) cacheFileExists(key string) bool {
	return s.thumbnailExists(key)
}

func (s *Store) putTranslationMeta(key string, file File) {
	s.transMu.Lock()
	if s.transMeta == nil {
		s.transMeta = make(map[string]File)
	}
	s.transMeta[key] = file
	s.transMu.Unlock()
}

func (s *Store) deleteTranslationMeta(key string) {
	s.transMu.Lock()
	delete(s.transMeta, key)
	s.transMu.Unlock()
}

func (s *Store) cachedTranslationMeta(cacheKey string) (File, bool) {
	s.transMu.RLock()
	cached, ok := s.transMeta[cacheKey]
	s.transMu.RUnlock()
	if !ok {
		return File{}, false
	}
	if !s.cacheFileExists(cacheKey) {
		s.deleteTranslationMeta(cacheKey)
		return File{}, false
	}
	return cached, true
}

func (s *Store) reopenTranslationTextHook(ctx context.Context, cacheKey string) (File, bool, error) {
	if !s.cacheFileExists(cacheKey) {
		return File{}, false, nil
	}
	measured, err := s.measureTranslationFile(ctx, cacheKey, false)
	if errors.Is(err, os.ErrNotExist) {
		return File{}, false, nil
	}
	if err != nil {
		return File{}, false, err
	}
	if measured.Size == 0 {
		_ = s.Remove(cacheKey)
		return File{}, false, nil
	}
	result := File{Key: cacheKey, Size: measured.Size, SHA256: measured.SHA256}
	s.putTranslationMeta(cacheKey, result)
	return result, true, nil
}

func (s *Store) compileTranslationTextHook(
	ctx context.Context, sourceKey, cacheKey string,
	compile func(ctx context.Context, srcAbs, dstAbs string) error,
) (File, error) {
	if compile == nil {
		return File{}, model.ErrInvalid
	}
	srcAbs, err := s.Absolute(sourceKey)
	if err != nil {
		return File{}, err
	}
	if err = s.ensureTranslationTmpDir(); err != nil {
		return File{}, err
	}
	tempKey := "translations/.tmp/" + uuid.NewString() + ".rthk"
	dstAbs, err := s.Absolute(tempKey)
	if err != nil {
		return File{}, err
	}
	if err = compile(ctx, srcAbs, dstAbs); err != nil {
		return File{}, errors.Join(err, s.Remove(tempKey))
	}
	measured, err := s.measureTranslationFile(ctx, tempKey, true)
	if errors.Is(err, os.ErrNotExist) {
		return File{}, nil
	}
	if err != nil {
		return File{}, errors.Join(err, s.Remove(tempKey))
	}
	if measured.Size == 0 {
		return File{}, s.Remove(tempKey)
	}
	if err = s.publishCacheFile(tempKey, cacheKey); err != nil {
		return File{}, errors.Join(err, s.Remove(tempKey))
	}
	result := File{Key: cacheKey, Size: measured.Size, SHA256: measured.SHA256}
	s.putTranslationMeta(cacheKey, result)
	return result, nil
}

func (s *Store) measureTranslationFile(ctx context.Context, key string, syncFile bool) (File, error) {
	physical, err := resolvePath(key)
	if err != nil {
		return File{}, err
	}
	file, err := s.root.Open(physical)
	if err != nil {
		return File{}, fmt.Errorf("open translation cache file: %w", err)
	}
	defer closeFile(file)
	info, err := file.Stat()
	if err != nil {
		return File{}, fmt.Errorf("stat translation cache file: %w", err)
	}
	if !info.Mode().IsRegular() {
		return File{}, model.ErrInvalid
	}
	if syncFile {
		if err = file.Sync(); err != nil {
			return File{}, diskFailure("sync compiled translation hook", err)
		}
	}
	hash := sha256.New()
	limit := io.LimitReader(&contextReader{ctx: ctx, reader: file}, model.MaximumTranslationBytes+1)
	size, err := io.Copy(hash, limit)
	if err != nil {
		return File{}, fmt.Errorf("hash translation cache file: %w", err)
	}
	if size > model.MaximumTranslationBytes {
		return File{}, errTooLarge
	}
	return File{Key: key, Size: size, SHA256: hex.EncodeToString(hash.Sum(nil))}, nil
}

func (s *Store) buildTranslationCompressed(
	ctx context.Context, sourceKey, cacheKey, skipKey, encoding string, rawSize int64,
) (string, error) {
	src, err := s.Read(sourceKey)
	if err != nil {
		return "", err
	}
	defer closeFile(src)
	info, err := src.Stat()
	if err != nil {
		return "", fmt.Errorf("stat translation source: %w", err)
	}
	if !info.Mode().IsRegular() {
		return "", model.ErrInvalid
	}
	if err = s.ensureTranslationTmpDir(); err != nil {
		return "", err
	}
	tempKey := "translations/.tmp/" + uuid.NewString()
	written, err := s.streamCompressedTranslation(ctx, tempKey, encoding, src)
	if err != nil {
		return "", errors.Join(err, s.Remove(tempKey))
	}
	if !worthKeepingTranslationCompressed(rawSize, written) {
		if err = s.writeTranslationSkipMarker(skipKey); err != nil {
			return "", errors.Join(err, s.Remove(tempKey))
		}
		return "", s.Remove(tempKey)
	}
	if err = s.publishCacheFile(tempKey, cacheKey); err != nil {
		return "", errors.Join(err, s.Remove(tempKey))
	}
	return cacheKey, nil
}

func (s *Store) streamCompressedTranslation(
	ctx context.Context, tempKey, encoding string, source io.Reader,
) (int64, error) {
	physical, err := resolvePath(tempKey)
	if err != nil {
		return 0, err
	}
	dst, err := s.root.OpenFile(physical, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return 0, diskFailure("create compressed translation temp file", err)
	}
	counter := &byteCounterWriter{w: dst}
	encoder, err := newTranslationCompressor(encoding, counter)
	if err != nil {
		closeFile(dst)
		return 0, err
	}
	_, copyErr := io.Copy(encoder, &contextReader{ctx: ctx, reader: source})
	encCloseErr := encoder.Close()
	syncErr := dst.Sync()
	fileCloseErr := dst.Close()
	if err = errors.Join(copyErr, encCloseErr, syncErr, fileCloseErr); err != nil {
		return 0, diskFailure("write compressed translation", err)
	}
	return counter.n, nil
}

func (s *Store) writeTranslationSkipMarker(skipKey string) error {
	if err := s.ensureTranslationTmpDir(); err != nil {
		return err
	}
	tempKey := "translations/.tmp/" + uuid.NewString() + translationSkipSuffix
	physical, err := resolvePath(tempKey)
	if err != nil {
		return err
	}
	dst, err := s.root.OpenFile(physical, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return diskFailure("create translation skip marker", err)
	}
	syncErr := dst.Sync()
	closeErr := dst.Close()
	if err = errors.Join(syncErr, closeErr); err != nil {
		return errors.Join(diskFailure("write translation skip marker", err), s.Remove(tempKey))
	}
	if err = s.publishCacheFile(tempKey, skipKey); err != nil {
		return errors.Join(err, s.Remove(tempKey))
	}
	return nil
}

type byteCounterWriter struct {
	w io.Writer
	n int64
}

func (c *byteCounterWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.n += int64(n)
	if err != nil {
		return n, fmt.Errorf("write compressed translation bytes: %w", err)
	}
	return n, nil
}

func newTranslationCompressor(encoding string, dst io.Writer) (io.WriteCloser, error) {
	switch encoding {
	case translationEncodingBrotli:
		return brotli.NewWriterLevel(dst, translationBrotliLevel), nil
	case translationEncodingGzip:
		writer, err := gzip.NewWriterLevel(dst, gzip.DefaultCompression)
		if err != nil {
			return nil, fmt.Errorf("create gzip encoder: %w", err)
		}
		return writer, nil
	default:
		return nil, model.ErrInvalid
	}
}

func translationCompressedVariant(variantPrefix, encoding string) (string, bool) {
	switch variantPrefix {
	case model.TranslationTextHookVariant:
		switch encoding {
		case translationEncodingBrotli:
			return model.TranslationTextHookBrVariant, true
		case translationEncodingGzip:
			return model.TranslationTextHookGzVariant, true
		}
	case "json":
		switch encoding {
		case translationEncodingBrotli:
			return model.TranslationJSONBrVariant, true
		case translationEncodingGzip:
			return model.TranslationJSONGzVariant, true
		}
	}
	return "", false
}

func worthKeepingTranslationCompressed(rawSize, compressedSize int64) bool {
	return compressedSize > 0 && compressedSize < rawSize && rawSize-compressedSize >= max(1, rawSize/20)
}
