package library

import (
	"testing"

	"retrom/internal/model"
)

func TestValidMediaRejectsGIFAndAllowsSupportedFormats(t *testing.T) {
	t.Parallel()
	for _, kind := range []string{"cover", "screenshot"} {
		for _, allowed := range []string{"image/jpeg", "image/png", "image/webp"} {
			if !validMedia(kind, allowed) {
				t.Errorf("validMedia(%q, %q) = false, want true", kind, allowed)
			}
		}
		for _, rejected := range []string{"image/gif", "image/svg+xml", "image/bmp", "application/octet-stream", "video/mp4"} {
			if validMedia(kind, rejected) {
				t.Errorf("validMedia(%q, %q) = true, want false", kind, rejected)
			}
		}
	}
	for _, allowed := range []string{"video/mp4", "video/webm"} {
		if !validMedia("video", allowed) {
			t.Errorf("validMedia(video, %q) = false, want true", allowed)
		}
	}
	if validMedia("video", "image/gif") || validMedia("video", "image/png") {
		t.Error("validMedia(video, image/*) should be false")
	}
}

func TestThumbnailMediaKindMapsVariantsCorrectly(t *testing.T) {
	t.Parallel()
	cases := []struct {
		variant  string
		wantKind string
		wantOK   bool
	}{
		{model.CoverSmallThumbnailVariant, "cover", true},
		{model.CoverDisplayVariant, "cover", true},
		{model.ScreenshotDisplayVariant, "screenshot", true},
		{"cover-opt", "", false},
		{"unknown", "", false},
	}
	for _, tc := range cases {
		kind, ok := model.ThumbnailMediaKind(tc.variant)
		if kind != tc.wantKind || ok != tc.wantOK {
			t.Errorf("ThumbnailMediaKind(%q) = (%q, %v), want (%q, %v)", tc.variant, kind, ok, tc.wantKind, tc.wantOK)
		}
	}
}
