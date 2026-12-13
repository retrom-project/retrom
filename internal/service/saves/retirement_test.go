package saves

import (
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/storage"
)

func TestReplacedSaveKeysAndTouchRetired(t *testing.T) {
	t.Parallel()
	store := openRetirementUnitStore(t)
	saveID := uuid.NewString()
	oldPayload := writeRetirementUnitFile(t, store, saveID, "old")
	keptShot := writeRetirementUnitFile(t, store, saveID, "shot")
	now := time.Now().Truncate(time.Second)
	oldTime := now.Add(-48 * time.Hour)
	setKeyMtime(t, store, oldTime, oldPayload.Key, keptShot.Key)
	retired := replacedSaveKeys(
		model.Save{StorageKey: oldPayload.Key, ScreenshotKey: keptShot.Key},
		model.Save{StorageKey: "saves/" + saveID + "/new", ScreenshotKey: keptShot.Key},
	)
	if len(retired) != 1 || retired[0] != oldPayload.Key {
		t.Fatalf("retired=%v want [%s]", retired, oldPayload.Key)
	}
	s := &Service{Storage: store, Now: func() time.Time { return now }}
	s.touchRetired(retired)
	if mtime := keyMtime(t, store, oldPayload.Key); mtime.Before(now.Add(-time.Second)) {
		t.Fatalf("retired payload mtime=%v want >= %v", mtime, now)
	}
	if mtime := keyMtime(t, store, keptShot.Key); !mtime.Equal(oldTime) {
		t.Fatalf("unchanged screenshot mtime=%v want %v", mtime, oldTime)
	}
}

func openRetirementUnitStore(t *testing.T) *storage.Store {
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

func writeRetirementUnitFile(t *testing.T, store *storage.Store, saveID, body string) storage.File {
	t.Helper()
	written, err := store.Write(t.Context(), "saves", saveID, strings.NewReader(body), 1024)
	if err != nil {
		t.Fatal(err)
	}
	return written
}

func setKeyMtime(t *testing.T, store *storage.Store, at time.Time, keys ...string) {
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

func keyMtime(t *testing.T, store *storage.Store, key string) time.Time {
	t.Helper()
	abs, err := store.Absolute(key)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(abs)
	if err != nil {
		t.Fatal(err)
	}
	return info.ModTime()
}
