//go:build integration

package httpapi

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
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

func texturedCoverPNG(t *testing.T, base color.RGBA, seed uint32) []byte {
	t.Helper()
	const w, h = 240, 336
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	state := seed
	for y := range h {
		for x := range w {
			state = state*1664525 + 1013904223
			delta := int((state>>24)&0x3f) - 32
			img.SetRGBA(x, y, color.RGBA{
				R: clampByte(int(base.R) + delta),
				G: clampByte(int(base.G) + delta),
				B: clampByte(int(base.B) + delta),
				A: 255,
			})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func clampByte(v int) uint8 {
	if v < 0 {
		return 0
	}
	if v > 255 {
		return 255
	}
	return uint8(v)
}

func sampleCoverJPEG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 120, 168))
	for y := range 168 {
		for x := range 120 {
			img.SetRGBA(x, y, color.RGBA{R: uint8(x * 2), G: uint8(y), B: 140, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 85}); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func requestGameMedia(t *testing.T, s *Server, p model.Principal, path, accept,
	ifNoneMatch string,
) *httptest.ResponseRecorder {
	t.Helper()
	handler, err := s.Handler()
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, http.NoBody)
	if accept != "" {
		req.Header.Set("Accept", accept)
	}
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

func assertImmutableCoverResponse(t *testing.T, resp *httptest.ResponseRecorder, wantType string,
	wantVary bool, wantBytes []byte,
) string {
	t.Helper()
	etag := resp.Header().Get("ETag")
	if resp.Code != http.StatusOK || etag == "" ||
		resp.Header().Get("Cache-Control") != immutableMediaCacheControl ||
		resp.Header().Get("Content-Type") != wantType {
		t.Fatalf("cover status=%d headers=%v len=%d", resp.Code, resp.Header(), resp.Body.Len())
	}
	hasVary := strings.Contains(resp.Header().Get("Vary"), "Accept")
	if hasVary != wantVary {
		t.Fatalf("vary=%q wantVary=%v", resp.Header().Get("Vary"), wantVary)
	}
	if wantBytes != nil && !bytes.Equal(resp.Body.Bytes(), wantBytes) {
		t.Fatalf("body mismatch len=%d want=%d", resp.Body.Len(), len(wantBytes))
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

func TestGameCoverMediaCachesImmutablyAndOptimizesPNGToWebP(t *testing.T) {
	t.Parallel()
	s, f, version := mediaCacheFixture(t)
	firstBytes := texturedCoverPNG(t, color.RGBA{R: 210, G: 50, B: 50, A: 255}, 0x11223344)
	firstDetail, err := s.Library.UploadMedia(
		t.Context(), f.Principal, f.Game.ID, "cover", version, bytes.NewReader(firstBytes),
	)
	if err != nil {
		t.Fatal(err)
	}
	firstCover := findCover(t, firstDetail)

	// Browser accepting WebP receives quality-95 WebP with Vary: Accept and immutable caching.
	webpResp := requestGameMedia(t, s, f.Principal, firstCover.URL, "image/avif,image/webp,*/*;q=0.8", "")
	firstWebPETag := assertImmutableCoverResponse(t, webpResp, "image/webp", true, nil)
	if !strings.HasPrefix(firstWebPETag, `"opt-cover-opt-`) || webpResp.Body.Len() >= len(firstBytes) {
		t.Fatalf("unexpected webp optimization etag=%q webpLen=%d pngLen=%d",
			firstWebPETag, webpResp.Body.Len(), len(firstBytes))
	}
	assertRevalidatedMedia(t, requestGameMedia(t, s, f.Principal, firstCover.URL, "image/webp", firstWebPETag), firstWebPETag)

	// Client not accepting WebP receives original PNG bytes with Vary: Accept and sha256 ETag.
	pngResp := requestGameMedia(t, s, f.Principal, firstCover.URL, "image/png", "")
	firstPNGETag := assertImmutableCoverResponse(t, pngResp, "image/png", true, firstBytes)
	if firstPNGETag == firstWebPETag || !strings.HasPrefix(firstPNGETag, `"sha256-`) {
		t.Fatalf("unexpected png etag=%q vs webp=%q", firstPNGETag, firstWebPETag)
	}

	// Compact thumbnail variant still works independently.
	thumb := requestGameMedia(t, s, f.Principal, firstCover.URL+"?variant=thumb", "image/webp", "")
	assertImmutableCoverResponse(t, thumb, "image/webp", false, nil)

	// Replacing cover mints a new media ID and retires the old cover.
	secondBytes := texturedCoverPNG(t, color.RGBA{R: 40, G: 180, B: 90, A: 255}, 0x55667788)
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
	secondWebP := requestGameMedia(t, s, f.Principal, secondCover.URL, "image/webp", "")
	secondWebPETag := assertImmutableCoverResponse(t, secondWebP, "image/webp", true, nil)
	if secondWebPETag == firstWebPETag {
		t.Fatalf("replacement reused etag %q", secondWebPETag)
	}
	if retired := requestGameMedia(t, s, f.Principal, firstCover.URL, "image/webp", ""); retired.Code != http.StatusNotFound {
		t.Fatalf("retired cover status=%d, want 404", retired.Code)
	}
}

func TestCoverOptimizationBuildsOnDemandAndSkipsJPEG(t *testing.T) {
	t.Parallel()
	s, f, version := mediaCacheFixture(t)
	pngBytes := texturedCoverPNG(t, color.RGBA{R: 60, G: 90, B: 200, A: 255}, 0xabcdef01)
	detail, err := s.Library.UploadMedia(
		t.Context(), f.Principal, f.Game.ID, "cover", version, bytes.NewReader(pngBytes),
	)
	if err != nil {
		t.Fatal(err)
	}
	cover := findCover(t, detail)
	ref, err := f.Repository.MediaRef(t.Context(), f.Game.ID, cover.ID)
	if err != nil {
		t.Fatal(err)
	}
	optKey, err := model.ThumbnailStorageKey(model.CoverOptimizedVariant, ref.SHA256)
	if err != nil {
		t.Fatal(err)
	}
	// Remove prebuilt cache file to exercise on-demand generation for pre-existing PNG covers.
	if err = s.Storage.Remove(optKey); err != nil {
		t.Fatal(err)
	}
	onDemand := requestGameMedia(t, s, f.Principal, cover.URL, "image/webp", "")
	assertImmutableCoverResponse(t, onDemand, "image/webp", true, nil)

	// JPEG covers are served untouched without Vary: Accept.
	jpgBytes := sampleCoverJPEG(t)
	jpgDetail, err := s.Library.UploadMedia(
		t.Context(), f.Principal, f.Game.ID, "cover", detail.Game.Version, bytes.NewReader(jpgBytes),
	)
	if err != nil {
		t.Fatal(err)
	}
	jpgCover := findCover(t, jpgDetail)
	jpgResp := requestGameMedia(t, s, f.Principal, jpgCover.URL, "image/webp", "")
	assertImmutableCoverResponse(t, jpgResp, "image/jpeg", false, jpgBytes)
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
	resp := requestGameMedia(t, s, f.Principal, cover.URL+"?variant=thumb", "image/webp", "")
	if resp.Code != http.StatusOK || resp.Header().Get("Cache-Control") != "private, no-store, no-transform" ||
		!bytes.Equal(resp.Body.Bytes(), corruptPNG) {
		t.Fatalf("fallback status=%d headers=%v len=%d", resp.Code, resp.Header(), resp.Body.Len())
	}
}
