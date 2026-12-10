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
	file, err := store.Read(cachedKey)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = file.Close() }()
	cfg, err := webp.DecodeConfig(file)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Width != thumbnail.CoverSmallMaxWidth || cfg.Height != thumbnail.CoverSmallMaxHeight {
		t.Fatalf("thumbnail dims=%dx%d", cfg.Width, cfg.Height)
	}
}
