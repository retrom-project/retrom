package storage_test

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"sync"
	"testing"

	"github.com/deepteams/webp"
	"github.com/google/uuid"

	"retrom/internal/format/thumbnail"
	"retrom/internal/model"
	"retrom/internal/storage"
)

func makeTestPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			img.SetRGBA(x, y, color.RGBA{R: 90, G: 120, B: 210, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestEnsureCoverThumbnailBuildsCachesAndCoalesces(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()

	written, err := store.Write(t.Context(), "games", uuid.NewString(), bytes.NewReader(makeTestPNG(t, 400, 560)), 1024*1024)
	if err != nil {
		t.Fatal(err)
	}

	var wg sync.WaitGroup
	keys := make([]string, 6)
	errs := make([]error, 6)
	for i := range keys {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			keys[idx], errs[idx] = store.EnsureCoverThumbnail(t.Context(), written.Key, written.SHA256)
		}(i)
	}
	wg.Wait()

	wantKey, err := model.ThumbnailStorageKey(model.CoverSmallThumbnailVariant, written.SHA256)
	if err != nil {
		t.Fatal(err)
	}
	for i := range keys {
		if errs[i] != nil {
			t.Fatalf("worker %d failed: %v", i, errs[i])
		}
		if keys[i] != wantKey {
			t.Fatalf("worker %d key=%q want %q", i, keys[i], wantKey)
		}
	}

	// Verify cached output is a valid scaled WebP and readable even after removing the source file.
	if err = store.Remove(written.Key); err != nil {
		t.Fatal(err)
	}
	cachedKey, err := store.EnsureCoverThumbnail(t.Context(), written.Key, written.SHA256)
	if err != nil || cachedKey != wantKey {
		t.Fatalf("cache hit failed: key=%q err=%v", cachedKey, err)
	}
	assertCachedWebPDims(t, store, cachedKey, thumbnail.CoverSmallMaxWidth, thumbnail.CoverSmallMaxHeight)
}

func makeTexturedTestPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	state := uint32(0x9e3779b9)
	for y := range h {
		for x := range w {
			state = state*1664525 + 1013904223
			noise := uint8((state >> 24) & 0x3f)
			img.SetRGBA(x, y, color.RGBA{
				R: uint8((x*180)/max(1, w-1)) + noise,
				G: uint8((y*180)/max(1, h-1)) + noise,
				B: 100 + noise,
				A: 255,
			})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestEnsureCoverDisplayBuildsCachesAndCoalesces(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()

	raw := makeTexturedTestPNG(t, 1080, 1512)
	written, err := store.Write(t.Context(), "games", uuid.NewString(), bytes.NewReader(raw), 4*1024*1024)
	if err != nil {
		t.Fatal(err)
	}

	var wg sync.WaitGroup
	keys := make([]string, 6)
	errs := make([]error, 6)
	for i := range keys {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			keys[idx], errs[idx] = store.EnsureCoverDisplay(t.Context(), written.Key, written.SHA256)
		}(i)
	}
	wg.Wait()

	wantKey, err := model.ThumbnailStorageKey(model.CoverDisplayVariant, written.SHA256)
	if err != nil {
		t.Fatal(err)
	}
	for i := range keys {
		if errs[i] != nil || keys[i] != wantKey {
			t.Fatalf("worker %d key=%q want %q err=%v", i, keys[i], wantKey, errs[i])
		}
	}

	if err = store.Remove(written.Key); err != nil {
		t.Fatal(err)
	}
	cachedKey, err := store.EnsureCoverDisplay(t.Context(), written.Key, written.SHA256)
	if err != nil || cachedKey != wantKey {
		t.Fatalf("cache hit failed: key=%q err=%v", cachedKey, err)
	}
	assertCachedWebPDims(t, store, cachedKey, thumbnail.CoverDisplayMaxWidth, thumbnail.CoverDisplayMaxHeight)
}

func TestEnsureScreenshotDisplayBuildsCachesAndCoalesces(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()

	raw := makeTexturedTestPNG(t, 1920, 1080)
	written, err := store.Write(t.Context(), "games", uuid.NewString(), bytes.NewReader(raw), 8*1024*1024)
	if err != nil {
		t.Fatal(err)
	}

	var wg sync.WaitGroup
	keys := make([]string, 6)
	errs := make([]error, 6)
	for i := range keys {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			keys[idx], errs[idx] = store.EnsureScreenshotDisplay(t.Context(), written.Key, written.SHA256)
		}(i)
	}
	wg.Wait()

	wantKey, err := model.ThumbnailStorageKey(model.ScreenshotDisplayVariant, written.SHA256)
	if err != nil {
		t.Fatal(err)
	}
	for i := range keys {
		if errs[i] != nil || keys[i] != wantKey {
			t.Fatalf("worker %d key=%q want %q err=%v", i, keys[i], wantKey, errs[i])
		}
	}

	if err = store.Remove(written.Key); err != nil {
		t.Fatal(err)
	}
	cachedKey, err := store.EnsureScreenshotDisplay(t.Context(), written.Key, written.SHA256)
	if err != nil || cachedKey != wantKey {
		t.Fatalf("cache hit failed: key=%q err=%v", cachedKey, err)
	}
	assertCachedWebPDims(t, store, cachedKey, 1280, 720)
}

func assertCachedWebPDims(t *testing.T, store *storage.Store, key string, wantW, wantH int) {
	t.Helper()
	file, err := store.Read(key)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = file.Close() }()
	cfg, err := webp.DecodeConfig(file)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Width != wantW || cfg.Height != wantH {
		t.Fatalf("cached webp dims=%dx%d, want %dx%d", cfg.Width, cfg.Height, wantW, wantH)
	}
}
