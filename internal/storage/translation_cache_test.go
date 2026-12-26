package storage_test

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/andybalholm/brotli"
	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/storage"
)

func TestStoreAndEnsureTranslationTextHookLifecycle(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	store, err := storage.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })

	srcJSON := bytes.Repeat([]byte(`{"original":"Hello","translation":"你好世界"}`), 64)
	written, err := store.Write(t.Context(), "games", uuid.NewString(), bytes.NewReader(srcJSON), 1024*1024)
	if err != nil {
		t.Fatal(err)
	}
	rthkBytes := append([]byte("RTXTTHK1"), bytes.Repeat([]byte("payload-entry-"), 64)...)
	wantSum := sha256.Sum256(rthkBytes)
	wantSHA := hex.EncodeToString(wantSum[:])

	precompiled := filepath.Join(t.TempDir(), "precompiled.rthk")
	if err = os.WriteFile(precompiled, rthkBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	stored, err := store.StoreTranslationTextHook(t.Context(), written.SHA256, precompiled)
	if err != nil {
		t.Fatal(err)
	}
	wantKey, err := model.TranslationCacheKey(model.TranslationTextHookVariant, written.SHA256)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Key != wantKey || stored.Size != int64(len(rthkBytes)) || stored.SHA256 != wantSHA {
		t.Fatalf("StoreTranslationTextHook = %+v, want key=%s size=%d sha=%s",
			stored, wantKey, len(rthkBytes), wantSHA)
	}

	// Fast memory hit must not invoke compile callback.
	ensured, err := store.EnsureTranslationTextHook(t.Context(), written.Key, written.SHA256,
		func(_ context.Context, _, _ string) error {
			t.Fatal("compile should not run on warm memory hit")
			return nil
		})
	if err != nil || ensured != stored {
		t.Fatalf("warm EnsureTranslationTextHook = (%+v, %v), want %+v", ensured, err, stored)
	}

	// Simulate server restart and cache removal + concurrent singleflight compile.
	reopened := reopenTranslationStoreAndVerify(t, root, written, stored)
	assertConcurrentTextHookCompile(t, reopened, written, rthkBytes, stored)
}

func reopenTranslationStoreAndVerify(
	t *testing.T, root string, written, stored storage.File,
) *storage.Store {
	t.Helper()
	reopened, err := storage.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = reopened.Close() })
	afterRestart, err := reopened.EnsureTranslationTextHook(t.Context(), written.Key, written.SHA256,
		func(_ context.Context, _, _ string) error {
			t.Fatal("compile should not run when .rthk exists on disk after restart")
			return nil
		})
	if err != nil || afterRestart != stored {
		t.Fatalf("reopened EnsureTranslationTextHook = (%+v, %v), want %+v", afterRestart, err, stored)
	}
	if err = reopened.Remove(stored.Key); err != nil {
		t.Fatal(err)
	}
	absCache, err := reopened.Absolute(stored.Key)
	if err != nil {
		t.Fatal(err)
	}
	if _, statErr := os.Stat(filepath.Dir(absCache)); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("empty translation shard directory not pruned: %v", statErr)
	}
	return reopened
}

func assertConcurrentTextHookCompile(
	t *testing.T, store *storage.Store, written storage.File, rthkBytes []byte, want storage.File,
) {
	t.Helper()
	var calls atomic.Int32
	var wg sync.WaitGroup
	results := make([]storage.File, 6)
	errs := make([]error, 6)
	for i := range results {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			results[idx], errs[idx] = store.EnsureTranslationTextHook(t.Context(), written.Key, written.SHA256,
				func(_ context.Context, srcAbs, dstAbs string) error {
					calls.Add(1)
					if _, readErr := os.ReadFile(srcAbs); readErr != nil {
						return readErr
					}
					return os.WriteFile(dstAbs, rthkBytes, 0o600)
				})
		}(i)
	}
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatalf("singleflight compile calls=%d, want 1", calls.Load())
	}
	for i := range results {
		if errs[i] != nil || results[i] != want {
			t.Fatalf("worker %d = (%+v, %v), want %+v", i, results[i], errs[i], want)
		}
	}
}

func TestEnsureTranslationTextHookEmptyCompileReturnsZeroSize(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })

	written, err := store.Write(t.Context(), "games", uuid.NewString(), bytes.NewReader([]byte(`{}`)), 1024)
	if err != nil {
		t.Fatal(err)
	}
	result, err := store.EnsureTranslationTextHook(t.Context(), written.Key, written.SHA256,
		func(_ context.Context, _, _ string) error {
			// Mimics compile-translation-hook returning {format: null, sizeBytes: 0} without writing output.
			return nil
		})
	if err != nil || result.Size != 0 || result.Key != "" {
		t.Fatalf("empty compile result=(%+v, %v), want zero File", result, err)
	}
}

func TestEnsureTranslationCompressedRoundTripSkipAndSnapshotIsolation(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	store, err := storage.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })

	compressible := bytes.Repeat([]byte(`{"original":"Good morning","translation":"早上好世界"}`), 128)
	jsonFile, err := store.Write(t.Context(), "games", uuid.NewString(), bytes.NewReader(compressible), 1024*1024)
	if err != nil {
		t.Fatal(err)
	}
	assertCompressedVariantRoundTrip(t, store, jsonFile.Key, "json", "br", jsonFile.SHA256, compressible)
	assertCompressedVariantRoundTrip(t, store, jsonFile.Key, "json", "gzip", jsonFile.SHA256, compressible)

	// Incompressible payload writes a .skip marker and serves identity cleanly.
	randomBytes := makeIncompressible(8192)
	randomFile, err := store.Write(t.Context(), "games", uuid.NewString(), bytes.NewReader(randomBytes), 1024*1024)
	if err != nil {
		t.Fatal(err)
	}
	cacheKey, ok, err := store.EnsureTranslationCompressed(
		t.Context(), randomFile.Key, model.TranslationTextHookVariant, "br", randomFile.SHA256, randomFile.Size,
	)
	if err != nil || ok || cacheKey != "" {
		t.Fatalf("incompressible EnsureTranslationCompressed = (%q, %t, %v), want (\"\", false, nil)",
			cacheKey, ok, err)
	}
	wantBrKey, err := model.TranslationCacheKey(model.TranslationTextHookBrVariant, randomFile.SHA256)
	if err != nil {
		t.Fatal(err)
	}
	skipAbs, err := store.Absolute(wantBrKey + ".skip")
	if err != nil {
		t.Fatal(err)
	}
	if _, statErr := os.Stat(skipAbs); statErr != nil {
		t.Fatalf("expected .skip marker at %s: %v", skipAbs, statErr)
	}

	// TouchRetired must reject translation cache keys.
	if err = store.TouchRetired(wantBrKey, time.Now()); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("TouchRetired on cache key err=%v, want ErrInvalid", err)
	}

	// Scanner must discover derived translation cache files (including .skip markers).
	jsonBrKey, err := model.TranslationCacheKey(model.TranslationJSONBrVariant, jsonFile.SHA256)
	if err != nil {
		t.Fatal(err)
	}
	assertTranslationScannerFinds(t, store, jsonBrKey, wantBrKey+".skip")

	// Durable backup snapshot must NEVER include cache/translations/.
	snapDir := filepath.Join(t.TempDir(), "snap")
	if _, err = store.SnapshotDurable(t.Context(), snapDir, storage.SnapshotPhasePin); err != nil {
		t.Fatal(err)
	}
	if _, err = store.SnapshotDurable(t.Context(), snapDir, storage.SnapshotPhaseFinalize); err != nil {
		t.Fatal(err)
	}
	if _, statErr := os.Stat(filepath.Join(snapDir, "durable", "translations")); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("cache/translations leaked into durable snapshot: %v", statErr)
	}
}

func assertCompressedVariantRoundTrip(
	t *testing.T, store *storage.Store, sourceKey, prefix, encoding, sourceSHA string, raw []byte,
) {
	t.Helper()
	var wg sync.WaitGroup
	keys := make([]string, 4)
	oks := make([]bool, 4)
	errs := make([]error, 4)
	for i := range keys {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			keys[idx], oks[idx], errs[idx] = store.EnsureTranslationCompressed(
				t.Context(), sourceKey, prefix, encoding, sourceSHA, int64(len(raw)),
			)
		}(i)
	}
	wg.Wait()
	for i := range keys {
		if errs[i] != nil || !oks[i] || keys[i] == "" || keys[i] != keys[0] {
			t.Fatalf("worker %d (%s/%s) = (%q, %t, %v)", i, prefix, encoding, keys[i], oks[i], errs[i])
		}
	}
	file, err := store.Read(keys[0])
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = file.Close() }()
	compressed, err := io.ReadAll(file)
	if err != nil {
		t.Fatal(err)
	}
	if len(compressed) >= len(raw) {
		t.Fatalf("%s/%s did not shrink: compressed=%d raw=%d", prefix, encoding, len(compressed), len(raw))
	}
	var decoded []byte
	switch encoding {
	case "br":
		decoded, err = io.ReadAll(brotli.NewReader(bytes.NewReader(compressed)))
	case "gzip":
		var gr *gzip.Reader
		gr, err = gzip.NewReader(bytes.NewReader(compressed))
		if err == nil {
			decoded, err = io.ReadAll(gr)
			_ = gr.Close()
		}
	}
	if err != nil || !bytes.Equal(decoded, raw) {
		t.Fatalf("%s/%s roundtrip mismatch: len=%d want=%d err=%v", prefix, encoding, len(decoded), len(raw), err)
	}
}

func assertTranslationScannerFinds(t *testing.T, store *storage.Store, wantKeys ...string) {
	t.Helper()
	scanner := store.Scanner()
	defer scanner.Close()
	found := make(map[string]bool)
	for {
		entries, finished, err := scanner.Next(64)
		if err != nil {
			t.Fatal(err)
		}
		for _, entry := range entries {
			found[entry.Key] = true
		}
		if finished {
			break
		}
	}
	for _, want := range wantKeys {
		if !found[want] {
			t.Fatalf("scanner missed translation cache key %q", want)
		}
	}
}

func makeIncompressible(length int) []byte {
	out := make([]byte, 0, length)
	var counter uint64
	var seed [8]byte
	for len(out) < length {
		binary.LittleEndian.PutUint64(seed[:], counter)
		sum := sha256.Sum256(seed[:])
		out = append(out, sum[:]...)
		counter++
	}
	return out[:length]
}
