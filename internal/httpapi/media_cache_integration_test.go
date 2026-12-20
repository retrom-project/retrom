//go:build integration

package httpapi

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/service/accounts"
	"retrom/internal/service/library"
	"retrom/internal/storage"
	"retrom/internal/testsupport"
)

const immutableMediaCacheControl = "private, max-age=31536000, immutable, no-transform"

func mediaCacheFixture(t *testing.T) (*Server, testsupport.Fixture, int64) {
	t.Helper()
	f := testsupport.Library(t)
	f.Publish(t)
	game, err := f.Repository.Game(t.Context(), f.Principal.User.ID, f.Game.ID, "published")
	if err != nil {
		t.Fatal(err)
	}
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if closeErr := store.Close(); closeErr != nil {
			t.Error(closeErr)
		}
	})
	if err = f.Repository.CreateSession(t.Context(), uuid.NewString(), f.Principal.User.ID,
		"session-"+f.Principal.User.ID, 1000); err != nil {
		t.Fatal(err)
	}
	now := func() time.Time { return time.UnixMilli(1000) }
	return &Server{
		Library:    &library.Service{Repository: f.Repository, Storage: store, Now: now},
		Storage:    store,
		CookieName: "test_session",
		Accounts:   &accounts.Service{Repository: f.Repository, Now: now},
	}, f, game.Version
}

func solidCoverPNG(t *testing.T, c color.RGBA) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 16, 22))
	for y := 0; y < 22; y++ {
		for x := 0; x < 16; x++ {
			img.SetRGBA(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func requestGameMedia(t *testing.T, s *Server, p model.Principal, path, ifNoneMatch string) *httptest.ResponseRecorder {
	t.Helper()
	handler, err := s.Handler()
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, http.NoBody)
	if ifNoneMatch != "" {
		req.Header.Set("If-None-Match", ifNoneMatch)
	}
	req.AddCookie(&http.Cookie{Name: s.CookieName, Value: "session-" + p.User.ID})
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

func findCover(t *testing.T, detail model.GameDetail) model.Media {
	t.Helper()
	for _, media := range detail.Game.Media {
		if media.Kind == "cover" {
			return media
		}
	}
	t.Fatal("expected active cover media")
	return model.Media{}
}

func assertImmutableCoverResponse(t *testing.T, resp *httptest.ResponseRecorder, wantBytes []byte) string {
	t.Helper()
	etag := resp.Header().Get("ETag")
	if resp.Code != http.StatusOK || etag == "" ||
		resp.Header().Get("Cache-Control") != immutableMediaCacheControl ||
		resp.Header().Get("Content-Type") != "image/png" ||
		!bytes.Equal(resp.Body.Bytes(), wantBytes) {
		t.Fatalf("cover status=%d headers=%v len=%d", resp.Code, resp.Header(), resp.Body.Len())
	}
	return etag
}

func assertRevalidatedMedia(t *testing.T, resp *httptest.ResponseRecorder, wantETag string) {
	t.Helper()
	if resp.Code != http.StatusNotModified || resp.Body.Len() != 0 ||
		resp.Header().Get("Cache-Control") != immutableMediaCacheControl ||
		resp.Header().Get("ETag") != wantETag {
		t.Fatalf("revalidation status=%d headers=%v len=%d", resp.Code, resp.Header(), resp.Body.Len())
	}
}

func TestGameCoverMediaCachesImmutablyAndUpdatesOnReplace(t *testing.T) {
	t.Parallel()
	s, f, version := mediaCacheFixture(t)
	firstBytes := solidCoverPNG(t, color.RGBA{R: 220, G: 40, B: 40, A: 255})
	firstDetail, err := s.Library.UploadMedia(
		t.Context(), f.Principal, f.Game.ID, "cover", version, bytes.NewReader(firstBytes),
	)
	if err != nil {
		t.Fatal(err)
	}
	firstCover := findCover(t, firstDetail)
	firstETag := assertImmutableCoverResponse(t, requestGameMedia(t, s, f.Principal, firstCover.URL, ""), firstBytes)
	assertRevalidatedMedia(t, requestGameMedia(t, s, f.Principal, firstCover.URL, firstETag), firstETag)
	thumb := requestGameMedia(t, s, f.Principal, firstCover.URL+"?variant=thumb", "")
	if thumb.Code != http.StatusOK || thumb.Header().Get("Content-Type") != "image/webp" ||
		thumb.Header().Get("Cache-Control") != immutableMediaCacheControl || thumb.Header().Get("ETag") == "" {
		t.Fatalf("thumb status=%d headers=%v", thumb.Code, thumb.Header())
	}

	secondBytes := solidCoverPNG(t, color.RGBA{R: 30, G: 180, B: 90, A: 255})
	secondDetail, err := s.Library.UploadMedia(
		t.Context(), f.Principal, f.Game.ID, "cover", firstDetail.Game.Version, bytes.NewReader(secondBytes),
	)
	if err != nil {
		t.Fatal(err)
	}
	secondCover := findCover(t, secondDetail)
	if secondCover.ID == firstCover.ID || secondCover.URL == firstCover.URL {
		t.Fatalf("replacement reused cover media id: %+v vs %+v", firstCover, secondCover)
	}
	secondETag := assertImmutableCoverResponse(t, requestGameMedia(t, s, f.Principal, secondCover.URL, ""), secondBytes)
	if secondETag == firstETag {
		t.Fatalf("replacement reused etag %q", secondETag)
	}
	if retired := requestGameMedia(t, s, f.Principal, firstCover.URL, ""); retired.Code != http.StatusNotFound {
		t.Fatalf("retired cover status=%d, want 404", retired.Code)
	}
}

func TestCoverThumbnailFallbackRemainsUncached(t *testing.T) {
	t.Parallel()
	s, f, version := mediaCacheFixture(t)
	// Valid PNG signature so http.DetectContentType accepts it, but truncated payload so thumbnail decode fails.
	corruptPNG := append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, []byte("not-a-valid-ihdr-chunk")...)
	detail, err := s.Library.UploadMedia(
		t.Context(), f.Principal, f.Game.ID, "cover", version, bytes.NewReader(corruptPNG),
	)
	if err != nil {
		t.Fatal(err)
	}
	cover := findCover(t, detail)
	resp := requestGameMedia(t, s, f.Principal, cover.URL+"?variant=thumb", "")
	if resp.Code != http.StatusOK || resp.Header().Get("Cache-Control") != "private, no-store, no-transform" ||
		!bytes.Equal(resp.Body.Bytes(), corruptPNG) {
		t.Fatalf("fallback status=%d headers=%v len=%d", resp.Code, resp.Header(), resp.Body.Len())
	}
}
