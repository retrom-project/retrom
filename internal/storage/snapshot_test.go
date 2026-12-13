package storage

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"

	"retrom/internal/model"
)

func TestSnapshotDurableTwoPassHardlinkIsolation(t *testing.T) {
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

	linkKey := bytes.Repeat([]byte{0xab}, accountLinkKeyBytes)
	keptGame, oldSave, bios := seedSnapshotFixture(t, root, store, linkKey)

	snapDir := filepath.Join(root, "backup-snapshot", "current")
	pinResult, err := store.SnapshotDurable(t.Context(), snapDir, SnapshotPhasePin)
	if err != nil {
		t.Fatal(err)
	}
	if pinResult.LinkedFiles != 3 || pinResult.LinkKeyCopied {
		t.Fatalf("pin result=%+v want linked=3 linkKeyCopied=false", pinResult)
	}

	// Simulate concurrent deletion of an old file + arrival of a new file before finalize.
	if err = store.Remove(oldSave.Key); err != nil {
		t.Fatal(err)
	}
	newGame, err := store.Write(t.Context(), "games", uuid.NewString(), strings.NewReader("new-rom"), 1024)
	if err != nil {
		t.Fatal(err)
	}

	finalResult, err := store.SnapshotDurable(t.Context(), snapDir, SnapshotPhaseFinalize)
	if err != nil {
		t.Fatal(err)
	}
	if finalResult.LinkedFiles != 1 || finalResult.SkippedExisting != 2 || !finalResult.LinkKeyCopied {
		t.Fatalf("finalize result=%+v want linked=1 skipped=2 linkKeyCopied=true", finalResult)
	}

	durable := filepath.Join(snapDir, "durable")
	assertSnapshotPayload(t, durable, keptGame.Key, "game-rom")
	assertSnapshotPayload(t, durable, oldSave.Key, "old-save")
	assertSnapshotPayload(t, durable, bios.Key, "bios-rom")
	assertSnapshotPayload(t, durable, newGame.Key, "new-rom")
	assertSnapshotSameInode(t, store, durable, keptGame.Key)
	assertSnapshotLinkKey(t, durable, linkKey)
	if _, err = os.Stat(filepath.Join(durable, "thumbnails")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("legacy thumbnails leaked into snapshot: err=%v", err)
	}
}

func seedSnapshotFixture(t *testing.T, root string, store *Store, linkKey []byte) (File, File, File) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(root, accountLinkKeyName), linkKey, 0o600); err != nil {
		t.Fatal(err)
	}
	keptGame := mustWriteSnapshotFile(t, store, "games", "game-rom")
	oldSave := mustWriteSnapshotFile(t, store, "saves", "old-save")
	bios := mustWriteSnapshotFile(t, store, "bios", "bios-rom")
	if _, err := store.Stage(t.Context(), uuid.NewString(), strings.NewReader("temp-data")); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, managedZone, "thumbnails"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, managedZone, "thumbnails", "legacy.webp"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	return keptGame, oldSave, bios
}

func mustWriteSnapshotFile(t *testing.T, store *Store, kind, body string) File {
	t.Helper()
	written, err := store.Write(t.Context(), kind, uuid.NewString(), strings.NewReader(body), 1024)
	if err != nil {
		t.Fatal(err)
	}
	return written
}

func TestSnapshotDurableRejectsInvalidPathsPhasesAndSymlinks(t *testing.T) {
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

	snapDir := filepath.Join(root, "backup-snapshot", "current")
	if _, err = store.SnapshotDurable(t.Context(), snapDir, "bad"); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("invalid phase err=%v", err)
	}
	if _, err = store.SnapshotDurable(t.Context(), snapDir, SnapshotPhaseFinalize); !errors.Is(err, ErrSnapshotConflict) {
		t.Fatalf("finalize before pin err=%v", err)
	}
	for _, badOut := range []string{"", root, filepath.Dir(root), filepath.Join(root, managedZone, "sub"), filepath.Join(root, workZone, "sub"), filepath.Join(root, cacheZone, "sub")} {
		if _, err = store.SnapshotDurable(t.Context(), badOut, SnapshotPhasePin); !errors.Is(err, model.ErrInvalid) {
			t.Fatalf("bad output %q err=%v want ErrInvalid", badOut, err)
		}
	}
	if _, err = store.SnapshotDurable(t.Context(), snapDir, SnapshotPhasePin); err != nil {
		t.Fatal(err)
	}
	if _, err = store.SnapshotDurable(t.Context(), snapDir, SnapshotPhasePin); !errors.Is(err, ErrSnapshotConflict) {
		t.Fatalf("duplicate pin err=%v want ErrSnapshotConflict", err)
	}

	// Symlink inside managed/games must be rejected.
	if err = os.MkdirAll(filepath.Join(root, managedZone, "games"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err = os.Symlink("/etc/hosts", filepath.Join(root, managedZone, "games", "escape")); err != nil {
		t.Fatal(err)
	}
	if _, err = store.SnapshotDurable(t.Context(), filepath.Join(root, "backup-snapshot", "sym"), SnapshotPhasePin); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("symlink inside durable err=%v want ErrInvalid", err)
	}
}

func TestSnapshotDurableRejectsCrossDeviceOutput(t *testing.T) {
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
	original := deviceID
	t.Cleanup(func() { deviceID = original })
	var calls uint64
	deviceID = func(_ os.FileInfo) (uint64, error) {
		calls++
		return calls, nil
	}
	snapDir := filepath.Join(root, "backup-snapshot", "cross")
	if _, err = store.SnapshotDurable(t.Context(), snapDir, SnapshotPhasePin); !errors.Is(err, ErrCrossDevice) {
		t.Fatalf("cross-device snapshot err=%v want ErrCrossDevice", err)
	}
}

func assertSnapshotPayload(t *testing.T, durable, key, want string) {
	t.Helper()
	got, err := os.ReadFile(filepath.Join(durable, filepath.FromSlash(key)))
	if err != nil || string(got) != want {
		t.Fatalf("snapshot %s=%q err=%v want %q", key, got, err, want)
	}
}

func assertSnapshotSameInode(t *testing.T, store *Store, durable, key string) {
	t.Helper()
	srcAbs, err := store.Absolute(key)
	if err != nil {
		t.Fatal(err)
	}
	srcInfo, err := os.Stat(srcAbs)
	if err != nil {
		t.Fatal(err)
	}
	dstInfo, err := os.Stat(filepath.Join(durable, filepath.FromSlash(key)))
	if err != nil {
		t.Fatal(err)
	}
	if !os.SameFile(srcInfo, dstInfo) {
		t.Fatalf("snapshot %s was copied instead of hard-linked", key)
	}
}

func assertSnapshotLinkKey(t *testing.T, durable string, want []byte) {
	t.Helper()
	got, err := os.ReadFile(filepath.Join(durable, accountLinkKeyName))
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("snapshot account-link.key mismatch: len=%d err=%v", len(got), err)
	}
}
