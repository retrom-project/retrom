package scans

import (
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"retrom/internal/model"
	"retrom/internal/runtimeclient"
	"retrom/internal/storage"

	"github.com/google/uuid"
)

func TestKRKRArchiveExtractionDoesNotStageExtraOriginCopy(t *testing.T) {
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
	source := t.TempDir()
	var buffer bytes.Buffer
	writer := zip.NewWriter(&buffer)
	member, err := writer.Create("data.xp3")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = member.Write([]byte("xp3-bytes")); err != nil {
		t.Fatal(err)
	}
	if err = writer.Close(); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(source, "game.zip"), buffer.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	root, err := os.OpenRoot(source)
	if err != nil {
		t.Fatal(err)
	}
	defer closeRoot(root)
	s := &Service{Storage: store, Runtime: &runtimeclient.Client{}}
	operation := uuid.NewString()
	files, _, err := s.contentFile(t.Context(), root, operation, "game.zip", model.Directory{PlatformID: "kirikiri"})
	if err != nil || len(files) != 1 || files[0].LogicalKey != "data.xp3" {
		t.Fatalf("files=%+v err=%v", files, err)
	}
	stagingDir, err := store.Absolute("temporary/" + operation)
	if err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(stagingDir)
	if err != nil || len(entries) != 1 {
		t.Fatalf("expected only extracted member in staging, got entries=%d err=%v", len(entries), err)
	}
}
