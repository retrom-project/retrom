//go:build integration

package saves

import (
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/storage"
	"retrom/internal/testsupport"
)

func TestConcurrentSaveCASAndDeletedGameFence(t *testing.T) {
	f := testsupport.Library(t)
	f.Publish(t)
	s := &Service{Repository: f.Repository, Now: time.Now}
	save := createCommitFixture(t, f, s)
	current := raceConcurrentCommit(t, s, save)
	assertCommitRetryAndDeletionFence(t, f, s, current)
}

func TestSaveUpdateWithoutScreenshotKeepsCurrentImage(t *testing.T) {
	f := testsupport.Library(t)
	f.Publish(t)
	s := &Service{Repository: f.Repository, Now: time.Now}
	save := createCommitFixture(t, f, s)
	commitScreenshot := func(key string) string {
		t.Helper()
		save.LastCommitID = uuid.NewString()
		save.PayloadHash, save.ScreenshotKey = save.LastCommitID, key
		if _, err := s.commit(t.Context(), save, false); err != nil {
			t.Fatal(err)
		}
		current, err := f.Repository.Save(t.Context(), save.UserID, save.ID)
		if err != nil {
			t.Fatal(err)
		}
		save = current
		return current.ScreenshotKey
	}
	if key := commitScreenshot("saves/shot-1"); key != "saves/shot-1" {
		t.Fatalf("screenshot=%q", key)
	}
	if key := commitScreenshot(""); key != "saves/shot-1" {
		t.Fatalf("update without screenshot replaced the current image: %q", key)
	}
	if key := commitScreenshot("saves/shot-2"); key != "saves/shot-2" {
		t.Fatalf("screenshot=%q", key)
	}
}

func createCommitFixture(t *testing.T, f testsupport.Fixture, s *Service) model.Save {
	t.Helper()
	save := model.Save{ID: uuid.NewString(), UserID: f.Principal.User.ID, Game: model.Game{ID: f.Game.ID}, Kind: "checkpoint", Name: "First", SizeBytes: 3, StorageKey: "saves/first", PayloadHash: "first", LastCommitID: uuid.NewString(), Extinfo: model.Extinfo{CoreID: "fceumm", ProviderID: "emulatorjs", TargetID: "fceumm", CoreFingerprint: "fingerprint", ROMHash: f.Game.ContentHash, CheckpointFormat: "format", Content: json.RawMessage(`{"kind":"SINGLE_FILE","entryFile":"game.nes"}`), RuntimeOptions: json.RawMessage(`{}`)}}
	if _, err := s.commit(t.Context(), save, true); err != nil {
		t.Fatal(err)
	}
	current, err := f.Repository.Save(t.Context(), save.UserID, save.ID)
	if err != nil || current.Version != 1 {
		t.Fatalf("created=%+v error=%v", current, err)
	}
	return current
}

func raceConcurrentCommit(t *testing.T, s *Service, save model.Save) model.Save {
	t.Helper()
	save.Version = 1
	start := make(chan struct{})
	results := make(chan error, 2)
	for i := range 2 {
		candidate := save
		candidate.LastCommitID = uuid.NewString()
		candidate.PayloadHash = candidate.LastCommitID
		candidate.StorageKey = "saves/" + candidate.LastCommitID
		candidate.Name = []string{"Second", "Third"}[i]
		go func() {
			<-start
			_, err := s.commit(t.Context(), candidate, false)
			results <- err
		}()
	}
	close(start)
	success, conflicts := 0, 0
	for range 2 {
		switch err := <-results; {
		case err == nil:
			success++
		case errors.Is(err, model.ErrConflict):
			conflicts++
		default:
			t.Fatal(err)
		}
	}
	if success != 1 || conflicts != 1 {
		t.Fatalf("success=%d conflicts=%d", success, conflicts)
	}
	current, err := s.Repository.Save(t.Context(), save.UserID, save.ID)
	if err != nil || current.Version != 2 {
		t.Fatalf("overwritten=%+v error=%v", current, err)
	}
	return current
}

func assertCommitRetryAndDeletionFence(t *testing.T, f testsupport.Fixture, s *Service, current model.Save) {
	t.Helper()
	// Repeating the winning domain commit must not create another version.
	if _, err := s.commit(t.Context(), current, false); err != nil {
		t.Fatal(err)
	}
	after, err := f.Repository.Save(t.Context(), current.UserID, current.ID)
	if err != nil || after.Version != 2 {
		t.Fatalf("retry=%+v error=%v", after, err)
	}
	if err = f.Repository.TransitionGame(t.Context(), f.Game.ID, "published", "deleted", 2, 3000); err != nil {
		t.Fatal(err)
	}
	current.Version, current.LastCommitID = 2, uuid.NewString()
	if _, err = s.commit(t.Context(), current, false); !errors.Is(err, model.ErrNotFound) {
		t.Fatalf("deleted overwrite=%v", err)
	}
	newSave := current
	newSave.ID = uuid.NewString()
	if _, err = s.commit(t.Context(), newSave, true); !errors.Is(err, model.ErrNotFound) {
		t.Fatalf("deleted create=%v", err)
	}
	if count, err := f.Repository.Count(t.Context(), "SELECT count(*) FROM save_tab"); err != nil || count != 1 {
		t.Fatalf("saves=%d error=%v", count, err)
	}
}

func TestSaveOverwriteRefreshesRetiredFileGrace(t *testing.T) {
	f := testsupport.Library(t)
	f.Publish(t)
	store := openSaveStore(t)
	now := time.Now().Truncate(time.Second)
	s := &Service{Repository: f.Repository, Storage: store, Now: func() time.Time { return now }}
	saveID := uuid.NewString()
	oldPayload := writeSaveFile(t, store, saveID, "old-payload")
	oldShot := writeSaveFile(t, store, saveID, "old-shot")
	ageSaveFiles(t, store, now.Add(-72*time.Hour), oldPayload.Key, oldShot.Key)
	initial := model.Save{
		ID: saveID, UserID: f.Principal.User.ID, Game: model.Game{ID: f.Game.ID}, Kind: "checkpoint", Name: "First",
		SizeBytes: oldPayload.Size, StorageKey: oldPayload.Key, ScreenshotKey: oldShot.Key,
		PayloadHash: oldPayload.SHA256, LastCommitID: uuid.NewString(),
		Extinfo: model.Extinfo{CoreID: "fceumm", ProviderID: "emulatorjs", TargetID: "fceumm", CoreFingerprint: "fp", ROMHash: f.Game.ContentHash, CheckpointFormat: "format", Content: json.RawMessage(`{"kind":"SINGLE_FILE","entryFile":"game.nes"}`), RuntimeOptions: json.RawMessage(`{}`)},
	}
	if _, err := s.commit(t.Context(), initial, true); err != nil {
		t.Fatal(err)
	}
	newPayload := writeSaveFile(t, store, saveID, "new-payload")
	newShot := writeSaveFile(t, store, saveID, "new-shot")
	updated := initial
	updated.Version, updated.LastCommitID = 1, uuid.NewString()
	updated.StorageKey, updated.PayloadHash, updated.SizeBytes = newPayload.Key, newPayload.SHA256, newPayload.Size
	updated.ScreenshotKey = newShot.Key
	retired, err := s.commit(t.Context(), updated, false)
	if err != nil || len(retired) != 2 {
		t.Fatalf("retired=%v err=%v want 2 keys", retired, err)
	}
	s.touchRetired(retired)
	assertSaveFilesRefreshed(t, store, now, retired...)
}

func openSaveStore(t *testing.T) *storage.Store {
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
	return store
}

func writeSaveFile(t *testing.T, store *storage.Store, saveID, body string) storage.File {
	t.Helper()
	written, err := store.Write(t.Context(), "saves", saveID, strings.NewReader(body), 1024)
	if err != nil {
		t.Fatal(err)
	}
	return written
}

func ageSaveFiles(t *testing.T, store *storage.Store, at time.Time, keys ...string) {
	t.Helper()
	for _, key := range keys {
		abs, err := store.Absolute(key)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.Chtimes(abs, at, at); err != nil {
			t.Fatal(err)
		}
	}
}

func assertSaveFilesRefreshed(t *testing.T, store *storage.Store, since time.Time, keys ...string) {
	t.Helper()
	for _, key := range keys {
		abs, err := store.Absolute(key)
		if err != nil {
			t.Fatal(err)
		}
		info, err := os.Stat(abs)
		if err != nil || info.ModTime().Before(since.Add(-time.Second)) {
			t.Fatalf("retired save key %s mtime=%v want >= %v err=%v", key, info.ModTime(), since, err)
		}
	}
}
