package httpapi

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/andybalholm/brotli"
	"github.com/google/uuid"

	"retrom/internal/service/runs"
	"retrom/internal/storage"
)

func TestMemberHTTPProtocolAndConcurrentRanges(t *testing.T) {
	t.Parallel()
	server, payload, blob := memberHTTPFixture(t)
	t.Run("protocol", func(t *testing.T) { assertMemberProtocol(t, server, payload, blob) })
	t.Run("unsatisfied", func(t *testing.T) { assertMemberUnsatisfied(t, server, payload) })
	t.Run("multipart", func(t *testing.T) { assertMemberMultipart(t, server, payload) })
	t.Run("concurrent", func(t *testing.T) { assertMemberConcurrent(t, server, payload) })
}

func memberHTTPFixture(t *testing.T) (*httptest.Server, []byte, runs.Blob) {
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
	payload := bytes.Repeat([]byte("logical-member-"), 160000)
	object := append([]byte("adjacent-before"), payload...)
	object = append(object, []byte("adjacent-after")...)
	file, err := store.Write(t.Context(), "games", uuid.NewString(), bytes.NewReader(object), int64(len(object)))
	if err != nil {
		t.Fatal(err)
	}
	hash := sha256.Sum256(payload)
	blob := runs.Blob{Key: file.Key, Offset: int64(len("adjacent-before")), SizeBytes: int64(len(payload)), SHA256: hex.EncodeToString(hash[:]), MediaType: "application/octet-stream"}
	api := Server{Storage: store}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if serveErr := api.serveRunBlob(w, r, blob); serveErr != nil {
			t.Error(serveErr)
		}
	}))
	t.Cleanup(server.Close)
	return server, payload, blob
}

func assertMemberProtocol(t *testing.T, server *httptest.Server, payload []byte, blob runs.Blob) {
	t.Helper()
	etag := "\"sha256-" + blob.SHA256 + "\""
	cases := []struct {
		method, span, condition, value string
		status                         int
		expected                       []byte
	}{
		{"GET", "", "", "", 200, payload},
		{"HEAD", "", "", "", 200, nil},
		{"GET", "bytes=0-0", "", "", 206, payload[:1]},
		{"GET", "bytes=-7", "", "", 206, payload[len(payload)-7:]},
		{"GET", fmt.Sprintf("bytes=%d-", len(payload)-1), "", "", 206, payload[len(payload)-1:]},
		{"GET", fmt.Sprintf("bytes=%d-99999999", len(payload)-2), "", "", 206, payload[len(payload)-2:]},
		{"HEAD", "bytes=0-3", "If-Match", etag, 206, nil},
		{"GET", "bytes=0-3", "If-Match", "\"wrong\"", 412, nil},
		{"GET", "bytes=0-3", "If-None-Match", etag, 304, nil},
		{"GET", "bytes=0-3", "If-Range", etag, 206, payload[:4]},
		{"GET", "bytes=0-3", "If-Range", "\"wrong\"", 200, payload},
	}
	for _, c := range cases {
		t.Run(c.method+c.span+c.condition+c.value, func(t *testing.T) {
			request, requestErr := http.NewRequestWithContext(t.Context(), c.method, server.URL, http.NoBody)
			if requestErr != nil {
				t.Fatal(requestErr)
			}
			request.Header.Set("Range", c.span)
			if c.condition != "" {
				request.Header.Set(c.condition, c.value)
			}
			response, requestErr := server.Client().Do(request)
			if requestErr != nil {
				t.Fatal(requestErr)
			}
			defer closeFile(response.Body)
			body, readErr := io.ReadAll(response.Body)
			if readErr != nil || response.StatusCode != c.status || !bytes.Equal(body, c.expected) {
				t.Fatalf("status=%d size=%d err=%v", response.StatusCode, len(body), readErr)
			}
			if response.Header.Get("ETag") != etag || !strings.Contains(response.Header.Get("Cache-Control"), "no-transform") {
				t.Fatal("member representation headers changed")
			}
		})
	}
}

func assertMemberUnsatisfied(t *testing.T, server *httptest.Server, payload []byte) {
	t.Helper()
	request, _ := http.NewRequestWithContext(t.Context(), "GET", server.URL, http.NoBody)
	request.Header.Set("Range", fmt.Sprintf("bytes=%d-", len(payload)))
	response, err := server.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != 416 || response.Header.Get("Content-Range") != fmt.Sprintf("bytes */%d", len(payload)) {
		t.Fatal("wrong logical unsatisfied range")
	}
	defer closeFile(response.Body)
}

func assertMemberMultipart(t *testing.T, server *httptest.Server, payload []byte) {
	t.Helper()
	request, _ := http.NewRequestWithContext(t.Context(), "GET", server.URL, http.NoBody)
	request.Header.Set("Range", "bytes=0-1,100-103")
	response, err := server.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer closeFile(response.Body)
	_, parameters, err := mime.ParseMediaType(response.Header.Get("Content-Type"))
	if err != nil {
		t.Fatal(err)
	}
	reader := multipart.NewReader(response.Body, parameters["boundary"])
	for _, expected := range [][]byte{payload[:2], payload[100:104]} {
		part, partErr := reader.NextPart()
		if partErr != nil {
			t.Fatal(partErr)
		}
		body, readErr := io.ReadAll(part)
		if readErr != nil || !bytes.Equal(body, expected) {
			t.Fatal("multipart leaked adjacent bytes")
		}
	}
}

func assertMemberConcurrent(t *testing.T, server *httptest.Server, payload []byte) {
	t.Helper()
	var workers sync.WaitGroup
	for i := range 16 {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for j := range 16 {
				start := (i*16511 + j*7919) % (len(payload) - 8192)
				r, requestErr := http.NewRequestWithContext(t.Context(), "GET", server.URL, http.NoBody)
				if requestErr != nil {
					t.Error(requestErr)
					return
				}
				r.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", start, start+8191))
				res, requestErr := server.Client().Do(r)
				if requestErr != nil {
					t.Error(requestErr)
					return
				}
				body, readErr := io.ReadAll(res.Body)
				if closeErr := res.Body.Close(); closeErr != nil {
					t.Error(closeErr)
				}
				if readErr != nil || !bytes.Equal(body, payload[start:start+8192]) {
					t.Error("concurrent cursor crossed member")
					return
				}
			}
		}()
	}
	workers.Wait()
}

func TestProjectTreePlaintextCompressionContract(t *testing.T) {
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

	payload := bytes.Repeat([]byte(`{"map":"town","dialog":"hello world","tiles":[1,2,3,4]}`+"\n"), 256)
	hash := sha256.Sum256(payload)
	digest := hex.EncodeToString(hash[:])

	// Store as both a standalone file (offset 0) and a STORE ZIP member (offset > 0).
	standaloneFile, err := store.Write(t.Context(), "games", uuid.NewString(), bytes.NewReader(payload), int64(len(payload)))
	if err != nil {
		t.Fatal(err)
	}
	prefix := []byte("ZIP-LOCAL-HEADER-PREFIX")
	memberObject := append(append([]byte(nil), prefix...), payload...)
	memberObject = append(memberObject, []byte("ZIP-TRAILING-MEMBER")...)
	pkgFile, err := store.Write(t.Context(), "games", uuid.NewString(), bytes.NewReader(memberObject), int64(len(memberObject)))
	if err != nil {
		t.Fatal(err)
	}

	incompressible := incompressibleBytes(4096)
	incompHash := sha256.Sum256(incompressible)
	incompFile, err := store.Write(t.Context(), "games", uuid.NewString(), bytes.NewReader(incompressible), int64(len(incompressible)))
	if err != nil {
		t.Fatal(err)
	}

	blobs := map[string]runs.Blob{
		"/standalone": {
			Key:          standaloneFile.Key,
			Offset:       0,
			SizeBytes:    int64(len(payload)),
			SHA256:       digest,
			MediaType:    "application/json",
			Compressible: true,
		},
		"/member": {
			Key:          pkgFile.Key,
			Offset:       int64(len(prefix)),
			SizeBytes:    int64(len(payload)),
			SHA256:       digest,
			MediaType:    "application/json",
			Compressible: true,
		},
		"/incompressible": {
			Key:          incompFile.Key,
			Offset:       0,
			SizeBytes:    int64(len(incompressible)),
			SHA256:       hex.EncodeToString(incompHash[:]),
			MediaType:    "application/json",
			Compressible: true,
		},
	}

	api := &Server{Storage: store}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, ok := blobs[r.URL.Path]
		if !ok {
			http.NotFound(w, r)
			return
		}
		if serveErr := api.serveRunBlob(w, r, b); serveErr != nil {
			t.Error(serveErr)
		}
	}))
	t.Cleanup(srv.Close)
	client := &http.Client{Transport: &http.Transport{DisableCompression: true}}

	for _, path := range []string{"/standalone", "/member"} {
		t.Run(strings.TrimPrefix(path, "/"), func(t *testing.T) {
			assertPlaintextBlobCompression(t, client, srv.URL+path, payload, digest)
			assertPlaintextBlobIdentityGuards(t, client, srv.URL+path, payload, digest)
		})
	}

	t.Run("incompressible-falls-back-to-identity", func(t *testing.T) {
		resp := doWireRequest(t, client, http.MethodGet, srv.URL+"/incompressible", map[string]string{
			"Accept-Encoding": "br, gzip",
		})
		if resp.status != http.StatusOK || resp.header.Get("Content-Encoding") != "" ||
			resp.header.Get("ETag") != `"sha256-`+hex.EncodeToString(incompHash[:])+`"` ||
			!bytes.Equal(resp.body, incompressible) {
			t.Fatalf("incompressible fallback: status=%d headers=%v len=%d", resp.status, resp.header, len(resp.body))
		}
	})
}

func assertPlaintextBlobCompression(
	t *testing.T, client *http.Client, url string, payload []byte, digest string,
) {
	t.Helper()
	assertPlaintextEncodedResponse(t, client, url, "gzip, br", "br", payload, digest)
	assertPlaintextEncodedResponse(t, client, url, "gzip", "gzip", payload, digest)
}

func assertPlaintextEncodedResponse(
	t *testing.T, client *http.Client, url, accept, wantEncoding string, payload []byte, digest string,
) {
	t.Helper()
	resp := doWireRequest(t, client, http.MethodGet, url, map[string]string{"Accept-Encoding": accept})
	wantETag := `"sha256-` + digest + `-` + wantEncoding + `"`
	if resp.status != http.StatusOK || resp.header.Get("Content-Encoding") != wantEncoding ||
		resp.header.Get("Vary") != "Accept-Encoding" || resp.header.Get("ETag") != wantETag ||
		resp.header.Get("Cache-Control") != "private, no-store, no-transform" ||
		resp.header.Get("Content-Type") != "application/json" {
		t.Fatalf("%s headers: status=%d headers=%v", wantEncoding, resp.status, resp.header)
	}
	if resp.header.Get("Content-Length") != strconv.Itoa(len(resp.body)) || len(resp.body) >= len(payload)/2 {
		t.Fatalf("%s framing: cl=%q wire=%d raw=%d",
			wantEncoding, resp.header.Get("Content-Length"), len(resp.body), len(payload))
	}
	decoded := decodeCompressedPayload(t, resp.body, wantEncoding)
	if !bytes.Equal(decoded, payload) {
		t.Fatalf("%s decode mismatch: len=%d want=%d", wantEncoding, len(decoded), len(payload))
	}
}

func decodeCompressedPayload(t *testing.T, wire []byte, encoding string) []byte {
	t.Helper()
	if encoding == "br" {
		decoded, err := io.ReadAll(brotli.NewReader(bytes.NewReader(wire)))
		if err != nil {
			t.Fatalf("decode br: %v", err)
		}
		return decoded
	}
	gr, err := gzip.NewReader(bytes.NewReader(wire))
	if err != nil {
		t.Fatalf("open gzip: %v", err)
	}
	decoded, err := io.ReadAll(gr)
	_ = gr.Close()
	if err != nil {
		t.Fatalf("decode gzip: %v", err)
	}
	return decoded
}

func assertPlaintextBlobIdentityGuards(
	t *testing.T, client *http.Client, url string, payload []byte, digest string,
) {
	t.Helper()
	etag := `"sha256-` + digest + `"`
	cases := []struct {
		name       string
		method     string
		headers    map[string]string
		wantStatus int
		wantBody   []byte
		wantCL     string
	}{
		{"range", http.MethodGet, map[string]string{"Accept-Encoding": "br, gzip", "Range": "bytes=0-63"}, http.StatusPartialContent, payload[:64], "64"},
		{"if-range", http.MethodGet, map[string]string{"Accept-Encoding": "br, gzip", "If-Range": etag}, http.StatusOK, payload, strconv.Itoa(len(payload))},
		{"if-match-ok", http.MethodGet, map[string]string{"Accept-Encoding": "br, gzip", "If-Match": etag}, http.StatusOK, payload, strconv.Itoa(len(payload))},
		{"if-match-412", http.MethodGet, map[string]string{"Accept-Encoding": "br, gzip", "If-Match": `"wrong"`}, http.StatusPreconditionFailed, nil, ""},
		{"head", http.MethodHead, map[string]string{"Accept-Encoding": "br, gzip"}, http.StatusOK, nil, strconv.Itoa(len(payload))},
		{"no-accept-encoding", http.MethodGet, nil, http.StatusOK, payload, strconv.Itoa(len(payload))},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			resp := doWireRequest(t, client, tc.method, url, tc.headers)
			if resp.status != tc.wantStatus || resp.header.Get("Content-Encoding") != "" || resp.header.Get("ETag") != etag {
				t.Fatalf("%s: status=%d headers=%v", tc.name, resp.status, resp.header)
			}
			if tc.wantCL != "" && resp.header.Get("Content-Length") != tc.wantCL {
				t.Fatalf("%s: Content-Length=%q want %q", tc.name, resp.header.Get("Content-Length"), tc.wantCL)
			}
			if !bytes.Equal(resp.body, tc.wantBody) {
				t.Fatalf("%s: body len=%d want %d", tc.name, len(resp.body), len(tc.wantBody))
			}
		})
	}
}
