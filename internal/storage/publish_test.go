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

func TestBackupRestoreStagingAndPrune(t *testing.T) {
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()

	jobA := uuid.NewString()
	jobB := uuid.NewString()
	tempKey, tempAbs, err := store.TemporaryPath()
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(tempAbs, []byte("snapshot-bytes"), 0o600); err != nil {
		t.Fatal(err)
	}
	snapKey, snapAbs, err := store.PromoteTemporaryToBackupRestore(tempKey, jobA, "snapshot.retrom-snap")
	if err != nil {
		t.Fatalf("promote snapshot: %v", err)
	}
	if got, readErr := os.ReadFile(snapAbs); readErr != nil || string(got) != "snapshot-bytes" {
		t.Fatalf("read promoted snapshot: got=%q err=%v", got, readErr)
	}
	resolvedAbs, err := store.BackupRestoreAbsolutePath(snapKey)
	if err != nil || resolvedAbs != snapAbs {
		t.Fatalf("resolve abs: got=%q want=%q err=%v", resolvedAbs, snapAbs, err)
	}

	assertStagePublishAndPrune(t, store, jobA, jobB)
}

func assertStagePublishAndPrune(t *testing.T, store *Store, jobA, jobB string) {
	t.Helper()
	dirA, err := store.BackupRestoreDir(jobA)
	if err != nil {
		t.Fatal(err)
	}
	stageDir := filepath.Join(dirA, "stage", "abc123")
	if err = os.MkdirAll(stageDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(stageDir, "file.part"), []byte("restored-rom"), 0o600); err != nil {
		t.Fatal(err)
	}
	targetKey := "games/" + uuid.NewString() + "/" + uuid.NewString()
	if err = store.PublishAtKey("backup-restore/"+jobA+"/stage/abc123/file.part", targetKey); err != nil {
		t.Fatalf("publish from backup-restore: %v", err)
	}
	f, err := store.Read(targetKey)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(f)
	_ = f.Close()
	if string(body) != "restored-rom" {
		t.Fatalf("unexpected published content %q", body)
	}

	dirB, err := store.BackupRestoreDir(jobB)
	if err != nil {
		t.Fatal(err)
	}
	if err = store.PruneBackupRestoreDirs(map[string]struct{}{jobA: {}}); err != nil {
		t.Fatalf("prune: %v", err)
	}
	if _, err = os.Stat(dirA); err != nil {
		t.Fatalf("expected jobA preserved: %v", err)
	}
	if _, err = os.Stat(dirB); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected jobB pruned, got err=%v", err)
	}
}
