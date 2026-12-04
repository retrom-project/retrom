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
)

func TestContentFileExtractsNormalizedZipAndLoveArchives(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name   string
		file   string
		method uint16
	}{
		{"store zip", "game.zip", zip.Store},
		{"store love", "game.love", zip.Store},
		{"deflate love", "Game.LOVE", zip.Deflate},
	}
	want := map[string][]byte{
		"main.lua":       []byte("function love.load() end\n"),
		"conf.lua":       []byte("function love.conf(t) end\n"),
		"assets/msg.txt": []byte("hello"),
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			store := openTestStore(t)
			dir := t.TempDir()
			writeArchiveFixture(t, filepath.Join(dir, tc.file), tc.method, want)
			root, err := os.OpenRoot(dir)
			if err != nil {
				t.Fatal(err)
			}
			defer closeRoot(root)
			s := &Service{
				Storage: store,
				Runtime: &runtimeclient.Client{Bindings: []runtimeclient.Binding{{
					CoreID: "love", PlatformIDs: []string{"love2d"}, ContentKinds: []string{"LOVE_PROJECT"},
				}}},
			}
			target := model.Directory{PlatformID: "love2d", DefaultCoreID: "love"}
			content, _, err := s.contentFile(t.Context(), root, "11111111-1111-4111-8111-111111111111", tc.file, target)
			if err != nil {
				t.Fatalf("extract %s failed: %v", tc.file, err)
			}
			if len(content.Files) != len(want) {
				t.Fatalf("got %d files, want %d", len(content.Files), len(want))
			}
			for _, file := range content.Files {
				payload, ok := want[file.LogicalKey]
				if !ok {
					t.Fatalf("unexpected member %q", file.LogicalKey)
				}
				assertStoredBytes(t, store, file.StorageKey, payload)
			}
		})
	}
}

func TestContentFileRespectsKeepArchiveAndRejectsCorruptLoveArchive(t *testing.T) {
	t.Parallel()
	store := openTestStore(t)
	dir := t.TempDir()
	raw := writeArchiveFixture(t, filepath.Join(dir, "kept.love"), zip.Store, map[string][]byte{
		"main.lua": []byte("return true\n"),
	})
	if err := os.WriteFile(filepath.Join(dir, "broken.love"), []byte("not-a-zip"), 0o600); err != nil {
		t.Fatal(err)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer closeRoot(root)

	keepService := &Service{
		Storage: store,
		Runtime: &runtimeclient.Client{Bindings: []runtimeclient.Binding{{
			CoreID: "love", PlatformIDs: []string{"love2d"},
			ContentKinds: []string{"LOVE_PROJECT"}, ArchiveExtensions: []string{"love"},
		}}},
	}
	target := model.Directory{PlatformID: "love2d", DefaultCoreID: "love"}
	kept, _, err := keepService.contentFile(t.Context(), root, "22222222-2222-4222-8222-222222222222", "kept.love", target)
	if err != nil || len(kept.Files) != 1 || kept.Files[0].LogicalKey != "kept.love" {
		t.Fatalf("keepArchive failed: files=%+v err=%v", kept.Files, err)
	}
	assertStoredBytes(t, store, kept.Files[0].StorageKey, raw)

	extractService := &Service{Storage: store, Runtime: &runtimeclient.Client{}}
	if _, _, err = extractService.contentFile(
		t.Context(), root, "33333333-3333-4333-8333-333333333333", "broken.love", target,
	); err == nil {
		t.Fatal("corrupt .love archive was accepted")
	}
}

func openTestStore(t *testing.T) *storage.Store {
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

func writeArchiveFixture(t *testing.T, dest string, method uint16, files map[string][]byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	writer := zip.NewWriter(&buf)
	for name, body := range files {
		member, err := writer.CreateHeader(&zip.FileHeader{Name: name, Method: method})
		if err != nil {
			t.Fatal(err)
		}
		if _, err = member.Write(body); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	data := buf.Bytes()
	if err := os.WriteFile(dest, data, 0o600); err != nil {
		t.Fatal(err)
	}
	return data
}
