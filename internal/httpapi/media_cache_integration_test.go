//go:build integration

package httpapi

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/deepteams/webp"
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

func texturedCoverPNG(t *testing.T, w, h int, base color.RGBA, seed uint32) []byte {
	t.Helper()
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

func sampleCoverJPEG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			img.SetRGBA(x, y, color.RGBA{R: uint8((x * 2) % 256), G: uint8(y % 256), B: 140, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 90}); err != nil {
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

func findMediaKind(t *testing.T, detail model.GameDetail, kind string) model.Media {
	t.Helper()
	for _, media := range detail.Game.Media {
		if media.Kind == kind {
			return media
		}
	}
	t.Fatalf("expected active %s media", kind)
	return model.Media{}
}

func assertImmutableWebPResponse(t *testing.T, resp *httptest.ResponseRecorder, wantPrefix string,
	wantMaxW, wantMaxH int,
) string {
	t.Helper()
	etag := resp.Header().Get("ETag")
	if resp.Code != http.StatusOK || !strings.HasPrefix(etag, wantPrefix) ||
		resp.Header().Get("Cache-Control") != immutableMediaCacheControl ||
		resp.Header().Get("Content-Type") != "image/webp" ||
		resp.Header().Get("Vary") != "" {
		t.Fatalf("media status=%d headers=%v len=%d", resp.Code, resp.Header(), resp.Body.Len())
	}
	cfg, err := webp.DecodeConfig(bytes.NewReader(resp.Body.Bytes()))
	if err != nil {
		t.Fatalf("decode served webp: %v", err)
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > wantMaxW || cfg.Height > wantMaxH {
		t.Fatalf("served webp dims=%dx%d exceed %dx%d", cfg.Width, cfg.Height, wantMaxW, wantMaxH)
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

func TestGameCoverMediaTranscodesAllFormatsToImmutableWebPAndRetiresOld(t *testing.T) {
	t.Parallel()
	s, f, version := mediaCacheFixture(t)
	firstBytes := texturedCoverPNG(t, 1080, 1512, color.RGBA{R: 210, G: 50, B: 50, A: 255}, 0x11223344)
	firstDetail, err := s.Library.UploadMedia(
		t.Context(), f.Principal, f.Game.ID, "cover", version, bytes.NewReader(firstBytes),
	)
	if err != nil {
		t.Fatal(err)
	}
	firstCover := findMediaKind(t, firstDetail, "cover")

	// Default cover route serves transcoded <=720x1008 WebP unconditionally without Vary: Accept.
	webpResp := requestGameMedia(t, s, f.Principal, firstCover.URL, "image/png", "")
	firstETag := assertImmutableWebPResponse(t, webpResp, `"media-cover-lg-`, 720, 1008)
	assertRevalidatedMedia(t, requestGameMedia(t, s, f.Principal, firstCover.URL, "", firstETag), firstETag)

	// Compact thumbnail variant serves 120x168 cover-sm WebP independently.
	thumb := requestGameMedia(t, s, f.Principal, firstCover.URL+"?variant=thumb", "", "")
	assertImmutableWebPResponse(t, thumb, `"thumb-cover-sm-`, 120, 168)

	// Replacing cover with JPEG also serves transcoded WebP and retires the old cover.
	secondBytes := sampleCoverJPEG(t, 1440, 2016)
	secondDetail, err := s.Library.UploadMedia(
		t.Context(), f.Principal, f.Game.ID, "cover", firstDetail.Game.Version, bytes.NewReader(secondBytes),
	)
	if err != nil {
		t.Fatal(err)
	}
	secondCover := findMediaKind(t, secondDetail, "cover")
	if secondCover.ID == firstCover.ID || secondCover.URL == firstCover.URL {
		t.Fatalf("replacement reused cover media id: %+v vs %+v", firstCover, secondCover)
	}
	secondResp := requestGameMedia(t, s, f.Principal, secondCover.URL, "", "")
	secondETag := assertImmutableWebPResponse(t, secondResp, `"media-cover-lg-`, 720, 1008)
	if secondETag == firstETag {
		t.Fatalf("replacement reused etag %q", secondETag)
	}
	if retired := requestGameMedia(t, s, f.Principal, firstCover.URL, "", ""); retired.Code != http.StatusNotFound {
		t.Fatalf("retired cover status=%d, want 404", retired.Code)
	}
}

func TestCoverAndScreenshotTranscodeOnDemandAndRejectGIF(t *testing.T) {
	t.Parallel()
	s, f, version := mediaCacheFixture(t)

	// GIF uploads are rejected for both cover and screenshot.
	var gifBuf bytes.Buffer
	if err := gif.Encode(&gifBuf, image.NewRGBA(image.Rect(0, 0, 32, 32)), nil); err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{"cover", "screenshot"} {
		if _, err := s.Library.UploadMedia(
			t.Context(), f.Principal, f.Game.ID, kind, version, bytes.NewReader(gifBuf.Bytes()),
		); !errors.Is(err, model.ErrInvalid) {
			t.Fatalf("GIF %s upload err=%v, want ErrInvalid", kind, err)
		}
	}

	// Upload a 1920x1080 JPEG screenshot, verify eager cache + OwnsFile + on-demand rebuild.
	screenBytes := sampleCoverJPEG(t, 1920, 1080)
	detail, err := s.Library.UploadMedia(
		t.Context(), f.Principal, f.Game.ID, "screenshot", version, bytes.NewReader(screenBytes),
	)
	if err != nil {
		t.Fatal(err)
	}
	screen := findMediaKind(t, detail, "screenshot")
	ref, err := f.Repository.MediaRef(t.Context(), f.Game.ID, screen.ID)
	if err != nil {
		t.Fatal(err)
	}
	screenKey, err := model.ThumbnailStorageKey(model.ScreenshotDisplayVariant, ref.SHA256)
	if err != nil {
		t.Fatal(err)
	}
	owned, err := f.Repository.OwnsFile(t.Context(), screenKey)
	if err != nil || !owned {
		t.Fatalf("OwnsFile(%q) owned=%v err=%v", screenKey, owned, err)
	}
	if err = s.Storage.Remove(screenKey); err != nil {
		t.Fatal(err)
	}
	onDemand := requestGameMedia(t, s, f.Principal, screen.URL, "", "")
	assertImmutableWebPResponse(t, onDemand, `"media-screen-lg-`, 1280, 1280)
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
	cover := findMediaKind(t, detail, "cover")
	resp := requestGameMedia(t, s, f.Principal, cover.URL+"?variant=thumb", "image/webp", "")
	if resp.Code != http.StatusOK || resp.Header().Get("Cache-Control") != "private, no-store, no-transform" ||
		!bytes.Equal(resp.Body.Bytes(), corruptPNG) {
		t.Fatalf("fallback status=%d headers=%v len=%d", resp.Code, resp.Header(), resp.Body.Len())
	}
}
