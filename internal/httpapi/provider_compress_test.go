package httpapi

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/andybalholm/brotli"
	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/providersync"
	"retrom/internal/runtimeclient"
	"retrom/internal/service/runs"
	"retrom/internal/storage"
)

func TestNegotiateProviderEncoding(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name    string
		headers []string
		want    string
	}{
		{"missing", nil, ""},
		{"empty", []string{""}, ""},
		{"identity", []string{"identity"}, ""},
		{"wildcard-only", []string{"*"}, ""},
		{"browser-default", []string{"gzip, deflate, br, zstd"}, "br"},
		{"gzip-only", []string{"gzip, deflate"}, "gzip"},
		{"uppercase-br", []string{"BR"}, "br"},
		{"uppercase-gzip", []string{"GZIP"}, "gzip"},
		{"br-q0-gzip-q1", []string{"br;q=0, gzip;q=1"}, "gzip"},
		{"br-q000-gzip", []string{"br;q=0.000, gzip"}, "gzip"},
		{"both-q0", []string{"br;q=0, gzip;q=0"}, ""},
		{"gzip-higher-q", []string{"br;q=0.5, gzip;q=0.8"}, "gzip"},
		{"br-higher-q", []string{"br;q=0.9, gzip;q=0.5"}, "br"},
		{"equal-q-prefers-br", []string{"gzip;q=0.8, br;q=0.8"}, "br"},
		{"invalid-q-ignored", []string{"br;q=invalid, gzip"}, "gzip"},
		{"over-one-q-ignored", []string{"br;q=1.5, gzip;q=0.5"}, "gzip"},
		{"multi-header-br", []string{"gzip", "br"}, "br"},
		{"multi-header-forbid-br", []string{"br", "br;q=0", "gzip"}, "gzip"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := negotiateProviderEncoding(tc.headers); got != tc.want {
				t.Fatalf("negotiateProviderEncoding(%q) = %q, want %q", tc.headers, got, tc.want)
			}
		})
	}
}

type providerCompressFixture struct {
	server       *Server
	providerRoot string
	bundle       string
	revision     string
	wasmBytes    []byte
	wasmSHA      string
	soBytes      []byte
	soSHA        string
	datBytes     []byte
	datSHA       string
	mjsBytes     []byte
	mjsSHA       string
	dataBytes    []byte
	dataSHA      string
	archiveBytes []byte
	archiveSHA   string
	randomBytes  []byte
	randomSHA    string
	devWasmBytes []byte
	devWasmSHA   string
}

func newProviderCompressFixture(t *testing.T) providerCompressFixture {
	t.Helper()
	providerRoot := t.TempDir()
	bundle := strings.Repeat("a", 64)
	revision := strings.Repeat("b", 64)
	installedRoot := filepath.Join(providerRoot, "installed", "retrom-runtime", bundle)
	devFilesRoot := filepath.Join(providerRoot, "dev", "files")

	wasmBytes := append([]byte{0x00, 'a', 's', 'm', 0x01, 0x00, 0x00, 0x00}, bytes.Repeat([]byte("mame-common-wasm-section-data-"), 2048)...)
	soBytes := append([]byte{0x00, 'a', 's', 'm', 0x01, 0x00, 0x00, 0x00}, bytes.Repeat([]byte("scummvm-plugin-side-module----"), 1024)...)
	datBytes := append([]byte("<?xml version=\"1.0\"?>\n<datafile>"), bytes.Repeat([]byte("<game name=\"demo\"/>"), 512)...)
	mjsBytes := bytes.Repeat([]byte("export const providerModule = 'retrom-runtime';\n"), 180)
	dataBytes := bytes.Repeat([]byte("emscripten-memfs-data-bundle-payload"), 256)
	archiveBytes := bytes.Repeat([]byte("7z\xbc\xaf'\x1ccompressed-archive-placeholder"), 256)
	randomBytes := incompressibleBytes(8192)
	devWasmBytes := append([]byte{0x00, 'a', 's', 'm', 0x01, 0x00, 0x00, 0x00}, bytes.Repeat([]byte("dev-candidate-mame-wasm-bytes-"), 1024)...)

	assets := map[string][]byte{
		"assets/mame/mame-common.wasm":      wasmBytes,
		"assets/scummvm/plugins/libdemo.so": soBytes,
		"assets/arcade.dat":                 datBytes,
		"client.mjs":                        mjsBytes,
		"assets/core.data":                  dataBytes,
		"assets/core.7z":                    archiveBytes,
		"assets/random.data":                randomBytes,
	}
	allowed := make(map[string]bool, len(assets))
	digests := make(map[string]string, len(assets))
	for rel, content := range assets {
		full := filepath.Join(installedRoot, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, content, 0o644); err != nil {
			t.Fatal(err)
		}
		allowed[rel] = true
		digests[rel] = sha256Hex(content)
	}
	devWasmSHA := sha256Hex(devWasmBytes)
	if err := os.MkdirAll(devFilesRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(devFilesRoot, devWasmSHA), devWasmBytes, 0o644); err != nil {
		t.Fatal(err)
	}

	server := &Server{
		Runtime: &runtimeclient.Client{
			ProviderRoot: providerRoot,
			Providers: map[string]runtimeclient.Provider{
				"retrom-runtime": {
					ProviderID:   "retrom-runtime",
					BundleSHA256: bundle,
					ModuleSHA256: revision,
					Root:         installedRoot,
				},
			},
			Assets:       map[string]map[string]bool{"retrom-runtime": allowed},
			AssetDigests: map[string]map[string]string{"retrom-runtime": digests},
			Overrides: map[string]map[string]runtimeclient.DevelopmentAsset{
				"retrom-runtime": {
					"assets/mame/mame-common.wasm": {Root: devFilesRoot, Name: devWasmSHA},
				},
			},
		},
	}
	return providerCompressFixture{
		server:       server,
		providerRoot: providerRoot,
		bundle:       bundle,
		revision:     revision,
		wasmBytes:    wasmBytes,
		wasmSHA:      digests["assets/mame/mame-common.wasm"],
		soBytes:      soBytes,
		soSHA:        digests["assets/scummvm/plugins/libdemo.so"],
		datBytes:     datBytes,
		datSHA:       digests["assets/arcade.dat"],
		mjsBytes:     mjsBytes,
		mjsSHA:       digests["client.mjs"],
		dataBytes:    dataBytes,
		dataSHA:      digests["assets/core.data"],
		archiveBytes: archiveBytes,
		archiveSHA:   digests["assets/core.7z"],
		randomBytes:  randomBytes,
		randomSHA:    digests["assets/random.data"],
		devWasmBytes: devWasmBytes,
		devWasmSHA:   devWasmSHA,
	}
}

func (f providerCompressFixture) request(t *testing.T, method, asset string, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequestWithContext(t.Context(), method, "/runtime/providers/retrom-runtime/"+f.bundle+"/"+asset, http.NoBody)
	r.SetPathValue("providerId", "retrom-runtime")
	r.SetPathValue("bundle", f.bundle)
	r.SetPathValue("asset", asset)
	for key, value := range headers {
		r.Header.Set(key, value)
	}
	w := httptest.NewRecorder()
	if err := f.server.providerAsset(w, r, model.Principal{}); err != nil {
		t.Fatalf("%s %s failed: %v", method, asset, err)
	}
	return w
}

func TestProviderAssetCompressionNegotiationAndProtocol(t *testing.T) {
	t.Parallel()
	f := newProviderCompressFixture(t)
	t.Run("brotli-preferred", func(t *testing.T) { assertProviderBrotli(t, f) })
	t.Run("gzip-fallback", func(t *testing.T) { assertProviderGzip(t, f) })
	t.Run("identity-and-q0", func(t *testing.T) { assertProviderIdentity(t, f) })
	t.Run("range-never-compressed", func(t *testing.T) { assertProviderRangeUncompressed(t, f) })
	t.Run("head-and-conditional-etag", func(t *testing.T) { assertProviderConditionalAndHead(t, f) })
	t.Run("wire-content-length-http11", func(t *testing.T) { assertProviderWireContentLength(t, f) })
	t.Run("immutable-mjs-and-media-types", func(t *testing.T) { assertProviderMediaTypes(t, f) })
	t.Run("skipped-and-incompressible", func(t *testing.T) { assertProviderSkippedAssets(t, f) })
	t.Run("development-override-compressed", func(t *testing.T) { assertProviderDevOverrideCompressed(t, f) })
}

func assertProviderBrotli(t *testing.T, f providerCompressFixture) {
	t.Helper()
	w := f.request(t, http.MethodGet, "assets/mame/mame-common.wasm", map[string]string{"Accept-Encoding": "gzip, deflate, br"})
	if w.Code != http.StatusOK || w.Header().Get("Content-Encoding") != "br" || w.Header().Get("Vary") != "Accept-Encoding" {
		t.Fatalf("headers: status=%d encoding=%q vary=%q", w.Code, w.Header().Get("Content-Encoding"), w.Header().Get("Vary"))
	}
	if w.Header().Get("ETag") != "\"sha256-"+f.wasmSHA+"-br\"" || w.Header().Get("Content-Type") != "application/wasm" {
		t.Fatalf("metadata: etag=%q type=%q", w.Header().Get("ETag"), w.Header().Get("Content-Type"))
	}
	if w.Header().Get("Cache-Control") != "private, max-age=31536000, immutable, no-transform" ||
		w.Header().Get("Cross-Origin-Embedder-Policy") != "require-corp" ||
		w.Header().Get("Cross-Origin-Resource-Policy") != "same-origin" {
		t.Fatalf("isolation/cache headers changed: %v", w.Header())
	}
	if w.Body.Len() >= len(f.wasmBytes)/10 {
		t.Fatalf("expected strong compression ratio, wire=%d raw=%d", w.Body.Len(), len(f.wasmBytes))
	}
	decoded, err := io.ReadAll(brotli.NewReader(bytes.NewReader(w.Body.Bytes())))
	if err != nil || !bytes.Equal(decoded, f.wasmBytes) {
		t.Fatalf("brotli payload mismatch: len=%d want=%d err=%v", len(decoded), len(f.wasmBytes), err)
	}
}

func assertProviderGzip(t *testing.T, f providerCompressFixture) {
	t.Helper()
	w := f.request(t, http.MethodGet, "assets/mame/mame-common.wasm", map[string]string{"Accept-Encoding": "gzip"})
	if w.Code != http.StatusOK || w.Header().Get("Content-Encoding") != "gzip" || w.Header().Get("Vary") != "Accept-Encoding" {
		t.Fatalf("gzip headers: status=%d encoding=%q vary=%q", w.Code, w.Header().Get("Content-Encoding"), w.Header().Get("Vary"))
	}
	if w.Header().Get("ETag") != "\"sha256-"+f.wasmSHA+"-gzip\"" {
		t.Fatalf("gzip etag=%q", w.Header().Get("ETag"))
	}
	reader, err := gzip.NewReader(bytes.NewReader(w.Body.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = reader.Close() }()
	decoded, err := io.ReadAll(reader)
	if err != nil || !bytes.Equal(decoded, f.wasmBytes) {
		t.Fatalf("gzip payload mismatch: len=%d want=%d err=%v", len(decoded), len(f.wasmBytes), err)
	}
}

func assertProviderIdentity(t *testing.T, f providerCompressFixture) {
	t.Helper()
	for _, header := range []string{"", "identity", "br;q=0", "br;q=0, gzip;q=0"} {
		headers := map[string]string{}
		if header != "" {
			headers["Accept-Encoding"] = header
		}
		w := f.request(t, http.MethodGet, "assets/mame/mame-common.wasm", headers)
		if w.Code != http.StatusOK || w.Header().Get("Content-Encoding") != "" || w.Header().Get("Vary") != "Accept-Encoding" {
			t.Fatalf("%q: status=%d encoding=%q vary=%q", header, w.Code, w.Header().Get("Content-Encoding"), w.Header().Get("Vary"))
		}
		if w.Header().Get("ETag") != "\"sha256-"+f.wasmSHA+"\"" || !bytes.Equal(w.Body.Bytes(), f.wasmBytes) {
			t.Fatalf("%q: raw response mismatch etag=%q len=%d", header, w.Header().Get("ETag"), w.Body.Len())
		}
	}
}

func assertProviderRangeUncompressed(t *testing.T, f providerCompressFixture) {
	t.Helper()
	rawETag := "\"sha256-" + f.wasmSHA + "\""
	for _, method := range []string{http.MethodGet, http.MethodHead} {
		w := f.request(t, method, "assets/mame/mame-common.wasm", map[string]string{
			"Accept-Encoding": "br, gzip",
			"Range":           "bytes=0-1023",
			"If-Match":        rawETag,
		})
		if w.Code != http.StatusPartialContent || w.Header().Get("Content-Encoding") != "" {
			t.Fatalf("%s range: status=%d encoding=%q", method, w.Code, w.Header().Get("Content-Encoding"))
		}
		if w.Header().Get("Content-Length") != "1024" ||
			w.Header().Get("Content-Range") != "bytes 0-1023/"+strconv.Itoa(len(f.wasmBytes)) ||
			w.Header().Get("ETag") != rawETag {
			t.Fatalf("%s range headers: %v", method, w.Header())
		}
		if method == http.MethodGet && !bytes.Equal(w.Body.Bytes(), f.wasmBytes[:1024]) {
			t.Fatal("range body bytes altered")
		}
		if method == http.MethodHead && w.Body.Len() != 0 {
			t.Fatal("HEAD range returned non-empty body")
		}
	}
	precond := f.request(t, http.MethodGet, "assets/mame/mame-common.wasm", map[string]string{
		"Accept-Encoding": "br, gzip",
		"Range":           "bytes=0-1023",
		"If-Match":        "\"sha256-" + strings.Repeat("f", 64) + "\"",
	})
	if precond.Code != http.StatusPreconditionFailed {
		t.Fatalf("mismatched If-Match returned %d, want 412", precond.Code)
	}
}

func assertProviderConditionalAndHead(t *testing.T, f providerCompressFixture) {
	t.Helper()
	head := f.request(t, http.MethodHead, "assets/mame/mame-common.wasm", map[string]string{"Accept-Encoding": "br"})
	if head.Code != http.StatusOK || head.Header().Get("Content-Encoding") != "br" ||
		head.Header().Get("Content-Length") == "" || head.Body.Len() != 0 {
		t.Fatalf("HEAD br: status=%d encoding=%q length=%q body=%d",
			head.Code, head.Header().Get("Content-Encoding"), head.Header().Get("Content-Length"), head.Body.Len())
	}
	brETag := "\"sha256-" + f.wasmSHA + "-br\""
	notMod := f.request(t, http.MethodGet, "assets/mame/mame-common.wasm", map[string]string{
		"Accept-Encoding": "br",
		"If-None-Match":   brETag,
	})
	if notMod.Code != http.StatusNotModified || notMod.Header().Get("ETag") != brETag || notMod.Header().Get("Vary") != "Accept-Encoding" ||
		notMod.Header().Get("Content-Length") != "" ||
		notMod.Header().Get("Cross-Origin-Embedder-Policy") != "require-corp" || notMod.Body.Len() != 0 {
		t.Fatalf("304 br: status=%d headers=%v body=%d", notMod.Code, notMod.Header(), notMod.Body.Len())
	}
	assertProviderPrecondMismatch(t, f, brETag)
}

func assertProviderPrecondMismatch(t *testing.T, f providerCompressFixture, brETag string) {
	t.Helper()
	precond := f.request(t, http.MethodGet, "assets/mame/mame-common.wasm", map[string]string{
		"Accept-Encoding": "br",
		"If-Match":        "\"sha256-" + strings.Repeat("f", 64) + "\"",
	})
	if precond.Code != http.StatusPreconditionFailed || precond.Header().Get("Content-Length") != "" || precond.Body.Len() != 0 {
		t.Fatalf("412 br: status=%d headers=%v body=%d", precond.Code, precond.Header(), precond.Body.Len())
	}
	rawETag := "\"sha256-" + f.wasmSHA + "\""
	rawMatch := f.request(t, http.MethodGet, "assets/mame/mame-common.wasm", map[string]string{
		"Accept-Encoding": "br, gzip",
		"If-Match":        rawETag,
	})
	if rawMatch.Code != http.StatusOK || rawMatch.Header().Get("Content-Encoding") != "" ||
		rawMatch.Header().Get("ETag") != rawETag || rawMatch.Header().Get("Vary") != "Accept-Encoding" ||
		!bytes.Equal(rawMatch.Body.Bytes(), f.wasmBytes) {
		t.Fatalf("raw If-Match fallback: status=%d headers=%v len=%d", rawMatch.Code, rawMatch.Header(), rawMatch.Body.Len())
	}
	otherEnc := f.request(t, http.MethodGet, "assets/mame/mame-common.wasm", map[string]string{
		"Accept-Encoding": "gzip",
		"If-None-Match":   brETag,
	})
	if otherEnc.Code != http.StatusOK || otherEnc.Header().Get("Content-Encoding") != "gzip" ||
		otherEnc.Header().Get("ETag") != "\"sha256-"+f.wasmSHA+"-gzip\"" {
		t.Fatalf("cross-encoding If-None-Match: status=%d headers=%v", otherEnc.Code, otherEnc.Header())
	}
}

func assertProviderWireContentLength(t *testing.T, f providerCompressFixture) {
	t.Helper()
	// Build a payload whose Brotli representation exceeds net/http's 2 KiB write buffer
	// so missing Content-Length would visibly trigger Transfer-Encoding: chunked.
	largeWasm := append(incompressibleBytes(4096), bytes.Repeat([]byte("mame-wire-content-length-padding"), 1024)...)
	largeSHA := sha256Hex(largeWasm)
	largeRel := "assets/mame/mame-large.wasm"
	largeFull := filepath.Join(f.server.Runtime.Providers["retrom-runtime"].Root, filepath.FromSlash(largeRel))
	if err := os.WriteFile(largeFull, largeWasm, 0o644); err != nil {
		t.Fatal(err)
	}
	f.server.Runtime.Assets["retrom-runtime"][largeRel] = true
	f.server.Runtime.AssetDigests["retrom-runtime"][largeRel] = largeSHA

	mux := http.NewServeMux()
	mux.HandleFunc("GET /runtime/providers/{providerId}/{bundle}/{asset...}", func(w http.ResponseWriter, r *http.Request) {
		if err := f.server.providerAsset(w, r, model.Principal{}); err != nil {
			t.Error(err)
		}
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	client := &http.Client{Transport: &http.Transport{DisableCompression: true}}
	url := srv.URL + "/runtime/providers/retrom-runtime/" + f.bundle + "/" + largeRel
	brPath := filepath.Join(f.providerRoot, providersync.CompressedDirName, providersync.EncodingBrotli, largeSHA)

	assertWireCompressedOK(t, client, url, brPath)
	assertWireCompressedConditionals(t, client, url, largeSHA)
}

type wireResponse struct {
	status           int
	header           http.Header
	transferEncoding []string
	body             []byte
}

func assertWireCompressedOK(t *testing.T, client *http.Client, url, brPath string) {
	t.Helper()
	getResp := doWireRequest(t, client, http.MethodGet, url, map[string]string{"Accept-Encoding": "br"})
	info, err := os.Stat(brPath)
	if err != nil {
		t.Fatal(err)
	}
	if info.Size() <= 2048 {
		t.Fatalf("expected compressed size > 2048 bytes to test non-chunked framing, got %d", info.Size())
	}
	wantLen := strconv.FormatInt(info.Size(), 10)
	if getResp.status != http.StatusOK || getResp.header.Get("Content-Encoding") != "br" ||
		getResp.header.Get("Content-Length") != wantLen || len(getResp.transferEncoding) != 0 || int64(len(getResp.body)) != info.Size() {
		t.Fatalf("GET wire: status=%d cl=%q te=%v body=%d want=%d",
			getResp.status, getResp.header.Get("Content-Length"), getResp.transferEncoding, len(getResp.body), info.Size())
	}
	headResp := doWireRequest(t, client, http.MethodHead, url, map[string]string{"Accept-Encoding": "br"})
	if headResp.status != http.StatusOK || headResp.header.Get("Content-Encoding") != "br" ||
		headResp.header.Get("Content-Length") != wantLen || len(headResp.body) != 0 {
		t.Fatalf("HEAD wire: status=%d cl=%q encoding=%q body=%d",
			headResp.status, headResp.header.Get("Content-Length"), headResp.header.Get("Content-Encoding"), len(headResp.body))
	}
}

func assertWireCompressedConditionals(t *testing.T, client *http.Client, url, sha string) {
	t.Helper()
	notModResp := doWireRequest(t, client, http.MethodGet, url, map[string]string{
		"Accept-Encoding": "br",
		"If-None-Match":   "\"sha256-" + sha + "-br\"",
	})
	if notModResp.status != http.StatusNotModified || notModResp.header.Get("Content-Length") != "" || len(notModResp.body) != 0 {
		t.Fatalf("304 wire: status=%d cl=%q body=%d", notModResp.status, notModResp.header.Get("Content-Length"), len(notModResp.body))
	}
	precondResp := doWireRequest(t, client, http.MethodGet, url, map[string]string{
		"Accept-Encoding": "br",
		"If-Match":        "\"sha256-" + strings.Repeat("f", 64) + "\"",
	})
	if precondResp.status != http.StatusPreconditionFailed || precondResp.header.Get("Content-Length") != "0" ||
		precondResp.header.Get("Content-Encoding") != "" || len(precondResp.body) != 0 {
		t.Fatalf("412 wire: status=%d cl=%q enc=%q body=%d",
			precondResp.status, precondResp.header.Get("Content-Length"),
			precondResp.header.Get("Content-Encoding"), len(precondResp.body))
	}
}

func doWireRequest(t *testing.T, client *http.Client, method, url string, headers map[string]string) wireResponse {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), method, url, http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer closeFile(resp.Body)
	body, readErr := io.ReadAll(resp.Body)
	if readErr != nil {
		t.Fatal(readErr)
	}
	return wireResponse{
		status:           resp.StatusCode,
		header:           resp.Header.Clone(),
		transferEncoding: resp.TransferEncoding,
		body:             body,
	}
}

func assertProviderMediaTypes(t *testing.T, f providerCompressFixture) {
	t.Helper()
	mjs := f.request(t, http.MethodGet, "client.mjs", map[string]string{"Accept-Encoding": "br"})
	if mjs.Code != http.StatusOK || mjs.Header().Get("Content-Encoding") != "br" ||
		mjs.Header().Get("Content-Type") != "text/javascript; charset=utf-8" ||
		mjs.Header().Get("Cache-Control") != "private, max-age=31536000, immutable, no-transform" {
		t.Fatalf("client.mjs headers: status=%d %v", mjs.Code, mjs.Header())
	}
	decodedMJS, err := io.ReadAll(brotli.NewReader(bytes.NewReader(mjs.Body.Bytes())))
	if err != nil || !bytes.Equal(decodedMJS, f.mjsBytes) {
		t.Fatalf("client.mjs decoded mismatch: err=%v", err)
	}

	for _, asset := range []string{"assets/scummvm/plugins/libdemo.so", "assets/arcade.dat", "assets/core.data"} {
		raw := f.request(t, http.MethodGet, asset, nil)
		gz := f.request(t, http.MethodGet, asset, map[string]string{"Accept-Encoding": "gzip"})
		if gz.Code != http.StatusOK || gz.Header().Get("Content-Encoding") != "gzip" ||
			gz.Header().Get("Content-Type") != raw.Header().Get("Content-Type") ||
			strings.Contains(gz.Header().Get("Content-Type"), "gzip") {
			t.Fatalf("%s headers: status=%d compressed=%q raw=%q", asset, gz.Code, gz.Header().Get("Content-Type"), raw.Header().Get("Content-Type"))
		}
	}
}

func assertProviderSkippedAssets(t *testing.T, f providerCompressFixture) {
	t.Helper()
	archiveResp := f.request(t, http.MethodGet, "assets/core.7z", map[string]string{"Accept-Encoding": "br, gzip"})
	if archiveResp.Code != http.StatusOK || archiveResp.Header().Get("Content-Encoding") != "" ||
		archiveResp.Header().Get("Vary") != "" || !bytes.Equal(archiveResp.Body.Bytes(), f.archiveBytes) {
		t.Fatalf(".7z should not be compressed: status=%d headers=%v", archiveResp.Code, archiveResp.Header())
	}

	randomResp := f.request(t, http.MethodGet, "assets/random.data", map[string]string{"Accept-Encoding": "br"})
	if randomResp.Code != http.StatusOK || randomResp.Header().Get("Content-Encoding") != "" ||
		randomResp.Header().Get("Vary") != "Accept-Encoding" || !bytes.Equal(randomResp.Body.Bytes(), f.randomBytes) {
		t.Fatalf("incompressible .data should serve identity: status=%d headers=%v", randomResp.Code, randomResp.Header())
	}
	skipPath := filepath.Join(f.providerRoot, providersync.CompressedDirName, providersync.EncodingBrotli, f.randomSHA+".skip")
	if _, statErr := os.Stat(skipPath); statErr != nil {
		t.Fatalf("expected skip marker at %s: %v", skipPath, statErr)
	}
}

func assertProviderDevOverrideCompressed(t *testing.T, f providerCompressFixture) {
	t.Helper()
	asset := "dev/" + f.revision + "/assets/mame/mame-common.wasm"
	w := f.request(t, http.MethodGet, asset, map[string]string{"Accept-Encoding": "br, gzip"})
	if w.Code != http.StatusOK || w.Header().Get("Content-Encoding") != "br" ||
		w.Header().Get("ETag") != "\"sha256-"+f.devWasmSHA+"-br\"" ||
		w.Header().Get("Cache-Control") != "private, no-store, no-transform" {
		t.Fatalf("dev override headers: status=%d %v", w.Code, w.Header())
	}
	decoded, err := io.ReadAll(brotli.NewReader(bytes.NewReader(w.Body.Bytes())))
	if err != nil || !bytes.Equal(decoded, f.devWasmBytes) {
		t.Fatalf("dev override decoded mismatch: len=%d want=%d err=%v", len(decoded), len(f.devWasmBytes), err)
	}
}

func TestGameContentRoutesStayIdentityEncoded(t *testing.T) {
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
	payload := bytes.Repeat([]byte("rom-content-must-stay-identity-"), 512)
	file, err := store.Write(t.Context(), "games", uuid.NewString(), bytes.NewReader(payload), int64(len(payload)))
	if err != nil {
		t.Fatal(err)
	}
	blob := runs.Blob{
		Key:       file.Key,
		Offset:    0,
		SizeBytes: int64(len(payload)),
		SHA256:    sha256Hex(payload),
		MediaType: "application/octet-stream",
	}
	s := &Server{Storage: store}

	t.Run("run-blob", func(t *testing.T) {
		r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/runs/id/resources/res/game.zip", http.NoBody)
		r.Header.Set("Accept-Encoding", "br, gzip")
		w := httptest.NewRecorder()
		if serveErr := s.serveRunBlob(w, r, blob); serveErr != nil {
			t.Fatal(serveErr)
		}
		if w.Code != http.StatusOK || w.Header().Get("Content-Encoding") != "" || !bytes.Equal(w.Body.Bytes(), payload) {
			t.Fatalf("run blob was compressed: status=%d encoding=%q len=%d", w.Code, w.Header().Get("Content-Encoding"), w.Body.Len())
		}
	})

	t.Run("managed-file", func(t *testing.T) {
		r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/saves/id/payload", http.NoBody)
		r.Header.Set("Accept-Encoding", "br, gzip")
		w := httptest.NewRecorder()
		if serveErr := s.serveManaged(w, r, file.Key); serveErr != nil {
			t.Fatal(serveErr)
		}
		if w.Code != http.StatusOK || w.Header().Get("Content-Encoding") != "" || !bytes.Equal(w.Body.Bytes(), payload) {
			t.Fatalf("managed file was compressed: status=%d encoding=%q len=%d", w.Code, w.Header().Get("Content-Encoding"), w.Body.Len())
		}
	})
}

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func incompressibleBytes(length int) []byte {
	out := make([]byte, 0, length)
	var counter uint64
	var seed [8]byte
	for len(out) < length {
		binary.LittleEndian.PutUint64(seed[:], counter)
		sum := sha256.Sum256(seed[:])
		out = append(out, sum[:]...)
		counter++
	}
	return out[:length]
}
