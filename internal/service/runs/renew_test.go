package runs

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/uuid"

	"retrom/internal/storage"
)

func TestRenewResourcesThrottlesTouchAndClearsOnClose(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	store, err := storage.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	key := "runs/" + uuid.NewString() + "/" + uuid.NewString()
	full := filepath.Join(root, "work", key)
	if err = os.MkdirAll(filepath.Dir(full), 0o700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(full, []byte("ok"), 0o600); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)
	svc := &Service{Storage: store, Now: func() time.Time { return now }}
	svc.renewResources([]string{key})
	info1, err := os.Stat(full)
	if err != nil {
		t.Fatal(err)
	}
	now = now.Add(30 * time.Second)
	svc.renewResources([]string{key})
	info2, err := os.Stat(full)
	if err != nil {
		t.Fatal(err)
	}
	if !info2.ModTime().Equal(info1.ModTime()) {
		t.Fatalf("mtime updated inside throttle window: %v -> %v", info1.ModTime(), info2.ModTime())
	}
	now = now.Add(40 * time.Second)
	svc.renewResources([]string{key})
	info3, err := os.Stat(full)
	if err != nil {
		t.Fatal(err)
	}
	if !info3.ModTime().After(info1.ModTime()) {
		t.Fatalf("mtime not refreshed after throttle window: %v -> %v", info1.ModTime(), info3.ModTime())
	}
	svc.clearRenewed([]string{key})
	if len(svc.renewed) != 0 {
		t.Fatalf("renewed entries not cleared: %+v", svc.renewed)
	}
}
