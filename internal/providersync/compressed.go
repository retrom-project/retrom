package providersync

import (
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"time"

	"github.com/andybalholm/brotli"
	"golang.org/x/sync/errgroup"
	"golang.org/x/sync/singleflight"
)

const (
	// EncodingBrotli selects Brotli-encoded Provider asset representations.
	EncodingBrotli = "br"
	// EncodingGzip selects gzip-encoded Provider asset representations.
	EncodingGzip = "gzip"
	// CompressedDirName stores content-addressed compressed representations under the Provider root.
	CompressedDirName = "compressed"

	minCompressBytes = 256
	skipSuffix       = ".skip"
)

// ErrCompressedEncodingInvalid reports an unsupported Provider asset content encoding.
var ErrCompressedEncodingInvalid = errors.New("PROVIDER_COMPRESSED_ENCODING_INVALID")

// CompressibleAsset reports whether a Provider asset path and uncompressed size
// are candidates for HTTP Brotli/gzip representation caching.
func CompressibleAsset(name string, size int64) bool {
	if size < minCompressBytes || strings.HasPrefix(name, "licenses/") {
		return false
	}
	switch strings.ToLower(filepath.Ext(name)) {
	case ".wasm", ".so", ".js", ".mjs", ".json", ".css", ".html", ".svg",
		".xml", ".dat", ".data", ".txt", ".ttf", ".otf", ".uc2":
		return true
	default:
		return false
	}
}

// CompressedStore manages content-addressed Brotli and gzip representations
// outside installed bundles so bundle integrity files stay unmodified.
type CompressedStore struct {
	root  string
	group singleflight.Group
}

// NewCompressedStore opens a compressed asset cache rooted at directory.
func NewCompressedStore(directory string) *CompressedStore {
	return &CompressedStore{root: directory}
}

// Ensure returns the path to a verified compressed representation for sha256Hex.
// It returns ("", false, nil) when compression does not materially shrink the file.
func (c *CompressedStore) Ensure(
	ctx context.Context, encoding, sha256Hex, sourcePath string, rawSize int64,
) (string, bool, error) {
	if !validCompressedEncoding(encoding) || !lowerDigest.MatchString(sha256Hex) || rawSize < minCompressBytes {
		return "", false, ErrCompressedEncodingInvalid
	}
	target := c.entryPath(encoding, sha256Hex)
	if isRegularFile(target) {
		return target, true, nil
	}
	skip := target + skipSuffix
	if isRegularFile(skip) {
		return "", false, nil
	}
	key := encoding + ":" + sha256Hex
	value, err, _ := c.group.Do(key, func() (any, error) {
		if isRegularFile(target) {
			return target, nil
		}
		if isRegularFile(skip) {
			return "", nil
		}
		return c.build(ctx, encoding, target, skip, sourcePath, rawSize)
	})
	if err != nil {
		return "", false, fmt.Errorf("ensure compressed Provider asset: %w", err)
	}
	path, ok := value.(string)
	if !ok || path == "" {
		return "", false, nil
	}
	return path, true, nil
}

func (c *CompressedStore) entryPath(encoding, sha256Hex string) string {
	return filepath.Join(c.root, encoding, sha256Hex)
}

func (c *CompressedStore) build(
	ctx context.Context, encoding, target, skip, sourcePath string, rawSize int64,
) (string, error) {
	tmpDir := filepath.Join(c.root, ".tmp")
	if err := os.MkdirAll(tmpDir, 0o755); err != nil {
		return "", fmt.Errorf("create compressed staging directory: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return "", fmt.Errorf("create compressed encoding directory: %w", err)
	}
	tmpPath, written, err := compressToTemp(ctx, encoding, sourcePath, tmpDir)
	if err != nil {
		return "", err
	}
	if !worthKeepingCompressed(rawSize, written) {
		_ = os.Remove(tmpPath)
		if err = writeAtomic(skip, nil); err != nil {
			return "", err
		}
		return "", nil
	}
	if err = os.Rename(tmpPath, target); err != nil {
		_ = os.Remove(tmpPath)
		return "", fmt.Errorf("publish compressed asset: %w", err)
	}
	if err = syncDirectory(filepath.Dir(target)); err != nil {
		return "", err
	}
	return target, nil
}

func compressToTemp(ctx context.Context, encoding, sourcePath, tmpDir string) (string, int64, error) {
	source, err := os.Open(sourcePath)
	if err != nil {
		return "", 0, fmt.Errorf("open Provider asset for compression: %w", err)
	}
	defer func() { _ = source.Close() }()
	info, err := source.Stat()
	if err != nil {
		return "", 0, fmt.Errorf("stat Provider asset for compression: %w", err)
	}
	if !info.Mode().IsRegular() {
		return "", 0, fmt.Errorf("compress non-regular Provider asset: %w", ErrInputsInvalid)
	}
	tmp, err := os.CreateTemp(tmpDir, encoding+"-*")
	if err != nil {
		return "", 0, fmt.Errorf("create compressed temp file: %w", err)
	}
	tmpPath := tmp.Name()
	written, writeErr := streamCompressed(ctx, encoding, source, tmp)
	chmodErr := tmp.Chmod(0o644)
	syncErr := tmp.Sync()
	closeErr := tmp.Close()
	if err = errors.Join(writeErr, chmodErr, syncErr, closeErr); err != nil {
		_ = os.Remove(tmpPath)
		return "", 0, fmt.Errorf("write compressed Provider asset: %w", err)
	}
	return tmpPath, written, nil
}

func streamCompressed(ctx context.Context, encoding string, source io.Reader, dst *os.File) (int64, error) {
	counter := &countingWriter{w: dst}
	encoder, err := newCompressedWriter(encoding, counter)
	if err != nil {
		return 0, err
	}
	_, copyErr := io.Copy(encoder, contextReader{ctx: ctx, reader: source})
	closeErr := encoder.Close()
	if err = errors.Join(copyErr, closeErr); err != nil {
		return 0, fmt.Errorf("encode %s Provider asset: %w", encoding, err)
	}
	return counter.n, nil
}

func newCompressedWriter(encoding string, dst io.Writer) (io.WriteCloser, error) {
	switch encoding {
	case EncodingBrotli:
		return brotli.NewWriterLevel(dst, brotli.DefaultCompression), nil
	case EncodingGzip:
		writer, err := gzip.NewWriterLevel(dst, gzip.DefaultCompression)
		if err != nil {
			return nil, fmt.Errorf("create gzip encoder: %w", err)
		}
		return writer, nil
	default:
		return nil, ErrCompressedEncodingInvalid
	}
}

type countingWriter struct {
	w io.Writer
	n int64
}

func (c *countingWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.n += int64(n)
	if err != nil {
		return n, fmt.Errorf("write compressed bytes: %w", err)
	}
	return n, nil
}

// worthKeepingCompressed requires at least 5% size reduction so already-compressed
// archives (such as ZIP-backed .dat bundles) are not duplicated for negligible gain.
func worthKeepingCompressed(rawSize, compressedSize int64) bool {
	return compressedSize > 0 && compressedSize < rawSize && rawSize-compressedSize >= rawSize/20
}

func validCompressedEncoding(encoding string) bool {
	return encoding == EncodingBrotli || encoding == EncodingGzip
}

func isRegularFile(path string) bool {
	info, err := os.Lstat(path)
	return err == nil && info.Mode().IsRegular()
}

func verifyCompressedFile(path, encoding, expectedSHA string, expectedSize int64) bool {
	if !isRegularFile(path) {
		return false
	}
	file, err := os.Open(path)
	if err != nil {
		return false
	}
	defer func() { _ = file.Close() }()
	reader, closeDecoded, err := newCompressedReader(encoding, file)
	if err != nil {
		return false
	}
	hash := sha256.New()
	written, copyErr := io.Copy(hash, io.LimitReader(reader, expectedSize+1))
	closeErr := closeDecoded()
	if copyErr != nil || closeErr != nil {
		return false
	}
	return written == expectedSize && hex.EncodeToString(hash.Sum(nil)) == expectedSHA
}

func newCompressedReader(encoding string, src io.Reader) (io.Reader, func() error, error) {
	switch encoding {
	case EncodingBrotli:
		return brotli.NewReader(src), func() error { return nil }, nil
	case EncodingGzip:
		reader, err := gzip.NewReader(src)
		if err != nil {
			return nil, nil, fmt.Errorf("open gzip reader: %w", err)
		}
		return reader, reader.Close, nil
	default:
		return nil, nil, ErrCompressedEncodingInvalid
	}
}

func validSkipMarker(path string) bool {
	info, err := os.Lstat(path)
	return err == nil && info.Mode().IsRegular() && info.Size() == 0
}

// CleanupCompressed removes temporary staging files and cached compressed entries
// under <providerRoot>/compressed whose uncompressed SHA-256 is not in keep.
func CleanupCompressed(providerRoot string, keep map[string]bool) int {
	compressedRoot := filepath.Join(providerRoot, CompressedDirName)
	_ = os.RemoveAll(filepath.Join(compressedRoot, ".tmp"))
	removed := 0
	for _, encoding := range []string{EncodingBrotli, EncodingGzip} {
		directory := filepath.Join(compressedRoot, encoding)
		entries, err := os.ReadDir(directory)
		if err != nil {
			continue
		}
		for _, entry := range entries {
			name := entry.Name()
			digestName := strings.TrimSuffix(name, skipSuffix)
			if keep[digestName] && entry.Type().IsRegular() && lowerDigest.MatchString(digestName) {
				continue
			}
			if os.RemoveAll(filepath.Join(directory, name)) == nil {
				removed++
			}
		}
	}
	return removed
}

type activeAsset struct {
	path      string
	diskPath  string
	sha256    string
	sizeBytes int64
}

func (s *syncer) syncCompressed(ctx context.Context, assets []activeAsset) error {
	unique := uniqueCompressibleAssets(assets)
	if len(unique) == 0 {
		return nil
	}
	started := time.Now()
	store := NewCompressedStore(filepath.Join(s.root, CompressedDirName))
	if s.options.Full {
		s.result.RepairedCompressed += verifyCachedCompressed(store, unique)
	}
	if s.options.Mode != ModeProduction {
		return nil
	}
	generated, err := precompressBrotli(ctx, store, unique)
	if err != nil {
		return err
	}
	s.result.CompressedAssets += generated
	if generated > 0 || s.result.RepairedCompressed > 0 {
		s.logger.Info("Provider compressed assets ready", "generated", generated,
			"repaired", s.result.RepairedCompressed, "elapsed", time.Since(started))
	}
	return nil
}

func uniqueCompressibleAssets(assets []activeAsset) []activeAsset {
	seen := make(map[string]bool, len(assets))
	unique := make([]activeAsset, 0, len(assets))
	for _, asset := range assets {
		if seen[asset.sha256] || !CompressibleAsset(asset.path, asset.sizeBytes) {
			continue
		}
		seen[asset.sha256] = true
		unique = append(unique, asset)
	}
	return unique
}

func verifyCachedCompressed(store *CompressedStore, assets []activeAsset) int {
	repaired := 0
	for _, asset := range assets {
		for _, encoding := range []string{EncodingBrotli, EncodingGzip} {
			repaired += verifyCachedEntry(store, encoding, asset)
		}
	}
	return repaired
}

func verifyCachedEntry(store *CompressedStore, encoding string, asset activeAsset) int {
	repaired := 0
	target := store.entryPath(encoding, asset.sha256)
	if exists(target) && !verifyCompressedFile(target, encoding, asset.sha256, asset.sizeBytes) {
		_ = os.RemoveAll(target)
		repaired++
	}
	skip := target + skipSuffix
	if exists(skip) && (exists(target) || !validSkipMarker(skip)) {
		_ = os.RemoveAll(skip)
		repaired++
	}
	return repaired
}

func assetDigestSet(assets []activeAsset) map[string]bool {
	keep := make(map[string]bool, len(assets))
	for _, asset := range assets {
		if CompressibleAsset(asset.path, asset.sizeBytes) {
			keep[asset.sha256] = true
		}
	}
	return keep
}

func precompressBrotli(ctx context.Context, store *CompressedStore, assets []activeAsset) (int, error) {
	pending := make([]activeAsset, 0, len(assets))
	for _, asset := range assets {
		target := store.entryPath(EncodingBrotli, asset.sha256)
		if isRegularFile(target) || isRegularFile(target+skipSuffix) {
			continue
		}
		pending = append(pending, asset)
	}
	if len(pending) == 0 {
		return 0, nil
	}
	workers := min(runtime.GOMAXPROCS(0), 4, len(pending))
	if workers < 1 {
		workers = 1
	}
	group, workCtx := errgroup.WithContext(ctx)
	group.SetLimit(workers)
	var generated atomic.Int64
	for _, asset := range pending {
		group.Go(func() error {
			_, stored, err := store.Ensure(workCtx, EncodingBrotli, asset.sha256, asset.diskPath, asset.sizeBytes)
			if err != nil {
				return err
			}
			if stored {
				generated.Add(1)
			}
			return nil
		})
	}
	if err := group.Wait(); err != nil {
		return int(generated.Load()), err
	}
	return int(generated.Load()), nil
}
