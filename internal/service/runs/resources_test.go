package runs

import (
	"context"
	"errors"
	"net/url"
	"path"
	"testing"

	"retrom/internal/model"
	"retrom/internal/runtimeclient"
)

func TestResourceURLPreservesDriverNameAndEscapesProjectFilename(t *testing.T) {
	t.Parallel()
	for _, name := range []string{"1941.zip", "项目/画面 #1.cue"} {
		file := blob(model.ContentFile{LogicalKey: name})
		parsed, err := url.Parse(ResourceURL("run", file))
		if err != nil {
			t.Fatal(err)
		}
		if parsed.RawQuery != "" || parsed.Fragment != "" || path.Base(parsed.Path) != path.Base(name) {
			t.Fatalf("resource URL changed the filename: %s", parsed)
		}
		if file.Filename != path.Base(name) || path.Base(parsed.Path) == file.ID {
			t.Fatal("opaque resource identity replaced the actual filename")
		}
	}
}

func TestPlanVirtualFilenamePreservesOriginalBlobIdentity(t *testing.T) {
	t.Parallel()
	original := model.ContentFile{ID: "file-id", LogicalKey: "original.zip", SHA256: "raw-digest", SizeBytes: 42}
	byKey := map[string]model.ContentFile{original.LogicalKey: original}
	for _, kind := range []string{"ROM_BLOB", "SEEKABLE_BLOB"} {
		plan := runtimeclient.Resource{
			Kind: kind, Files: []string{original.LogicalKey},
			Paths: map[string]string{original.LogicalKey: "1941.zip"},
		}
		selected, err := selectPlanFiles(byKey, plan)
		if err != nil {
			t.Fatal(err)
		}
		expected := blob(original)
		if len(selected) != 1 || selected[0].ID == "" {
			t.Fatal("run blob identity is missing")
		}
		expected.ID = selected[0].ID
		expected.Filename = "1941.zip"
		if len(selected) != 1 || selected[0] != expected || byKey[original.LogicalKey] != original {
			t.Fatal("virtual filename changed the original file, digest or logical key")
		}
		if path.Base(ResourceURL("run", selected[0])) != "1941.zip" {
			t.Fatal("runtime resource URL did not use the selected driver basename")
		}
	}
}

func TestPlanRejectsUnsafeBlobFilenameAndKeepsTreePaths(t *testing.T) {
	t.Parallel()
	byKey := map[string]model.ContentFile{"original.zip": {LogicalKey: "original.zip"}}
	plan := runtimeclient.Resource{Kind: "ROM_BLOB", Files: []string{"original.zip"}}
	for _, name := range []string{"../game.zip", "/game.zip", "nested/game.zip"} {
		plan.Paths = map[string]string{"original.zip": name}
		if _, err := selectPlanFiles(byKey, plan); !errors.Is(err, model.ErrInvalid) {
			t.Fatalf("unsafe virtual basename %q accepted: %v", name, err)
		}
	}
	plan.Kind = "FILE_TREE"
	selected, err := selectPlanFiles(byKey, plan)
	if err != nil || len(selected) != 1 || selected[0].Filename != "original.zip" {
		t.Fatalf("file tree mapping was changed by blob naming: %v", err)
	}
}

func TestParentFileSetPreservesEachOriginalArchive(t *testing.T) {
	t.Parallel()
	files := []Blob{
		{ID: "base-id", Filename: "BASE.ZIP", LogicalPath: "stored/BASE.ZIP", SHA256: "base-digest", SizeBytes: 101},
		{ID: "grand-id", Filename: "grand.zip", LogicalPath: "stored/grand.zip", SHA256: "grand-digest", SizeBytes: 202},
	}
	plan := runtimeclient.Resource{
		Kind: "EXTERNAL_FILE_SET", Role: "parent",
		Paths: map[string]string{"stored/BASE.ZIP": "base.zip", "stored/grand.zip": "grand.zip"},
	}
	run := &Context{Run: model.Run{ID: "run-id"}}
	resource := map[string]any{}
	service := &Service{}
	// No runtime process or storage is available: delivery must use the original file locators.
	if err := service.resourcePlan(context.Background(), run, resource, files, plan, runtimeclient.Prepared{}); err != nil {
		t.Fatal(err)
	}
	actual, ok := resource["files"].([]map[string]any)
	if !ok || len(actual) != len(files) {
		t.Fatal("parent file set is missing")
	}
	for i, file := range files {
		if actual[i]["sha256"] != file.SHA256 || actual[i]["sizeBytes"] != file.SizeBytes ||
			actual[i]["url"] != ResourceURL(run.Run.ID, file) || actual[i]["logicalName"] != file.LogicalPath ||
			actual[i]["virtualPath"] != plan.Paths[file.LogicalPath] {
			t.Fatalf("parent archive identity changed: %#v", actual[i])
		}
	}
}

func TestTreePlaintextCompressiblePolicy(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		path string
		size int64
		want bool
	}{
		{"json in range", "data/Map001.json", 4096, true},
		{"uppercase json", "DATA/SYSTEM.JSON", 1024, true},
		{"js at max limit", "js/plugins.js", 2 * 1024 * 1024, true},
		{"ks script", "scenario/first.ks", 8192, true},
		{"tjs script", "startup.tjs", 2048, true},
		{"lua script", "script/main.lua", 4096, true},
		{"css stylesheet", "css/game.css", 2048, true},
		{"html entry", "index.html", 2048, true},
		{"txt script", "nscript.txt", 4096, true},
		{"too small json", "data/tiny.json", 1023, false},
		{"too large json", "data/huge.json", 2*1024*1024 + 1, false},
		{"binary png", "img/title.png", 65536, false},
		{"binary ogg", "audio/bgm.ogg", 65536, false},
		{"binary wasm", "engine.wasm", 65536, false},
		{"binary archive", "data.xp3", 65536, false},
	}

	byKey := make(map[string]model.ContentFile, len(cases))
	keys := make([]string, 0, len(cases))
	for _, tc := range cases {
		byKey[tc.path] = model.ContentFile{LogicalKey: tc.path, SizeBytes: tc.size, SHA256: "abc"}
		keys = append(keys, tc.path)
	}

	for _, kind := range []string{"FILE_TREE", "NATIVE_WEB", "ISOLATED_WEB"} {
		t.Run(kind, func(t *testing.T) {
			plan := runtimeclient.Resource{Kind: kind, Files: keys}
			selected, err := selectPlanFiles(byKey, plan)
			if err != nil {
				t.Fatal(err)
			}
			gotByPath := make(map[string]bool, len(selected))
			for _, item := range selected {
				gotByPath[item.LogicalPath] = item.Compressible
			}
			for _, tc := range cases {
				if got := gotByPath[tc.path]; got != tc.want {
					t.Errorf("%s %s (%s, %d bytes): Compressible=%v, want %v",
						kind, tc.name, tc.path, tc.size, got, tc.want)
				}
			}
		})
	}

	// Non-tree ROM blobs must never be marked compressible even when named .json.
	romPlan := runtimeclient.Resource{Kind: "ROM_BLOB", Files: []string{"data/Map001.json"}}
	romSelected, err := selectPlanFiles(byKey, romPlan)
	if err != nil {
		t.Fatal(err)
	}
	if len(romSelected) != 1 || romSelected[0].Compressible {
		t.Fatalf("ROM_BLOB unexpectedly marked compressible: %+v", romSelected)
	}
}
