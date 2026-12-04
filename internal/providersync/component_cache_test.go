package providersync

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func TestCompactCachedExternalArchiveCorruptionRebuildsWithoutRequests(t *testing.T) {
	f := componentRelease(t, "1.0.0", map[string]string{"core": "data"}, true)
	root := t.TempDir()
	options := Options{Inputs: f.inputs, Root: root, Source: f.dir, Mode: ModeProduction}
	if _, err := Sync(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	inputs, err := LoadInputs(f.inputs)
	if err != nil {
		t.Fatal(err)
	}
	paths := []string{
		filepath.Join(root, "resolved", inputs.Digest+".json"),
		filepath.Join(root, "artifacts", "resolved", inputs.Digest+".json"),
	}
	corruptExternalArchivePlans(t, paths)
	active, err := os.ReadFile(filepath.Join(root, "active.json"))
	if err != nil {
		t.Fatal(err)
	}
	var requests atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		http.NotFound(w, r)
	}))
	defer server.Close()
	options.Source = server.URL
	result, err := Sync(context.Background(), options)
	assertOfflineCompactReuse(t, result, err, requests.Load())
	after, err := os.ReadFile(filepath.Join(root, "active.json"))
	if err != nil || !bytes.Equal(active, after) {
		t.Fatal("plan repair changed active", err)
	}
	before := map[string]os.FileInfo{}
	for _, path := range paths {
		var plan resolvedComponents
		readFixtureJSON(t, path, &plan)
		if !plan.matches(inputs) {
			t.Fatal("external archive corruption survived repair")
		}
		info, statErr := os.Stat(path)
		if statErr != nil {
			t.Fatal(statErr)
		}
		before[path] = info
	}
	result, err = Sync(context.Background(), options)
	assertOfflineCompactReuse(t, result, err, requests.Load())
	assertPlanFilesUnchanged(t, before)
}

func assertOfflineCompactReuse(t *testing.T, result Result, err error, requests int64) {
	t.Helper()
	if err != nil || !result.Reused || result.DownloadedBytes != 0 || requests != 0 {
		t.Fatalf("expected local plan rebuild/reuse without transport: %+v err=%v requests=%d", result, err, requests)
	}
}

func corruptExternalArchivePlans(t *testing.T, paths []string) {
	t.Helper()
	for _, path := range paths {
		var plan resolvedComponents
		readFixtureJSON(t, path, &plan)
		changed := false
		for index, artifact := range plan.Inputs.Artifacts {
			source, err := artifact.source()
			if err != nil {
				t.Fatal(err)
			}
			if source.Kind != "github-release" || artifact.Format != "zip" {
				continue
			}
			artifact.SHA256 = strings.Repeat("f", 64)
			source.Asset = "wrong-archive.zip"
			artifact.Source, err = json.Marshal(source)
			if err != nil {
				t.Fatal(err)
			}
			plan.Inputs.Artifacts[index] = artifact
			changed = true
		}
		if !changed {
			t.Fatal("fixture has no external archive")
		}
		// Final-member integrity alone cannot bind archive provenance. The plan
		// checksum must reject this otherwise valid accidental modification.
		if err := plan.Inputs.validateDistribution(); err != nil {
			t.Fatal(err)
		}
		writeFixtureJSON(t, path, plan)
	}
}

func assertPlanFilesUnchanged(t *testing.T, before map[string]os.FileInfo) {
	t.Helper()
	for path, previous := range before {
		current, err := os.Stat(path)
		if err != nil || !os.SameFile(previous, current) || !previous.ModTime().Equal(current.ModTime()) {
			t.Fatal("warm sync rewrote its resolved plan", err)
		}
	}
}
