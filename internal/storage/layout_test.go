package storage

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"retrom/internal/model"
)

func TestZoneSplitKeepsManagedPureAndRoutesWorkAndCacheSeparately(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	store, err := Open(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if closeErr := store.Close(); closeErr != nil {
			t.Error(closeErr)
		}
	})

	gameID, saveID, biosID, opID, runID := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	coverPNG := solidPNG(t, 320, 448)
	cover, err := store.Write(t.Context(), "games", gameID, bytes.NewReader(coverPNG), 1024*1024)
	if err != nil {
		t.Fatal(err)
	}
	save, err := store.Write(t.Context(), "saves", saveID, strings.NewReader("save-bytes"), 1024)
	if err != nil {
		t.Fatal(err)
	}
	bios, err := store.Write(t.Context(), "bios", biosID, strings.NewReader("bios-bytes"), 1024)
	if err != nil {
		t.Fatal(err)
	}
	staged, err := store.Stage(t.Context(), opID, strings.NewReader("staged-member"))
	if err != nil {
		t.Fatal(err)
	}
	runPkg, err := store.BuildTemporaryPackage(t.Context(), runID, []model.ContentFile{{
		LogicalKey: "member.bin", StorageKey: staged.Key, SHA256: staged.SHA256, SizeBytes: staged.Size,
	}})
	if err != nil {
		t.Fatal(err)
	}
	thumbKey, err := store.EnsureCoverThumbnail(t.Context(), cover.Key, cover.SHA256)
	if err != nil {
		t.Fatal(err)
	}

	assertRegularFile(t, filepath.Join(root, managedZone, cover.Key))
	assertRegularFile(t, filepath.Join(root, managedZone, save.Key))
	assertRegularFile(t, filepath.Join(root, managedZone, bios.Key))
	assertRegularFile(t, filepath.Join(root, workZone, staged.Key))
	assertRegularFile(t, filepath.Join(root, workZone, runPkg.StorageKey))
	assertRegularFile(t, filepath.Join(root, cacheZone, thumbKey))
	assertManagedOnlyDurable(t, root)
	assertScannerFinds(t, store, cover.Key, save.Key, bios.Key, staged.Key, runPkg.StorageKey, thumbKey)
}

func assertManagedOnlyDurable(t *testing.T, root string) {
	t.Helper()
	managedEntries, err := os.ReadDir(filepath.Join(root, managedZone))
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range managedEntries {
		if !model.OneOf(entry.Name(), "games", "saves", "bios") {
			t.Fatalf("unexpected non-durable entry under managed/: %s", entry.Name())
		}
	}
}

func assertScannerFinds(t *testing.T, store *Store, keys ...string) {
	t.Helper()
	scanner := store.Scanner()
	defer scanner.Close()
	found := make(map[string]bool)
	for {
		entries, finished, scanErr := scanner.Next(64)
		if scanErr != nil {
			t.Fatal(scanErr)
		}
		for _, entry := range entries {
			found[entry.Key] = true
		}
		if finished {
			break
		}
	}
	for _, want := range keys {
		if !found[want] {
			t.Errorf("scanner missed logical key %s", want)
		}
	}
}

func TestOpenRejectsCrossDeviceWorkZone(t *testing.T) {
	original := deviceID
	t.Cleanup(func() { deviceID = original })
	var calls uint64
	deviceID = func(_ os.FileInfo) (uint64, error) {
		calls++
		return calls, nil
	}
	if _, err := Open(t.TempDir()); !errors.Is(err, ErrCrossDevice) {
		t.Fatalf("Open error=%v want %v", err, ErrCrossDevice)
	}
}

func TestTouchRetiredUpdatesManagedMtimeAndRejectsNonManagedKeys(t *testing.T) {
	t.Parallel()
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if closeErr := store.Close(); closeErr != nil {
			t.Error(closeErr)
		}
	})
	written, err := store.Write(t.Context(), "saves", uuid.NewString(), strings.NewReader("old-save"), 1024)
	if err != nil {
		t.Fatal(err)
	}
	abs, err := store.Absolute(written.Key)
	if err != nil {
		t.Fatal(err)
	}
	oldTime := time.Now().Add(-72 * time.Hour).Truncate(time.Second)
	if err = os.Chtimes(abs, oldTime, oldTime); err != nil {
		t.Fatal(err)
	}
	now := time.Now().Truncate(time.Second)
	if err = store.TouchRetired(written.Key, now); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(abs)
	if err != nil {
		t.Fatal(err)
	}
	if info.ModTime().Before(now.Add(-time.Second)) {
		t.Fatalf("mtime=%v want >= %v", info.ModTime(), now)
	}
	if err = store.TouchRetired("saves/"+uuid.NewString()+"/"+uuid.NewString(), now); err != nil {
		t.Fatalf("missing retired key should be ignored: %v", err)
	}
	for _, invalid := range []string{"temporary/a", "runs/a/b", "thumbnails/cover-sm/aa/bb.webp", "../escape"} {
		if err = store.TouchRetired(invalid, now); !errors.Is(err, model.ErrInvalid) {
			t.Fatalf("TouchRetired(%q)=%v want ErrInvalid", invalid, err)
		}
	}
}

func assertRegularFile(t *testing.T, target string) {
	t.Helper()
	info, err := os.Stat(target)
	if err != nil || !info.Mode().IsRegular() {
		t.Fatalf("expected regular file at %s: info=%v err=%v", target, info, err)
	}
}

func solidPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			img.SetRGBA(x, y, color.RGBA{R: 50, G: 100, B: 180, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}
