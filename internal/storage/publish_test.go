package storage

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/google/uuid"

	"retrom/internal/model"
)

func TestPublishAtKeyPublishesAndReplacesRegularFiles(t *testing.T) {
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()

	gameID := uuid.NewString()
	fileID := uuid.NewString()
	targetKey := "games/" + gameID + "/" + fileID

	tempKey, tempAbs, err := store.TemporaryPath()
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(tempAbs, []byte("first-version"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err = store.PublishAtKey(tempKey, targetKey); err != nil {
		t.Fatalf("publish first: %v", err)
	}
	f, err := store.Read(targetKey)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(f)
	_ = f.Close()
	if string(got) != "first-version" {
		t.Fatalf("unexpected content %q", got)
	}

	// Replace with second version
	tempKey2, tempAbs2, err := store.TemporaryPath()
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(tempAbs2, []byte("second-version"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err = store.PublishAtKey(tempKey2, targetKey); err != nil {
		t.Fatalf("publish replacement: %v", err)
	}
	f2, err := store.Read(targetKey)
	if err != nil {
		t.Fatal(err)
	}
	got2, _ := io.ReadAll(f2)
	_ = f2.Close()
	if string(got2) != "second-version" {
		t.Fatalf("unexpected replaced content %q", got2)
	}
}

func TestPublishAtKeyRejectsInvalidTargetsAndSymlinks(t *testing.T) {
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()

	tempKey, tempAbs, err := store.TemporaryPath()
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(tempAbs, []byte("payload"), 0o600); err != nil {
		t.Fatal(err)
	}
	badTargets := []string{
		"saves/" + uuid.NewString() + "/" + uuid.NewString(),
		"games/not-a-uuid/" + uuid.NewString(),
		"games/" + uuid.NewString() + "/origins/extra",
		"temporary/" + uuid.NewString(),
	}
	for _, target := range badTargets {
		if err = store.PublishAtKey(tempKey, target); !errors.Is(err, model.ErrInvalid) {
			t.Fatalf("target %q expected ErrInvalid, got %v", target, err)
		}
	}

	// Symlink at destination must be rejected.
	gameID := uuid.NewString()
	fileID := uuid.NewString()
	targetKey := "games/" + gameID + "/" + fileID
	absTarget, err := store.Absolute(targetKey)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.MkdirAll(filepath.Dir(absTarget), 0o700); err != nil {
		t.Fatal(err)
	}
	if err = os.Symlink("/etc/passwd", absTarget); err != nil {
		t.Fatal(err)
	}
	if err = store.PublishAtKey(tempKey, targetKey); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("symlink target expected ErrInvalid, got %v", err)
	}
}
