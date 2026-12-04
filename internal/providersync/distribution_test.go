package providersync

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync/atomic"
	"testing"
)

type distributionFixture struct {
	dir, inputs string
	artifacts   map[string][]byte
	coreSHA     map[string]string
}

func distributionRelease(t *testing.T, version string, cores map[string]string) distributionFixture {
	t.Helper()
	out := distributionFixture{dir: t.TempDir(), artifacts: map[string][]byte{}, coreSHA: map[string]string{}}
	artifacts := make([]map[string]any, 0, len(cores)+3)
	for id, content := range cores {
		data := []byte(content)
		sum := digest(data)
		out.artifacts[sum] = data
		out.coreSHA[id] = sum
		artifacts = append(artifacts, map[string]any{"id": id, "source": map[string]any{"kind": "github-release", "repository": "https://github.com/retrom-project/fixture", "tag": "retrom-core-1-r1", "commit": strings.Repeat("a", 40), "asset": id + ".wasm"}, "format": "raw", "sizeBytes": len(data), "sha256": sum})
	}
	providers := make([]map[string]any, 0, 2)
	for _, id := range []string{"emulatorjs", "retrom-runtime"} {
		own := map[string][]byte{"client.mjs": []byte("export default {};\n"), "provider.json": []byte(`{"providerApiVersion":1,"providerId":"` + id + `","clientModulePath":"client.mjs","providerVersion":"` + version + `","targets":[{"id":"fixture","checkpoint":null}]}`), "provenance.json": []byte("{}"), "runtime-fingerprints.json": []byte("{}")}
		entries := make([]integrityFile, 0, len(cores)+len(own))
		files := make([]map[string]any, 0, len(cores)+len(own)+1)
		for core, content := range cores {
			path := "assets/" + core + ".wasm"
			entry := integrityFile{Path: path, SizeBytes: int64(len(content)), SHA256: out.coreSHA[core], MediaType: "application/wasm"}
			entries = append(entries, entry)
			files = append(files, distributionFile(entry, core, nil))
		}
		for path, data := range own {
			entry := integrityFile{Path: path, SizeBytes: int64(len(data)), SHA256: digest(data), MediaType: fixtureMedia(path)}
			entries = append(entries, entry)
			files = append(files, distributionFile(entry, id, path))
		}
		sort.Slice(entries, func(i, j int) bool { return entries[i].Path < entries[j].Path })
		integrity := fixtureIntegrity(t, entries)
		own["integrity.json"] = integrity
		files = append(files, distributionFile(integrityFile{Path: "integrity.json", SizeBytes: int64(len(integrity)), SHA256: digest(integrity), MediaType: fixtureMedia("integrity.json")}, id, "integrity.json"))
		archive := distributionTar(t, own)
		out.artifacts[digest(archive)] = archive
		artifacts = append(artifacts, map[string]any{"id": id, "source": map[string]any{"kind": "runtime", "asset": id + "-own-" + version + ".tar.gz"}, "format": "tar.gz", "sizeBytes": len(archive), "sha256": digest(archive)})
		var size int64
		for _, file := range files {
			value, ok := file["sizeBytes"].(int64)
			if !ok {
				t.Fatal("invalid fixture size")
			}
			size += value
		}
		providers = append(providers, map[string]any{"providerId": id, "providerVersion": version, "bundleSha256": digest(integrity), "manifestSha256": digest(own["provider.json"]), "moduleSha256": digest(own["client.mjs"]), "fileCount": len(files), "unpackedSizeBytes": size, "files": files})
	}
	artifacts = append(artifacts, map[string]any{"id": "tool", "source": map[string]any{"kind": "runtime", "asset": "host-tool.tar.gz"}, "format": "tar.gz", "sizeBytes": 4, "sha256": digest([]byte("tool"))})
	manifest := map[string]any{"schemaVersion": 2, "repository": "https://github.com/retrom-project/retrom-runtime", "sourceTreeSha256": strings.Repeat("b", 64), "release": nil, "tool": map[string]any{"artifactId": "tool"}, "artifacts": artifacts, "providers": providers}
	data, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	out.inputs = filepath.Join(out.dir, "runtime-inputs.json")
	writeFile(t, out.inputs, data)
	for name, data := range out.artifacts {
		writeFile(t, filepath.Join(out.dir, name), data)
	}
	return out
}

func distributionFile(file integrityFile, id string, member any) map[string]any {
	return map[string]any{"path": file.Path, "sizeBytes": file.SizeBytes, "sha256": file.SHA256, "mediaType": file.MediaType, "artifactId": id, "member": member}
}

func fixtureMedia(path string) string {
	if strings.HasSuffix(path, ".mjs") {
		return "text/javascript; charset=utf-8"
	}
	return "application/json; charset=utf-8"
}

func fixtureIntegrity(t *testing.T, files []integrityFile) []byte {
	t.Helper()
	value := struct {
		SchemaVersion int             `json:"schemaVersion"`
		Files         []integrityFile `json:"files"`
	}{1, files}
	var out bytes.Buffer
	encoder := json.NewEncoder(&out)
	encoder.SetEscapeHTML(false)
	encoder.SetIndent("", "  ")
	if err := encoder.Encode(value); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func distributionTar(t *testing.T, files map[string][]byte) []byte {
	t.Helper()
	var out bytes.Buffer
	gz := gzip.NewWriter(&out)
	writer := tar.NewWriter(gz)
	paths := make([]string, 0, len(files))
	for path := range files {
		paths = append(paths, path)
	}
	sort.Strings(paths)
	for _, path := range paths {
		data := files[path]
		if err := writer.WriteHeader(&tar.Header{Name: path, Size: int64(len(data)), Mode: 0o644, Typeflag: tar.TypeReg}); err != nil {
			t.Fatal(err)
		}
		if _, err := writer.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func TestDistributionInitialRepeatAndOneCoreUpdate(t *testing.T) {
	first := distributionRelease(t, "1.0.0", map[string]string{"stable": "same", "changing": "old"})
	second := distributionRelease(t, "1.0.1", map[string]string{"stable": "same", "changing": "new"})
	var requests atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		for _, f := range []distributionFixture{first, second} {
			if data, ok := f.artifacts[strings.TrimPrefix(r.URL.Path, "/")]; ok {
				_, _ = w.Write(data)
				return
			}
		}
		http.NotFound(w, r)
	}))
	defer server.Close()
	root := t.TempDir()
	options := Options{Inputs: first.inputs, Root: root, Source: server.URL, Mode: ModeProduction}
	result, err := Sync(context.Background(), options)
	if err != nil {
		t.Fatal(err)
	}
	if requests.Load() != 4 || result.DownloadedBytes == 0 {
		t.Fatalf("first install: requests=%d result=%+v", requests.Load(), result)
	}
	options.Source = "/unavailable"
	repeat, err := Sync(context.Background(), options)
	if err != nil || !repeat.Reused || requests.Load() != 4 {
		t.Fatalf("repeat: %+v %v requests=%d", repeat, err, requests.Load())
	}
	options.Inputs = second.inputs
	options.Source = server.URL
	before := requests.Load()
	update, err := Sync(context.Background(), options)
	if err != nil {
		t.Fatal(err)
	}
	if requests.Load()-before != 3 {
		t.Fatalf("update fetched %d artifacts: %+v", requests.Load()-before, update)
	}
}

func TestDistributionSharedCacheAndFailedUpdateKeepActive(t *testing.T) {
	first := distributionRelease(t, "1.0.0", map[string]string{"stable": "same"})
	second := distributionRelease(t, "1.0.1", map[string]string{"stable": "changed"})
	cache := t.TempDir()
	root := t.TempDir()
	options := Options{Inputs: first.inputs, Root: root, Source: first.dir, Cache: cache, Mode: ModeProduction}
	if _, err := Sync(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	options.Root = t.TempDir()
	options.Source = "/unavailable"
	if _, err := Sync(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	active, err := os.ReadFile(filepath.Join(root, "active.json"))
	if err != nil {
		t.Fatal(err)
	}
	options.Root = root
	options.Inputs = second.inputs
	options.Source = second.dir
	writeFile(t, filepath.Join(second.dir, second.coreSHA["stable"]), []byte("corrupt"))
	if _, err = Sync(context.Background(), options); err == nil {
		t.Fatal("bad update accepted")
	}
	actual, _ := os.ReadFile(filepath.Join(root, "active.json"))
	if !bytes.Equal(active, actual) {
		t.Fatal("failed update changed active")
	}
	options.Inputs = first.inputs
	options.Full = true
	if _, err = Sync(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	options.Inputs = second.inputs
	free := freeSpace
	freeSpace = func(string) (int64, error) { return 0, nil }
	t.Cleanup(func() { freeSpace = free })
	if _, err = Sync(context.Background(), options); !errors.Is(err, ErrSpace) {
		t.Fatalf("space check: %v", err)
	}
}

func TestDistributionFullRepairReplacesCorruptHardLinks(t *testing.T) {
	release := distributionRelease(t, "1.0.0", map[string]string{"core": "data"})
	root := t.TempDir()
	options := Options{Inputs: release.inputs, Root: root, Source: release.dir, Mode: ModeProduction}
	if _, err := Sync(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	matches, err := filepath.Glob(filepath.Join(root, "installed", "emulatorjs", "*", "assets", "core.wasm"))
	if err != nil || len(matches) != 1 {
		t.Fatal(matches, err)
	}
	writeFile(t, matches[0], []byte("evil"))
	options.Full = true
	if _, err = Sync(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	options.Source = "/offline"
	result, err := Sync(context.Background(), options)
	if err != nil || !result.Reused || result.DownloadedBytes != 0 {
		t.Fatalf("repair did not converge: %+v %v", result, err)
	}
	if hashFile(matches[0]) != release.coreSHA["core"] {
		t.Fatal("installed bytes not repaired")
	}
}

func TestDistributionProductionRetiresOnlyChangedCore(t *testing.T) {
	first := distributionRelease(t, "1.0.0", map[string]string{"a": "a", "b": "b", "c": "old"})
	second := distributionRelease(t, "1.0.1", map[string]string{"a": "a", "b": "b", "c": "new"})
	root := t.TempDir()
	options := Options{Inputs: first.inputs, Root: root, Source: first.dir, Mode: ModeProduction}
	if _, err := Sync(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	stable := filepath.Join(root, "artifacts", first.coreSHA["a"], "archive")
	before, err := os.Stat(stable)
	if err != nil {
		t.Fatal(err)
	}
	options.Inputs = second.inputs
	options.Source = second.dir
	if _, err = Sync(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	after, err := os.Stat(stable)
	if err != nil || !os.SameFile(before, after) || !before.ModTime().Equal(after.ModTime()) {
		t.Fatal("unchanged archive was rewritten", err)
	}
	if exists(filepath.Join(root, "artifacts", first.coreSHA["c"])) || !exists(filepath.Join(root, "artifacts", second.coreSHA["c"])) {
		t.Fatal("retired core not replaced")
	}
}

func TestDistributionSharedGCKeepsOtherRegisteredRoots(t *testing.T) {
	first := distributionRelease(t, "1.0.0", map[string]string{"core": "old"})
	second := distributionRelease(t, "1.0.1", map[string]string{"core": "new"})
	cache := t.TempDir()
	root := t.TempDir()
	other := t.TempDir()
	options := Options{Inputs: first.inputs, Root: root, Source: first.dir, Mode: ModeTooling, Cache: cache}
	if _, err := Sync(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	options.Root = other
	if _, err := Sync(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	options.Root = root
	options.Inputs = second.inputs
	options.Source = second.dir
	if _, err := Sync(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	if _, err := CollectGarbage(cache, []string{root}); err != nil {
		t.Fatal(err)
	}
	if !exists(filepath.Join(cache, first.coreSHA["core"])) {
		t.Fatal("another root's core removed")
	}
	if err := os.RemoveAll(other); err != nil {
		t.Fatal(err)
	}
	if _, err := CollectGarbage(cache, []string{root}); err != nil {
		t.Fatal(err)
	}
	if exists(filepath.Join(cache, first.coreSHA["core"])) {
		t.Fatal("unused retired core retained")
	}
}

func TestDistributionFailedActivePublishRestoresReadyBeforeGC(t *testing.T) {
	first := distributionRelease(t, "1.0.0", map[string]string{"core": "old"})
	second := distributionRelease(t, "1.0.1", map[string]string{"core": "new"})
	root := t.TempDir()
	cache := t.TempDir()
	options := Options{Inputs: first.inputs, Root: root, Source: first.dir, Mode: ModeTooling, Cache: cache}
	if _, err := Sync(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	ready, err := os.ReadFile(filepath.Join(root, "ready.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err = os.Mkdir(filepath.Join(root, "active.json.pending"), 0o755); err != nil {
		t.Fatal(err)
	}
	options.Inputs = second.inputs
	options.Source = second.dir
	if _, err = Sync(context.Background(), options); err == nil {
		t.Fatal("active publication unexpectedly succeeded")
	}
	current, err := os.ReadFile(filepath.Join(root, "ready.json"))
	if err != nil || !bytes.Equal(ready, current) {
		t.Fatal("ready marker advanced before active", err)
	}
	if _, err = CollectGarbage(cache, nil); err != nil {
		t.Fatal(err)
	}
	if !exists(filepath.Join(cache, first.coreSHA["core"])) {
		t.Fatal("failed activation lost old core")
	}
}

func TestDistributionSeedsVerifiedV1InstalledBytesWithoutArchive(t *testing.T) {
	release := distributionRelease(t, "1.0.1", map[string]string{"core": "same-existing-core"})
	root := t.TempDir()
	old := filepath.Join(root, "installed", "emulatorjs", strings.Repeat("c", 64), "assets")
	if err := os.MkdirAll(old, 0o755); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(old, "core.wasm"), []byte("same-existing-core"))
	legacyChunk := filepath.Join(root, "chunks", strings.Repeat("d", 64))
	if err := os.MkdirAll(legacyChunk, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(release.dir, release.coreSHA["core"])); err != nil {
		t.Fatal(err)
	}
	result, err := Sync(context.Background(), Options{Inputs: release.inputs, Root: root, Source: release.dir, Mode: ModeProduction})
	if err != nil || result.SeededArtifacts < 1 {
		t.Fatalf("existing installed core not seeded: %+v %v", result, err)
	}
	cached := filepath.Join(root, "artifacts", release.coreSHA["core"])
	if exists(filepath.Join(cached, "archive")) || !exists(filepath.Join(cached, "seeded.json")) {
		t.Fatal("file seed fabricated an archive identity")
	}
	if exists(legacyChunk) {
		t.Fatal("successful V2 activation left retired V1 chunks")
	}
}

func TestDistributionInterruptedReadyCannotDiscardActiveCore(t *testing.T) {
	first := distributionRelease(t, "1.0.0", map[string]string{"core": "old"})
	second := distributionRelease(t, "1.0.1", map[string]string{"core": "new"})
	root := t.TempDir()
	cache := t.TempDir()
	options := Options{Inputs: first.inputs, Root: root, Source: first.dir, Cache: cache, Mode: ModeTooling}
	if _, err := Sync(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	newer, err := newSyncer(Options{Inputs: second.inputs, Root: root, Source: second.dir, Cache: cache, Mode: ModeTooling})
	if err != nil {
		t.Fatal(err)
	}
	if err = writeJSON(filepath.Join(root, "ready.json"), newer.distributionMarker()); err != nil {
		t.Fatal(err)
	}
	if _, err = CollectGarbage(cache, nil); !errors.Is(err, ErrInputsInvalid) {
		t.Fatalf("inconsistent root accepted: %v", err)
	}
	if !exists(filepath.Join(cache, first.coreSHA["core"])) {
		t.Fatal("interrupted activation deleted active core")
	}
}
