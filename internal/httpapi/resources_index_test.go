package httpapi

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/andybalholm/brotli"
)

func TestRespondCompressedJSONNegotiatesBrotliGzipAndIdentity(t *testing.T) {
	t.Parallel()
	entries := make([]runIndexEntry, 0, 200)
	for i := range 200 {
		entries = append(entries, runIndexEntry{
			Path:      "www/img/pictures/scene_" + strconv.Itoa(i) + ".png",
			URL:       "/api/v1/runs/run-1/resources/0123456789abcdef0123456789abcdef/scene_" + strconv.Itoa(i) + ".png",
			SHA256:    strings.Repeat("a", 64),
			SizeBytes: int64(1024 + i),
			MediaType: "image/png",
		})
	}
	payload := runIndexPayload{SchemaVersion: 1, Files: entries}
	rawExpected, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name           string
		acceptEncoding string
		wantEncoding   string
	}{
		{"brotli-preferred", "gzip, deflate, br", "br"},
		{"gzip-only", "gzip, deflate", "gzip"},
		{"identity", "", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/runs/run-1/resources/index/abc", nil)
			if tc.acceptEncoding != "" {
				req.Header.Set("Accept-Encoding", tc.acceptEncoding)
			}
			rec := httptest.NewRecorder()
			if err := respondCompressedJSON(rec, req, payload); err != nil {
				t.Fatalf("respondCompressedJSON: %v", err)
			}
			res := rec.Result()
			defer func() { _ = res.Body.Close() }()
			if got := res.Header.Get("Content-Encoding"); got != tc.wantEncoding {
				t.Fatalf("Content-Encoding=%q want %q", got, tc.wantEncoding)
			}
			if got := res.Header.Get("Vary"); !strings.Contains(got, "Accept-Encoding") {
				t.Fatalf("Vary=%q missing Accept-Encoding", got)
			}
			wire := rec.Body.Bytes()
			if gotLen := res.Header.Get("Content-Length"); gotLen != strconv.Itoa(len(wire)) {
				t.Fatalf("Content-Length=%q want %d", gotLen, len(wire))
			}
			decoded := decodeCompressedTestBody(t, wire, tc.wantEncoding, len(rawExpected))
			if !bytes.Equal(decoded, rawExpected) {
				t.Fatalf("decoded JSON mismatch: got %d bytes want %d", len(decoded), len(rawExpected))
			}
		})
	}
}

func decodeCompressedTestBody(t *testing.T, wire []byte, encoding string, rawLen int) []byte {
	t.Helper()
	switch encoding {
	case "br":
		if len(wire) >= rawLen/2 {
			t.Fatalf("expected strong brotli compression, wire=%d raw=%d", len(wire), rawLen)
		}
		decoded, err := io.ReadAll(brotli.NewReader(bytes.NewReader(wire)))
		if err != nil {
			t.Fatalf("decode brotli body: %v", err)
		}
		return decoded
	case "gzip":
		if len(wire) >= rawLen/2 {
			t.Fatalf("expected strong gzip compression, wire=%d raw=%d", len(wire), rawLen)
		}
		zr, err := gzip.NewReader(bytes.NewReader(wire))
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = zr.Close() }()
		decoded, err := io.ReadAll(zr)
		if err != nil {
			t.Fatalf("decode gzip body: %v", err)
		}
		return decoded
	default:
		return wire
	}
}
