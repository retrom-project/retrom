package thumbnail_test

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"net/http"
	"testing"

	"github.com/deepteams/webp"

	"retrom/internal/format/thumbnail"
)

func makeGradientImage(w, h int, alpha uint8) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			img.SetNRGBA(x, y, color.NRGBA{
				R: uint8((x * 255) / max(1, w-1)),
				G: uint8((y * 255) / max(1, h-1)),
				B: 180,
				A: alpha,
			})
		}
	}
	return img
}

func encodeTestGIF(t *testing.T, img image.Image) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := gif.Encode(&buf, img, nil); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func encodeTestPNG(t *testing.T, img image.Image) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func encodeTestJPEG(t *testing.T, img image.Image, quality int) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: quality}); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func encodeTestWebP(t *testing.T, img image.Image, quality float32) []byte {
	t.Helper()
	opts := webp.DefaultOptions()
	opts.Quality = quality
	var buf bytes.Buffer
	if err := webp.Encode(&buf, img, opts); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestRenderCoverSmallScalesPNGJPEGAndWebPAndRejectsGIF(t *testing.T) {
	t.Parallel()
	srcImg := makeGradientImage(500, 700, 180)
	cases := []struct {
		name string
		raw  []byte
	}{
		{"png-with-alpha", encodeTestPNG(t, srcImg)},
		{"jpeg", encodeTestJPEG(t, srcImg, 90)},
		{"webp", encodeTestWebP(t, srcImg, 85)},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			out, err := thumbnail.RenderCoverSmall(bytes.NewReader(tc.raw))
			if err != nil {
				t.Fatalf("render failed: %v", err)
			}
			if gotType := http.DetectContentType(out); gotType != "image/webp" {
				t.Fatalf("got content-type=%s want image/webp", gotType)
			}
			cfg, err := webp.DecodeConfig(bytes.NewReader(out))
			if err != nil {
				t.Fatalf("decode webp output: %v", err)
			}
			if cfg.Width != thumbnail.CoverSmallMaxWidth || cfg.Height != thumbnail.CoverSmallMaxHeight {
				t.Fatalf("got %dx%d, want %dx%d", cfg.Width, cfg.Height, thumbnail.CoverSmallMaxWidth, thumbnail.CoverSmallMaxHeight)
			}
		})
	}
	if _, err := thumbnail.RenderCoverSmall(bytes.NewReader(encodeTestGIF(t, srcImg))); !errors.Is(err, thumbnail.ErrUnsupportedFormat) {
		t.Fatalf("gif cover-sm err=%v, want ErrUnsupportedFormat", err)
	}
}

func TestRenderCoverSmallDoesNotUpscaleSmallImage(t *testing.T) {
	t.Parallel()
	raw := encodeTestPNG(t, makeGradientImage(60, 84, 255))
	out, err := thumbnail.RenderCoverSmall(bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("render failed: %v", err)
	}
	cfg, err := webp.DecodeConfig(bytes.NewReader(out))
	if err != nil {
		t.Fatalf("decode webp output: %v", err)
	}
	if cfg.Width != 60 || cfg.Height != 84 {
		t.Fatalf("got %dx%d, want 60x84", cfg.Width, cfg.Height)
	}
}

func TestRenderCoverSmallRejectsNonImage(t *testing.T) {
	t.Parallel()
	_, err := thumbnail.RenderCoverSmall(bytes.NewReader([]byte("plain text not an image")))
	if !errors.Is(err, thumbnail.ErrUnsupportedFormat) {
		t.Fatalf("got err=%v, want ErrUnsupportedFormat", err)
	}
}

func makeTexturedAlphaImage(w, h int) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	state := uint32(0x12345678)
	for y := range h {
		for x := range w {
			state = state*1664525 + 1013904223
			noise := uint8((state >> 24) & 0x3f)
			alpha := uint8(255)
			if x < w/8 && y < h/8 {
				alpha = 0
			} else if y >= h/8 && y < h/4 {
				alpha = 128
			}
			img.SetNRGBA(x, y, color.NRGBA{
				R: uint8((x*200)/max(1, w-1)) + noise/2,
				G: uint8((y*180)/max(1, h-1)) + noise/2,
				B: 120 + noise,
				A: alpha,
			})
		}
	}
	return img
}

func TestRenderCoverDisplayScalesPNGAndPreservesAlpha(t *testing.T) {
	t.Parallel()
	raw := encodeTestPNG(t, makeTexturedAlphaImage(1080, 1512))
	out, err := thumbnail.RenderCoverDisplay(bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("render cover display: %v", err)
	}
	if http.DetectContentType(out) != "image/webp" {
		t.Fatalf("got content-type=%s want image/webp", http.DetectContentType(out))
	}
	decoded, err := webp.Decode(bytes.NewReader(out))
	if err != nil {
		t.Fatal(err)
	}
	if decoded.Bounds().Dx() != thumbnail.CoverDisplayMaxWidth ||
		decoded.Bounds().Dy() != thumbnail.CoverDisplayMaxHeight {
		t.Fatalf("got %dx%d want %dx%d", decoded.Bounds().Dx(), decoded.Bounds().Dy(),
			thumbnail.CoverDisplayMaxWidth, thumbnail.CoverDisplayMaxHeight)
	}
	_, _, _, cornerAlpha := decoded.At(8, 8).RGBA()
	if cornerAlpha>>8 > 16 {
		t.Fatalf("scaled transparent corner lost alpha: %d", cornerAlpha>>8)
	}
	_, _, _, bandAlpha := decoded.At(120, 180).RGBA()
	if bandAlpha>>8 < 96 || bandAlpha>>8 > 160 {
		t.Fatalf("scaled semi-transparent band alpha=%d want ~128", bandAlpha>>8)
	}
}

func TestRenderCoverDisplayTranscodesJPEGWebPAndRejectsGIF(t *testing.T) {
	t.Parallel()
	t.Run("transcodes-jpeg-and-caps-720x1008", func(t *testing.T) {
		t.Parallel()
		raw := encodeTestJPEG(t, makeGradientImage(1440, 2016, 255), 95)
		out, err := thumbnail.RenderCoverDisplay(bytes.NewReader(raw))
		if err != nil {
			t.Fatalf("render jpeg cover: %v", err)
		}
		assertWebPDimensions(t, out, 720, 1008)
	})

	t.Run("keeps-compact-webp-within-bounds-unchanged", func(t *testing.T) {
		t.Parallel()
		raw := encodeTestWebP(t, makeTexturedAlphaImage(400, 560), 30)
		out, err := thumbnail.RenderCoverDisplay(bytes.NewReader(raw))
		if err != nil {
			t.Fatalf("render small webp cover: %v", err)
		}
		if !bytes.Equal(out, raw) {
			t.Fatalf("expected original compact WebP bytes (%d) to be kept, got %d bytes", len(raw), len(out))
		}
	})

	t.Run("scales-oversized-webp", func(t *testing.T) {
		t.Parallel()
		raw := encodeTestWebP(t, makeGradientImage(1440, 2016, 255), 80)
		out, err := thumbnail.RenderCoverDisplay(bytes.NewReader(raw))
		if err != nil {
			t.Fatalf("render oversized webp cover: %v", err)
		}
		assertWebPDimensions(t, out, 720, 1008)
	})

	t.Run("rejects-gif", func(t *testing.T) {
		t.Parallel()
		raw := encodeTestGIF(t, makeGradientImage(200, 280, 255))
		if _, err := thumbnail.RenderCoverDisplay(bytes.NewReader(raw)); !errors.Is(err, thumbnail.ErrUnsupportedFormat) {
			t.Fatalf("gif cover display err=%v, want ErrUnsupportedFormat", err)
		}
	})
}

func assertWebPDimensions(t *testing.T, out []byte, wantW, wantH int) {
	t.Helper()
	if http.DetectContentType(out) != "image/webp" {
		t.Fatalf("got content-type=%s want image/webp", http.DetectContentType(out))
	}
	cfg, err := webp.DecodeConfig(bytes.NewReader(out))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Width != wantW || cfg.Height != wantH {
		t.Fatalf("got %dx%d want %dx%d", cfg.Width, cfg.Height, wantW, wantH)
	}
}

func TestRenderScreenshotDisplayTranscodesToMaxLongEdge1280(t *testing.T) {
	t.Parallel()
	t.Run("landscape-1920x1080-scales-to-1280x720", func(t *testing.T) {
		t.Parallel()
		raw := encodeTestJPEG(t, makeGradientImage(1920, 1080, 255), 92)
		out, err := thumbnail.RenderScreenshotDisplay(bytes.NewReader(raw))
		if err != nil {
			t.Fatalf("render landscape screenshot: %v", err)
		}
		if http.DetectContentType(out) != "image/webp" {
			t.Fatalf("got content-type=%s want image/webp", http.DetectContentType(out))
		}
		cfg, err := webp.DecodeConfig(bytes.NewReader(out))
		if err != nil {
			t.Fatal(err)
		}
		if cfg.Width != 1280 || cfg.Height != 720 {
			t.Fatalf("got %dx%d want 1280x720", cfg.Width, cfg.Height)
		}
	})

	t.Run("portrait-1080x1920-scales-to-720x1280", func(t *testing.T) {
		t.Parallel()
		raw := encodeTestPNG(t, makeGradientImage(1080, 1920, 255))
		out, err := thumbnail.RenderScreenshotDisplay(bytes.NewReader(raw))
		if err != nil {
			t.Fatalf("render portrait screenshot: %v", err)
		}
		cfg, err := webp.DecodeConfig(bytes.NewReader(out))
		if err != nil {
			t.Fatal(err)
		}
		if cfg.Width != 720 || cfg.Height != 1280 {
			t.Fatalf("got %dx%d want 720x1280", cfg.Width, cfg.Height)
		}
	})

	t.Run("keeps-small-compact-webp-unchanged", func(t *testing.T) {
		t.Parallel()
		raw := encodeTestWebP(t, makeTexturedAlphaImage(640, 480), 30)
		out, err := thumbnail.RenderScreenshotDisplay(bytes.NewReader(raw))
		if err != nil {
			t.Fatalf("render compact webp screenshot: %v", err)
		}
		if !bytes.Equal(out, raw) {
			t.Fatalf("expected compact WebP screenshot (%d) kept, got %d", len(raw), len(out))
		}
	})

	t.Run("rejects-gif", func(t *testing.T) {
		t.Parallel()
		raw := encodeTestGIF(t, makeGradientImage(320, 240, 255))
		if _, err := thumbnail.RenderScreenshotDisplay(bytes.NewReader(raw)); !errors.Is(err, thumbnail.ErrUnsupportedFormat) {
			t.Fatalf("gif screenshot err=%v want ErrUnsupportedFormat", err)
		}
	})
}
