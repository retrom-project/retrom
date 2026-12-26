package httpapi

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"errors"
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
	"retrom/internal/service/runs"
	"retrom/internal/storage"
)

func TestTranslationsContractValidatesAllAdminEndpoints(t *testing.T) {
	t.Parallel()
	validate, err := contractValidator()
	if err != nil {
		t.Fatal(err)
	}
	const gameID = "6dd5d52a-2702-4fa9-a56d-0573f16a68ea"
	const translationID = "82df08fc-a299-4831-90a3-e998553f1d18"
	const base = "/api/v1/admin/games/" + gameID + "/translations"
	for _, item := range []struct {
		method, path, body, contentType string
		valid                           bool
	}{
		{http.MethodGet, base, "", "", true},
		{http.MethodGet, base + "?coreId=softpal", "", "", true},
		{http.MethodPost, base, "--boundary--\r\n", "multipart/form-data; boundary=boundary", true},
		{http.MethodPost, base + "/active", `{"translationId":"` + translationID + `"}`, "application/json", true},
		{http.MethodPost, base + "/active", `{"translationId":null}`, "application/json", true},
		{http.MethodPost, base + "/active", `{"translationId":"bad-uuid"}`, "application/json", false},
		{http.MethodGet, base + "/" + translationID + "/download", "", "", true},
		{http.MethodGet, base + "/not-a-uuid/download", "", "", false},
		{http.MethodDelete, base + "/" + translationID, "", "", true},
		{http.MethodDelete, base + "/not-a-uuid", "", "", false},
	} {
		r := httptest.NewRequestWithContext(t.Context(), item.method, item.path, strings.NewReader(item.body))
		if item.contentType != "" {
			r.Header.Set("Content-Type", item.contentType)
		}
		err = validate(r)
		if item.valid && err != nil || !item.valid && !errors.Is(err, model.ErrInvalid) {
			t.Errorf("%s %s valid=%t err=%v", item.method, item.path, item.valid, err)
		}
	}
}

func TestSafeDownloadStemSanitizesSpecialCharacters(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		input, fallback, want string
	}{
		{"命运石之门 / 中文版", "softpal", "命运石之门 _ 中文版"},
		{"  ..bad:name*?.  ", "tyranoscript", "bad_name"},
		{"   ///   ", "softpal", "softpal"},
		{"...", "softpal", "softpal"},
	} {
		if got := safeDownloadStem(tc.input, tc.fallback); got != tc.want {
			t.Errorf("safeDownloadStem(%q, %q) = %q, want %q", tc.input, tc.fallback, got, tc.want)
		}
	}
}

func TestServeRunBlobTranslationCompressionAndFallbacks(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })

	// Include >4 KiB incompressible prefix + repetitive tail so Brotli wire size exceeds 2 KiB
	// and proves HTTP/1.1 serves exact Content-Length instead of chunked encoding.
	rthkPayload := append([]byte("RTXTTHK1"), incompressibleBytes(3072)...)
	rthkPayload = append(rthkPayload, bytes.Repeat([]byte("translated-dialog-entry-你好世界"), 512)...)
	sourceSHA := sha256Hex([]byte(`{"format":"retrom-vn-translation-v1","engine":"softpal"}`))
	precompiled := filepath.Join(t.TempDir(), "hook.rthk")
	if err = os.WriteFile(precompiled, rthkPayload, 0o600); err != nil {
		t.Fatal(err)
	}
	rthkFile, err := store.StoreTranslationTextHook(t.Context(), sourceSHA, precompiled)
	if err != nil {
		t.Fatal(err)
	}

	transBlob := runs.Blob{
		Key:                rthkFile.Key,
		Offset:             0,
		SizeBytes:          rthkFile.Size,
		SHA256:             rthkFile.SHA256,
		MediaType:          "application/octet-stream",
		Compressible:       true,
		CacheSourceSHA256:  sourceSHA,
		CacheVariantPrefix: model.TranslationTextHookVariant,
	}
	gamePayload := bytes.Repeat([]byte("ordinary-rom-stays-identity-"), 256)
	gameFile, err := store.Write(t.Context(), "games", uuid.NewString(), bytes.NewReader(gamePayload), int64(len(gamePayload)))
	if err != nil {
		t.Fatal(err)
	}
	gameBlob := runs.Blob{
		Key:       gameFile.Key,
		Offset:    0,
		SizeBytes: gameFile.Size,
		SHA256:    gameFile.SHA256,
		MediaType: "application/octet-stream",
	}

	api := &Server{Storage: store}
	mux := http.NewServeMux()
	mux.HandleFunc("/translation", func(w http.ResponseWriter, r *http.Request) {
		if serveErr := api.serveRunBlob(w, r, transBlob); serveErr != nil {
			t.Error(serveErr)
		}
	})
	mux.HandleFunc("/game", func(w http.ResponseWriter, r *http.Request) {
		if serveErr := api.serveRunBlob(w, r, gameBlob); serveErr != nil {
			t.Error(serveErr)
		}
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	client := &http.Client{Transport: &http.Transport{DisableCompression: true}}

	assertTranslationBlobBrotli(t, client, srv.URL+"/translation", rthkPayload, rthkFile.SHA256)
	assertTranslationBlobGzip(t, client, srv.URL+"/translation", rthkPayload, rthkFile.SHA256)
	assertTranslationBlobFallbacks(t, client, srv.URL+"/translation", rthkPayload, rthkFile.SHA256)
	assertGameBlobStaysIdentity(t, client, srv.URL+"/game", gamePayload, gameFile.SHA256)
}

func assertTranslationBlobBrotli(
	t *testing.T, client *http.Client, url string, payload []byte, digest string,
) {
	t.Helper()
	brResp := doWireRequest(t, client, http.MethodGet, url, map[string]string{"Accept-Encoding": "gzip, deflate, br"})
	assertBrotliBlobHeaders(t, brResp, digest)
	if brResp.header.Get("Content-Length") != strconv.Itoa(len(brResp.body)) ||
		len(brResp.transferEncoding) != 0 || len(brResp.body) <= 2048 || len(brResp.body) >= len(payload)/2 {
		t.Fatalf("br wire framing: cl=%q te=%v wire=%d raw=%d",
			brResp.header.Get("Content-Length"), brResp.transferEncoding, len(brResp.body), len(payload))
	}
	decodedBr, err := io.ReadAll(brotli.NewReader(bytes.NewReader(brResp.body)))
	if err != nil || !bytes.Equal(decodedBr, payload) {
		t.Fatalf("br decode mismatch: len=%d want=%d err=%v", len(decodedBr), len(payload), err)
	}
	assertBrotliHeadAndNotModified(t, client, url, digest, len(brResp.body))
}

func assertBrotliBlobHeaders(t *testing.T, resp wireResponse, digest string) {
	t.Helper()
	if resp.status != http.StatusOK || resp.header.Get("Content-Encoding") != "br" ||
		resp.header.Get("Vary") != "Accept-Encoding" ||
		resp.header.Get("ETag") != `"sha256-`+digest+`-br"` ||
		resp.header.Get("Cache-Control") != "private, no-store, no-transform" ||
		resp.header.Get("Content-Type") != "application/octet-stream" {
		t.Fatalf("br response headers: status=%d headers=%v", resp.status, resp.header)
	}
}

func assertBrotliHeadAndNotModified(t *testing.T, client *http.Client, url, digest string, wireLen int) {
	t.Helper()
	headResp := doWireRequest(t, client, http.MethodHead, url, map[string]string{"Accept-Encoding": "br"})
	if headResp.status != http.StatusOK || headResp.header.Get("Content-Encoding") != "br" ||
		headResp.header.Get("Content-Length") != strconv.Itoa(wireLen) || len(headResp.body) != 0 {
		t.Fatalf("HEAD br: status=%d cl=%q body=%d", headResp.status, headResp.header.Get("Content-Length"), len(headResp.body))
	}
	notMod := doWireRequest(t, client, http.MethodGet, url, map[string]string{
		"Accept-Encoding": "br",
		"If-None-Match":   `"sha256-` + digest + `-br"`,
	})
	if notMod.status != http.StatusNotModified || len(notMod.body) != 0 {
		t.Fatalf("304 br: status=%d body=%d", notMod.status, len(notMod.body))
	}
}

func assertTranslationBlobGzip(
	t *testing.T, client *http.Client, url string, payload []byte, digest string,
) {
	t.Helper()
	gzResp := doWireRequest(t, client, http.MethodGet, url, map[string]string{"Accept-Encoding": "gzip"})
	if gzResp.status != http.StatusOK || gzResp.header.Get("Content-Encoding") != "gzip" ||
		gzResp.header.Get("ETag") != `"sha256-`+digest+`-gzip"` ||
		gzResp.header.Get("Content-Length") != strconv.Itoa(len(gzResp.body)) {
		t.Fatalf("gzip response: status=%d headers=%v", gzResp.status, gzResp.header)
	}
	gr, err := gzip.NewReader(bytes.NewReader(gzResp.body))
	if err != nil {
		t.Fatal(err)
	}
	decodedGz, err := io.ReadAll(gr)
	_ = gr.Close()
	if err != nil || !bytes.Equal(decodedGz, payload) {
		t.Fatalf("gzip decode mismatch: len=%d want=%d err=%v", len(decodedGz), len(payload), err)
	}
}

func assertTranslationBlobFallbacks(
	t *testing.T, client *http.Client, url string, payload []byte, digest string,
) {
	t.Helper()
	rawETag := `"sha256-` + digest + `"`
	rangeResp := doWireRequest(t, client, http.MethodGet, url, map[string]string{
		"Accept-Encoding": "br, gzip",
		"Range":           "bytes=0-31",
	})
	if rangeResp.status != http.StatusPartialContent || rangeResp.header.Get("Content-Encoding") != "" ||
		rangeResp.header.Get("ETag") != rawETag || !bytes.Equal(rangeResp.body, payload[:32]) {
		t.Fatalf("range fallback: status=%d enc=%q etag=%q len=%d",
			rangeResp.status, rangeResp.header.Get("Content-Encoding"), rangeResp.header.Get("ETag"), len(rangeResp.body))
	}

	ifMatchResp := doWireRequest(t, client, http.MethodGet, url, map[string]string{
		"Accept-Encoding": "br, gzip",
		"If-Match":        rawETag,
	})
	if ifMatchResp.status != http.StatusOK || ifMatchResp.header.Get("Content-Encoding") != "" ||
		ifMatchResp.header.Get("ETag") != rawETag || !bytes.Equal(ifMatchResp.body, payload) {
		t.Fatalf("If-Match fallback: status=%d enc=%q etag=%q len=%d",
			ifMatchResp.status, ifMatchResp.header.Get("Content-Encoding"), ifMatchResp.header.Get("ETag"), len(ifMatchResp.body))
	}
}

func assertGameBlobStaysIdentity(
	t *testing.T, client *http.Client, url string, payload []byte, digest string,
) {
	t.Helper()
	resp := doWireRequest(t, client, http.MethodGet, url, map[string]string{"Accept-Encoding": "br, gzip"})
	if resp.status != http.StatusOK || resp.header.Get("Content-Encoding") != "" ||
		resp.header.Get("Vary") != "" || resp.header.Get("ETag") != `"sha256-`+digest+`"` ||
		!bytes.Equal(resp.body, payload) {
		t.Fatalf("non-compressible blob changed: status=%d headers=%v", resp.status, resp.header)
	}
}

func TestAdminDownloadTranslationCompressionNegotiation(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })

	payload := append([]byte(`{"format":"retrom-vn-translation-v1","engine":"softpal","entries":[`),
		bytes.Repeat([]byte(`{"id":"1","original":"Hello","translation":"你好世界"},`), 256)...)
	payload = append(payload, []byte(`{"id":"end","original":"Bye","translation":"再见"}]}`)...)
	stored, err := store.Write(t.Context(), "games", uuid.NewString(), bytes.NewReader(payload), int64(len(payload)))
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(payload)
	item := model.GameTranslation{
		ID:         uuid.NewString(),
		Engine:     "softpal",
		Name:       "简中翻译",
		StorageKey: stored.Key,
		SizeBytes:  stored.Size,
		SHA256:     hex.EncodeToString(sum[:]),
	}
	api := &Server{Storage: store}
	filename := safeDownloadStem(item.Name, item.Engine) + "-translation.json"

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		file, openErr := store.Read(item.StorageKey)
		if openErr != nil {
			t.Error(openErr)
			return
		}
		defer closeFile(file)
		if len(r.Header.Values("Range")) == 0 && r.Header.Get("If-Match") == "" {
			w.Header().Set("Vary", "Accept-Encoding")
			if enc := negotiateProviderEncoding(r.Header.Values("Accept-Encoding")); enc != "" {
				if api.serveCompressedDownloadJSON(w, r, item, filename, enc) {
					return
				}
			}
		}
		serveDownloadJSON(w, r, file, filename, item.SHA256)
	}))
	t.Cleanup(srv.Close)
	client := &http.Client{Transport: &http.Transport{DisableCompression: true}}

	assertDownloadBrotli(t, client, srv.URL, item.SHA256, payload)
	assertDownloadGzipAndRange(t, client, srv.URL, item.SHA256, payload)
}

func assertDownloadBrotli(t *testing.T, client *http.Client, url, digest string, payload []byte) {
	t.Helper()
	brResp := doWireRequest(t, client, http.MethodGet, url, map[string]string{"Accept-Encoding": "br, gzip"})
	if brResp.status != http.StatusOK || brResp.header.Get("Content-Encoding") != "br" ||
		brResp.header.Get("Vary") != "Accept-Encoding" ||
		brResp.header.Get("ETag") != `"sha256-`+digest+`-br"` ||
		!strings.Contains(brResp.header.Get("Content-Disposition"), `filename="translation.json"`) ||
		brResp.header.Get("Content-Length") != strconv.Itoa(len(brResp.body)) {
		t.Fatalf("download br headers: status=%d headers=%v", brResp.status, brResp.header)
	}
	decoded, err := io.ReadAll(brotli.NewReader(bytes.NewReader(brResp.body)))
	if err != nil || !bytes.Equal(decoded, payload) {
		t.Fatalf("download br decode mismatch: len=%d want=%d err=%v", len(decoded), len(payload), err)
	}
}

func assertDownloadGzipAndRange(t *testing.T, client *http.Client, url, digest string, payload []byte) {
	t.Helper()
	gzResp := doWireRequest(t, client, http.MethodGet, url, map[string]string{"Accept-Encoding": "gzip"})
	if gzResp.status != http.StatusOK || gzResp.header.Get("Content-Encoding") != "gzip" ||
		gzResp.header.Get("ETag") != `"sha256-`+digest+`-gzip"` {
		t.Fatalf("download gzip headers: status=%d headers=%v", gzResp.status, gzResp.header)
	}
	gr, err := gzip.NewReader(bytes.NewReader(gzResp.body))
	if err != nil {
		t.Fatal(err)
	}
	decodedGz, err := io.ReadAll(gr)
	_ = gr.Close()
	if err != nil || !bytes.Equal(decodedGz, payload) {
		t.Fatalf("download gzip decode mismatch: len=%d want=%d err=%v", len(decodedGz), len(payload), err)
	}
	rawResp := doWireRequest(t, client, http.MethodGet, url, map[string]string{
		"Accept-Encoding": "br",
		"Range":           "bytes=0-15",
	})
	if rawResp.status != http.StatusPartialContent || rawResp.header.Get("Content-Encoding") != "" ||
		!bytes.Equal(rawResp.body, payload[:16]) {
		t.Fatalf("download range fallback: status=%d enc=%q body=%q", rawResp.status, rawResp.header.Get("Content-Encoding"), rawResp.body)
	}
}
