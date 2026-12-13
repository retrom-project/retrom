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
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if closeErr := store.Close(); closeErr != nil {
			t.Error(closeErr)
		}
	})
	saveID := uuid.NewString()
	oldPayload, err := store.Write(t.Context(), "saves", saveID, strings.NewReader("old"), 1024)
	if err != nil {
		t.Fatal(err)
	}
	keptShot, err := store.Write(t.Context(), "saves", saveID, strings.NewReader("shot"), 1024)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().Truncate(time.Second)
	oldTime := now.Add(-48 * time.Hour)
	for _, key := range []string{oldPayload.Key, keptShot.Key} {
		abs, absErr := store.Absolute(key)
		if absErr != nil {
			t.Fatal(absErr)
		}
		if err = os.Chtimes(abs, oldTime, oldTime); err != nil {
			t.Fatal(err)
		}
	}
	retired := replacedSaveKeys(
		model.Save{StorageKey: oldPayload.Key, ScreenshotKey: keptShot.Key},
		model.Save{StorageKey: "saves/" + saveID + "/new", ScreenshotKey: keptShot.Key},
	)
	if len(retired) != 1 || retired[0] != oldPayload.Key {
		t.Fatalf("retired=%v want [%s]", retired, oldPayload.Key)
	}
	s := &Service{Storage: store, Now: func() time.Time { return now }}
	s.touchRetired(retired)
	oldAbs, err := store.Absolute(oldPayload.Key)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(oldAbs)
	if err != nil || info.ModTime().Before(now.Add(-time.Second)) {
		t.Fatalf("retired payload mtime=%v want >= %v err=%v", info.ModTime(), now, err)
	}
	keptAbs, err := store.Absolute(keptShot.Key)
	if err != nil {
		t.Fatal(err)
	}
	keptInfo, err := os.Stat(keptAbs)
	if err != nil || !keptInfo.ModTime().Equal(oldTime) {
		t.Fatalf("unchanged screenshot mtime=%v want %v err=%v", keptInfo.ModTime(), oldTime, err)
	}
}
