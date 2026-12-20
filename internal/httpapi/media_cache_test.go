package httpapi

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"

	"retrom/internal/storage"
)

func TestServeManagedImmutableCachesAndRevalidates(t *testing.T) {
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
	payload := bytes.Repeat([]byte("immutable-cover-bytes"), 128)
	file, err := store.Write(t.Context(), "games", uuid.NewString(), bytes.NewReader(payload), 8192)
	if err != nil {
		t.Fatal(err)
	}
	server := &Server{Storage: store}
	etag := `"sha256-` + file.SHA256 + `"`
	handler := securityHeaders(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if serveErr := server.serveManagedImmutable(w, r, file.Key, "image/png", etag); serveErr != nil {
			t.Error(serveErr)
		}
	}))

	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/cover", http.NoBody)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	const wantCache = "private, max-age=31536000, immutable, no-transform"
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != wantCache ||
		rec.Header().Get("ETag") != etag || rec.Header().Get("Content-Type") != "image/png" ||
		!bytes.Equal(rec.Body.Bytes(), payload) {
		t.Fatalf("GET status=%d headers=%v len=%d", rec.Code, rec.Header(), rec.Body.Len())
	}

	condReq := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/cover", http.NoBody)
	condReq.Header.Set("If-None-Match", etag)
	condRec := httptest.NewRecorder()
	handler.ServeHTTP(condRec, condReq)
	if condRec.Code != http.StatusNotModified || condRec.Body.Len() != 0 ||
		condRec.Header().Get("Cache-Control") != wantCache || condRec.Header().Get("ETag") != etag {
		t.Fatalf("304 status=%d headers=%v len=%d", condRec.Code, condRec.Header(), condRec.Body.Len())
	}

	checkImmutableRange(t, payload, func(w http.ResponseWriter, r *http.Request) {
		if serveErr := server.serveManagedImmutable(w, r, file.Key, "image/png", etag); serveErr != nil {
			t.Error(serveErr)
		}
	})
}

func TestAcceptsWebP(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name    string
		headers []string
		want    bool
	}{
		{"missing", nil, false},
		{"png only", []string{"image/png"}, false},
		{"wildcard only", []string{"image/*,*/*;q=0.8"}, false},
		{"browser default", []string{"image/avif,image/webp,image/apng,image/*,*/*;q=0.8"}, true},
		{"uppercase with quality", []string{"IMAGE/WEBP;q=0.7"}, true},
		{"zero quality", []string{"image/webp;q=0, image/png;q=1"}, false},
		{"multi header", []string{"image/png", "image/webp"}, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/cover", http.NoBody)
			for _, h := range tc.headers {
				req.Header.Add("Accept", h)
			}
			if got := acceptsWebP(req); got != tc.want {
				t.Fatalf("acceptsWebP(%q) = %v, want %v", tc.headers, got, tc.want)
			}
		})
	}
}
