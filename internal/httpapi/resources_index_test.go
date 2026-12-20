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
			req := httptest.NewRequest(http.MethodGet, "/api/v1/runs/run-1/resources/index/abc", nil)
			if tc.acceptEncoding != "" {
				req.Header.Set("Accept-Encoding", tc.acceptEncoding)
			}
			rec := httptest.NewRecorder()
			if err := respondCompressedJSON(rec, req, payload); err != nil {
				t.Fatalf("respondCompressedJSON: %v", err)
			}
			res := rec.Result()
			defer res.Body.Close()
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
			var decoded []byte
			switch tc.wantEncoding {
			case "br":
				decoded, err = io.ReadAll(brotli.NewReader(bytes.NewReader(wire)))
				if len(wire) >= len(rawExpected)/2 {
					t.Fatalf("expected strong brotli compression, wire=%d raw=%d", len(wire), len(rawExpected))
				}
			case "gzip":
				zr, gzErr := gzip.NewReader(bytes.NewReader(wire))
				if gzErr != nil {
					t.Fatal(gzErr)
				}
				decoded, err = io.ReadAll(zr)
				_ = zr.Close()
				if len(wire) >= len(rawExpected)/2 {
					t.Fatalf("expected strong gzip compression, wire=%d raw=%d", len(wire), len(rawExpected))
				}
			default:
				decoded = wire
			}
			if err != nil {
				t.Fatalf("decode body: %v", err)
			}
			if !bytes.Equal(decoded, rawExpected) {
				t.Fatalf("decoded JSON mismatch: got %d bytes want %d", len(decoded), len(rawExpected))
			}
		})
	}
}
