package httpapi

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/providersync"
	"retrom/internal/runtimeclient"
	"retrom/internal/storage"
)

func TestRespondCompressesLargeJSONAndSkipsSmallJSON(t *testing.T) {
	t.Parallel()
	smallReq := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/small", nil)
	smallReq.Header.Set("Accept-Encoding", "br, gzip")
	smallRec := httptest.NewRecorder()
	if err := respond(smallRec, smallReq, map[string]string{"ok": "yes"}); err != nil {
		t.Fatal(err)
	}
	if got := smallRec.Header().Get("Content-Encoding"); got != "" {
		t.Fatalf("small JSON should not be compressed, got Content-Encoding=%q", got)
	}

	largePayload := map[string]string{"blob": strings.Repeat("compressible-json-entry-", 120)}
	largeReq := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/large", nil)
	largeReq.Header.Set("Accept-Encoding", "gzip, br")
	largeRec := httptest.NewRecorder()
	if err := respond(largeRec, largeReq, largePayload); err != nil {
		t.Fatal(err)
	}
	if got := largeRec.Header().Get("Content-Encoding"); got != "br" {
		t.Fatalf("large JSON Content-Encoding=%q want br", got)
	}
	if got := largeRec.Header().Get("Vary"); !strings.Contains(got, "Accept-Encoding") {
		t.Fatalf("large JSON Vary=%q missing Accept-Encoding", got)
	}
}

func TestCatalogAndSummaryCacheETagAndCompression(t *testing.T) {
	t.Parallel()
	largeGuide := json.RawMessage(`{"summary":"` + strings.Repeat("x", 2048) + `","schemes":[{"id":"kb","label":"KB","groups":[]}]}`)
	rt := &runtimeclient.Client{
		Catalog: model.Catalog{
			Platforms: []model.Platform{{ID: "nes", Name: "NES"}},
			Cores:     []model.Core{{ID: "fceumm", Name: "FCEUmm", PlatformIDs: []string{"nes"}}},
			Providers: []json.RawMessage{json.RawMessage(`{"providerId":"emulatorjs","targets":[{"id":"fceumm"}]}`)},
			Bindings: []runtimeclient.Binding{{
				CoreID: "fceumm", ProviderID: "emulatorjs", TargetID: "fceumm",
				PlatformIDs: []string{"nes"}, ContentKinds: []string{"rom"},
				ControlGuide: largeGuide,
			}},
		},
		Bindings: []runtimeclient.Binding{{
			CoreID: "fceumm", ProviderID: "emulatorjs", TargetID: "fceumm",
			PlatformIDs: []string{"nes"}, ContentKinds: []string{"rom"},
			ControlGuide: largeGuide,
		}},
	}
	s := &Server{Runtime: rt}

	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/runtime/catalog", nil)
	req.Header.Set("Accept-Encoding", "br")
	rec := httptest.NewRecorder()
	if err := s.catalog(rec, req, model.Principal{}); err != nil {
		t.Fatal(err)
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("catalog status=%d want 200", rec.Code)
	}
	etag := rec.Header().Get("ETag")
	if !strings.HasPrefix(etag, `"sha256-`) || !strings.HasSuffix(etag, `-br"`) {
		t.Fatalf("unexpected catalog ETag=%q", etag)
	}
	if cc := rec.Header().Get("Cache-Control"); !strings.Contains(cc, "max-age=3600") {
		t.Fatalf("unexpected catalog Cache-Control=%q", cc)
	}
	if ce := rec.Header().Get("Content-Encoding"); ce != "br" {
		t.Fatalf("unexpected catalog Content-Encoding=%q", ce)
	}

	req304 := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/runtime/catalog", nil)
	req304.Header.Set("Accept-Encoding", "br")
	req304.Header.Set("If-None-Match", etag)
	rec304 := httptest.NewRecorder()
	if err := s.catalog(rec304, req304, model.Principal{}); err != nil {
		t.Fatal(err)
	}
	if rec304.Code != http.StatusNotModified || rec304.Body.Len() != 0 {
		t.Fatalf("expected 304 empty body, got status=%d len=%d", rec304.Code, rec304.Body.Len())
	}

	sumReq := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/runtime/catalog/summary", nil)
	sumRec := httptest.NewRecorder()
	if err := s.catalogSummary(sumRec, sumReq, model.Principal{}); err != nil {
		t.Fatal(err)
	}
	if sumRec.Code != http.StatusOK {
		t.Fatalf("summary status=%d want 200", sumRec.Code)
	}
	if strings.Contains(sumRec.Body.String(), "controlGuide") || strings.Contains(sumRec.Body.String(), `"providers"`) {
		t.Fatalf("summary should omit controlGuide and providers: %s", sumRec.Body.String())
	}
}

func TestIsolationAssetCompressionAndETag(t *testing.T) {
	t.Parallel()
	webRoot := t.TempDir()
	isoDir := filepath.Join(webRoot, "public/runtime-isolation")
	if err := os.MkdirAll(isoDir, 0o755); err != nil {
		t.Fatal(err)
	}
	swBody := strings.Repeat("self.addEventListener('fetch', () => {});\n", 80)
	if err := os.WriteFile(filepath.Join(isoDir, "service-worker.js"), []byte(swBody), 0o600); err != nil {
		t.Fatal(err)
	}
	s := &Server{WebRoot: webRoot, Origin: "http://localhost:3000"}
	runID := uuid.NewString()

	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/__retrom/runtime-isolation/"+runID+"/service-worker.js", nil)
	req.SetPathValue("runId", runID)
	req.SetPathValue("asset", "service-worker.js")
	req.Header.Set("Accept-Encoding", "br")
	rec := httptest.NewRecorder()
	if err := s.isolationAsset(rec, req, model.Principal{}); err != nil {
		t.Fatal(err)
	}
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Encoding") != "br" {
		t.Fatalf("isolation asset status=%d encoding=%q", rec.Code, rec.Header().Get("Content-Encoding"))
	}
	if rec.Header().Get("Service-Worker-Allowed") != "/run/"+runID+"/" {
		t.Fatalf("missing Service-Worker-Allowed header")
	}
	etag := rec.Header().Get("ETag")
	req304 := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/__retrom/runtime-isolation/"+runID+"/service-worker.js", nil)
	req304.SetPathValue("runId", runID)
	req304.SetPathValue("asset", "service-worker.js")
	req304.Header.Set("Accept-Encoding", "br")
	req304.Header.Set("If-None-Match", etag)
	rec304 := httptest.NewRecorder()
	if err := s.isolationAsset(rec304, req304, model.Principal{}); err != nil {
		t.Fatal(err)
	}
	if rec304.Code != http.StatusNotModified {
		t.Fatalf("isolation 304 status=%d", rec304.Code)
	}
}

func TestUC2AllowlistAndUploadChunkSize(t *testing.T) {
	t.Parallel()
	if !providersync.CompressibleAsset("assets/x/archive.uc2", 4096) {
		t.Fatal("expected .uc2 to be in pre-compression allowlist")
	}
	if model.UploadChunkBytes != 4*1024*1024 {
		t.Fatalf("UploadChunkBytes=%d want 4 MiB", model.UploadChunkBytes)
	}
}

func TestSaveScreenshotETagFallbackFromImmutableStorageKey(t *testing.T) {
	t.Parallel()
	tagA := saveFileETag(storage.File{Key: "saves/save-1/uuid-a"}, true)
	tagB := saveFileETag(storage.File{Key: "saves/save-1/uuid-b"}, true)
	if tagA == "" || tagB == "" || tagA == tagB {
		t.Fatalf("expected distinct non-empty key ETags, got %q and %q", tagA, tagB)
	}
	if !strings.HasPrefix(tagA, "\"key-") || !strings.HasSuffix(tagA, "\"") {
		t.Fatalf("unexpected screenshot ETag format: %q", tagA)
	}
	if shaTag := saveFileETag(storage.File{Key: "saves/save-1/uuid-a", SHA256: "abc"}, true); shaTag != "\"sha256-abc\"" {
		t.Fatalf("expected sha256 ETag when present, got %q", shaTag)
	}
	if payloadTag := saveFileETag(storage.File{Key: "saves/save-1/uuid-a"}, false); payloadTag != "" {
		t.Fatalf("expected empty ETag for non-image without sha256, got %q", payloadTag)
	}
}

func TestRespondStatusCompressesLargeJSONHeadersBeforeWrite(t *testing.T) {
	t.Parallel()
	largePayload := map[string]string{"blob": strings.Repeat("created-accepted-payload-", 120)}
	rawExpected, err := json.Marshal(largePayload)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		status := http.StatusCreated
		if r.URL.Path == "/accepted" {
			status = http.StatusAccepted
		}
		if err := respondStatus(w, r, status, largePayload); err != nil {
			t.Errorf("respondStatus failed: %v", err)
		}
	}))
	defer srv.Close()

	client := &http.Client{Transport: &http.Transport{DisableCompression: true}}
	for _, tc := range []struct {
		path     string
		wantCode int
		encoding string
	}{
		{"/created", http.StatusCreated, "br"},
		{"/accepted", http.StatusAccepted, "gzip"},
	} {
		req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, srv.URL+tc.path, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Accept-Encoding", tc.encoding)
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body, readErr := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if readErr != nil {
			t.Fatal(readErr)
		}
		if resp.StatusCode != tc.wantCode || resp.Header.Get("Content-Encoding") != tc.encoding {
			t.Fatalf("%s status=%d encoding=%q want %d/%q", tc.path, resp.StatusCode, resp.Header.Get("Content-Encoding"), tc.wantCode, tc.encoding)
		}
		decoded := decodeCompressedTestBody(t, body, tc.encoding, len(rawExpected))
		var gotPayload map[string]string
		if err := json.Unmarshal(decoded, &gotPayload); err != nil || gotPayload["blob"] != largePayload["blob"] {
			t.Fatalf("%s decoded JSON invalid or mismatch: err=%v", tc.path, err)
		}
	}
}
