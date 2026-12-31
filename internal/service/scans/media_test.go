package scans

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"os"
	"path/filepath"
	"testing"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/storage"
)

func TestScannedMediaRejectsGIFAndPrebuildsCoverVariants(t *testing.T) {
	t.Parallel()
	store, root := openScannedMediaFixture(t)
	s := &Service{Storage: store}
	gameID := uuid.NewString()

	for _, bad := range []string{"animated.gif", "disguised.png"} {
		if _, err := s.media(t.Context(), root, gameID, Candidate{Cover: bad}); !errors.Is(err, model.ErrInvalid) {
			t.Fatalf("GIF cover %q: err=%v, want ErrInvalid", bad, err)
		}
	}

	items, err := s.media(t.Context(), root, gameID, Candidate{Cover: "cover.jpg"})
	if err != nil || len(items) != 1 || items[0].MediaType != "image/jpeg" {
		t.Fatalf("JPEG cover import: items=%+v err=%v", items, err)
	}
	assertCoverVariantsCached(t, store, items[0].SHA256)
}

func openScannedMediaFixture(t *testing.T) (*storage.Store, *os.Root) {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if closeErr := store.Close(); closeErr != nil {
			t.Error(closeErr)
		}
	})
	srcDir := t.TempDir()
	writeTestMediaFixture(t, srcDir, "cover.jpg", encodeFixtureJPEG(t, 900, 1260))
	gifBytes := encodeFixtureGIF(t, 32, 32)
	writeTestMediaFixture(t, srcDir, "animated.gif", gifBytes)
	writeTestMediaFixture(t, srcDir, "disguised.png", gifBytes)

	root, err := os.OpenRoot(srcDir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = root.Close() })
	return store, root
}

func encodeFixtureJPEG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			img.SetRGBA(x, y, color.RGBA{R: uint8(x % 256), G: uint8(y % 256), B: 140, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 90}); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func encodeFixtureGIF(t *testing.T, w, h int) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := gif.Encode(&buf, image.NewRGBA(image.Rect(0, 0, w, h)), nil); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func writeTestMediaFixture(t *testing.T, dir, name string, data []byte) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), data, 0o600); err != nil {
		t.Fatal(err)
	}
}

func assertCoverVariantsCached(t *testing.T, store *storage.Store, sha256 string) {
	t.Helper()
	for _, variant := range []string{model.CoverSmallThumbnailVariant, model.CoverDisplayVariant} {
		cacheKey, err := model.ThumbnailStorageKey(variant, sha256)
		if err != nil {
			t.Fatal(err)
		}
		file, err := store.Read(cacheKey)
		if err != nil {
			t.Fatalf("expected eager %s cache at %s: %v", variant, cacheKey, err)
		}
		_ = file.Close()
	}
}
