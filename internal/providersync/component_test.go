package providersync

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

// compactRelease uses independently owned core JSON, rather than moving the V2
// final-file table into another runtime-owned descriptor.
func compactRelease(t *testing.T, version string, cores map[string]string) distributionFixture {
	t.Helper()
	return componentRelease(t, version, cores, false)
}

func componentRelease(t *testing.T, version string, cores map[string]string, archive bool) distributionFixture {
	t.Helper()
	f := distributionRelease(t, version, cores)
	var root map[string]any
	readFixtureJSON(t, f.inputs, &root)
	artifacts := map[string]map[string]any{}
	for _, entry := range fixtureArray(t, root["artifacts"]) {
		a := fixtureObject(t, entry)
		artifacts[fixtureString(t, a["id"])] = a
	}
	components := make([]any, 0, len(cores))
	ids := make([]string, 0, len(cores))
	for id := range cores {
		a := artifacts[id]
		source := fixtureObject(t, a["source"])
		if archive {
			componentFixtureArchive(t, &f, a, id)
		}
		source["tag"] = "retrom-core-g" + fixtureString(t, a["sha256"])[:12] + "-r1"
		metadata := map[string]any{"schemaVersion": 1, "repository": source["repository"], "tag": source["tag"], "commit": source["commit"], "assets": []any{map[string]any{"filename": source["asset"], "observedSha256": a["sha256"], "sizeBytes": a["sizeBytes"]}}}
		raw, err := json.Marshal(metadata)
		if err != nil {
			t.Fatal(err)
		}
		f.artifacts[digest(raw)] = raw
		writeFile(t, filepath.Join(f.dir, digest(raw)), raw)
		components = append(components, map[string]any{"id": id, "version": source["tag"], "descriptor": map[string]any{"source": map[string]any{"kind": "github-release", "repository": source["repository"], "tag": source["tag"], "commit": source["commit"], "asset": id + "-release.json"}, "format": "retrom-release-assets-v1", "sha256": digest(raw), "sizeBytes": len(raw)}})
		ids = append(ids, id)
	}
	for _, entry := range fixtureArray(t, root["providers"]) {
		p := fixtureObject(t, entry)
		id := fixtureString(t, p["providerId"])
		own := unpackFixtureTar(t, f.artifacts[fixtureString(t, artifacts[id]["sha256"])])
		profileComponents := make([]any, 0, len(ids))
		for _, core := range ids {
			profileComponents = append(profileComponents, map[string]any{"id": core, "assets": []any{componentFixtureRule(core, archive)}})
		}
		profile, err := json.Marshal(map[string]any{"schemaVersion": 1, "providerId": id, "components": profileComponents})
		if err != nil {
			t.Fatal(err)
		}
		own["component-profiles.json"] = profile
		files := make([]DistributionFile, 0)
		for _, item := range fixtureArray(t, p["files"]) {
			var file DistributionFile
			raw, marshalErr := json.Marshal(item)
			if marshalErr != nil || json.Unmarshal(raw, &file) != nil {
				t.Fatal(marshalErr)
			}
			if file.Path != "integrity.json" {
				files = append(files, file)
			}
		}
		files = append(files, DistributionFile{Path: "component-profiles.json", SHA256: digest(profile), SizeBytes: int64(len(profile)), MediaType: mediaType("component-profiles.json")})
		integrity, err := distributionIntegrity(files)
		if err != nil {
			t.Fatal(err)
		}
		own["integrity.json"] = integrity
		archive := distributionTar(t, own)
		f.artifacts[digest(archive)] = archive
		writeFile(t, filepath.Join(f.dir, digest(archive)), archive)
		a := artifacts[id]
		a["sha256"], a["sizeBytes"] = digest(archive), len(archive)
		p["bundleSha256"] = digest(integrity)
		p["fileCount"] = len(files) + 1
		var size int64
		for _, file := range files {
			size += file.SizeBytes
		}
		p["unpackedSizeBytes"] = size + int64(len(integrity))
		p["package"], p["components"] = a, ids
		delete(p, "files")
	}
	root["schemaVersion"], root["components"], root["tool"] = 3, components, artifacts["tool"]
	delete(root, "artifacts")
	writeFixtureJSON(t, f.inputs, root)
	return f
}

func componentFixtureArchive(t *testing.T, f *distributionFixture, artifact map[string]any, id string) {
	t.Helper()
	raw := artifactZip(t, "package/"+id+".wasm", f.artifacts[f.coreSHA[id]])
	artifact["sha256"], artifact["sizeBytes"], artifact["format"] = digest(raw), len(raw), "zip"
	fixtureObject(t, artifact["source"])["asset"] = id + ".zip"
	f.artifacts[digest(raw)] = raw
	writeFile(t, filepath.Join(f.dir, digest(raw)), raw)
}

func componentFixtureRule(id string, archive bool) map[string]any {
	if archive {
		return map[string]any{"asset": id + ".zip", "format": "zip", "mounts": []any{
			map[string]any{"member": "package/" + id + ".wasm", "path": "assets/" + id + ".wasm"},
		}}
	}
	return map[string]any{"asset": id + ".wasm", "format": "raw", "path": "assets/" + id + ".wasm"}
}

func fixtureString(t *testing.T, value any) string {
	t.Helper()
	text, ok := value.(string)
	if !ok {
		t.Fatal("fixture string required")
	}
	return text
}

func readFixtureJSON(t *testing.T, path string, out any) {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil || json.Unmarshal(raw, out) != nil {
		t.Fatal("read fixture JSON", err)
	}
}

func writeFixtureJSON(t *testing.T, path string, value any) {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, path, raw)
}

func unpackFixtureTar(t *testing.T, raw []byte) map[string][]byte {
	t.Helper()
	gz, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gz.Close() }()
	out := map[string][]byte{}
	reader := tar.NewReader(gz)
	for {
		header, nextErr := reader.Next()
		if nextErr == io.EOF {
			return out
		}
		if nextErr != nil {
			t.Fatal(nextErr)
		}
		out[header.Name], err = io.ReadAll(reader)
		if err != nil {
			t.Fatal(err)
		}
	}
}

func TestCompactColdWarmSharedAndIncrementalGC(t *testing.T) {
	first := compactRelease(t, "1.0.0", map[string]string{"a": "same", "c": "old"})
	second := compactRelease(t, "1.0.1", map[string]string{"a": "same", "c": "new"})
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
	root, cache := t.TempDir(), t.TempDir()
	options := Options{Inputs: first.inputs, Root: root, Cache: cache, Source: server.URL, Mode: ModeProduction}
	result, err := Sync(context.Background(), options)
	assertCompactCold(t, result, err, requests.Load())
	raw, _ := os.ReadFile(first.inputs)
	var marker readyMarker
	readFixtureJSON(t, filepath.Join(root, "ready.json"), &marker)
	if marker.InputsSHA256 != digest(raw) {
		t.Fatal("completion identity must be the compact bytes")
	}
	options.Source = "/offline"
	repeat, err := Sync(context.Background(), options)
	if err != nil || !repeat.Reused || repeat.DownloadedBytes != 0 || requests.Load() != 6 {
		t.Fatalf("compact warm requested a descriptor or archive: %+v %v", repeat, err)
	}
	options.Root = t.TempDir()
	if shared, syncErr := Sync(context.Background(), options); syncErr != nil || shared.DownloadedBytes != 0 {
		t.Fatalf("second root did not share metadata and cores: %+v %v", shared, syncErr)
	}
	if err = os.RemoveAll(options.Root); err != nil {
		t.Fatal(err)
	}
	options.Root, options.Inputs, options.Source = root, second.inputs, server.URL
	assertCompactUpdate(t, first, second, options, &requests)
}

func assertCompactCold(t *testing.T, result Result, err error, requests int64) {
	t.Helper()
	if err != nil || result.DownloadedArtifacts != 6 || requests != 6 {
		t.Fatalf("compact cold: %+v err=%v requests=%d", result, err, requests)
	}
	if result.SeededArtifacts != 0 || result.RepairedArtifacts != 0 {
		t.Fatalf("own-package bootstrap was counted twice: %+v", result)
	}
}

func assertCompactUpdate(t *testing.T, first, second distributionFixture, options Options, requests *atomic.Int64) {
	t.Helper()
	cache := options.Cache
	requestsBefore := requests.Load()
	before, _ := os.Stat(filepath.Join(cache, first.coreSHA["a"], "archive"))
	if _, err := Sync(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	if requests.Load()-requestsBefore != 4 {
		t.Fatalf("incremental update fetched %d objects; expected changed descriptor/core and two own packages", requests.Load()-requestsBefore)
	}
	after, err := os.Stat(filepath.Join(cache, first.coreSHA["a"], "archive"))
	if err != nil || !os.SameFile(before, after) || !before.ModTime().Equal(after.ModTime()) {
		t.Fatal("unchanged component archive rewritten", err)
	}
	if exists(filepath.Join(cache, first.coreSHA["c"])) || !exists(filepath.Join(cache, second.coreSHA["c"])) {
		t.Fatal("c was not replaced by c1 after activation")
	}
}

func TestCompactFailedDescriptorKeepsActiveAndRetiredBytes(t *testing.T) {
	first := compactRelease(t, "1.0.0", map[string]string{"core": "old"})
	second := compactRelease(t, "1.0.1", map[string]string{"core": "new"})
	root := t.TempDir()
	options := Options{Inputs: first.inputs, Root: root, Source: first.dir, Mode: ModeProduction}
	if _, err := Sync(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(filepath.Join(root, "active.json"))
	if err != nil {
		t.Fatal(err)
	}
	var manifest Inputs
	readFixtureJSON(t, second.inputs, &manifest)
	writeFile(t, filepath.Join(second.dir, manifest.Components[0].Descriptor.SHA256), []byte("corrupt"))
	options.Inputs, options.Source = second.inputs, second.dir
	if _, err = Sync(context.Background(), options); err == nil {
		t.Fatal("bad descriptor accepted")
	}
	after, err := os.ReadFile(filepath.Join(root, "active.json"))
	if err != nil || !bytes.Equal(before, after) || !exists(filepath.Join(root, "artifacts", first.coreSHA["core"])) {
		t.Fatal("failed descriptor changed active or collected the old core", err)
	}
}

func TestCompactCachedPlanIdentityIsCheckedAndRepairedOffline(t *testing.T) {
	f := compactRelease(t, "1.0.0", map[string]string{"core": "bytes"})
	root := t.TempDir()
	options := Options{Inputs: f.inputs, Root: root, Source: f.dir, Mode: ModeProduction}
	if _, err := Sync(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(f.inputs)
	name := digest(raw) + ".json"
	for _, directory := range []string{filepath.Join(root, "resolved"), filepath.Join(root, "artifacts", "resolved")} {
		var value resolvedComponents
		path := filepath.Join(directory, name)
		readFixtureJSON(t, path, &value)
		value.Inputs.Providers[0].BundleSHA256 = strings.Repeat("0", 64)
		writeFixtureJSON(t, path, value)
	}
	options.Source = "/offline"
	result, err := Sync(context.Background(), options)
	if err != nil || !result.Reused || result.DownloadedBytes != 0 {
		t.Fatalf("cached-plan repair: %+v %v", result, err)
	}
	var plan resolvedComponents
	readFixtureJSON(t, filepath.Join(root, "resolved", name), &plan)
	inputs, err := LoadInputs(f.inputs)
	if err != nil || !plan.matches(inputs) {
		t.Fatal("bad plan was not repaired", err)
	}
}

func TestCompactDamagedMemberStillCountsAsRepair(t *testing.T) {
	f := compactRelease(t, "1.0.0", map[string]string{"core": "data"})
	root := t.TempDir()
	options := Options{Inputs: f.inputs, Root: root, Source: f.dir, Mode: ModeProduction}
	if _, err := Sync(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	inputs, err := LoadInputs(f.inputs)
	if err != nil {
		t.Fatal(err)
	}
	provider := inputs.Providers[0]
	member := filepath.Join(root, "artifacts", provider.Package.SHA256, "files", provider.ModuleSHA256)
	data, err := os.ReadFile(member)
	if err != nil {
		t.Fatal(err)
	}
	data[0] ^= 0xff
	writeFile(t, member, data)
	options.Full, options.Source = true, "/offline"
	result, err := Sync(context.Background(), options)
	if err != nil || result.RepairedArtifacts != 1 || result.DownloadedBytes != 0 {
		t.Fatalf("actual damage was not repaired from its authenticated archive: %+v %v", result, err)
	}
	if hashFile(member) != provider.ModuleSHA256 {
		t.Fatal("bad member bytes survived repair")
	}
}
