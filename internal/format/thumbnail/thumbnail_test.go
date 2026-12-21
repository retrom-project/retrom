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

func TestRenderCoverSmallScalesPNGJPEGWebPAndGIFToWebP(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name   string
		encode func(img image.Image) []byte
	}{
		{
			name: "png-with-alpha",
			encode: func(img image.Image) []byte {
				var buf bytes.Buffer
				if err := png.Encode(&buf, img); err != nil {
					t.Fatal(err)
				}
				return buf.Bytes()
			},
		},
		{
			name: "jpeg",
			encode: func(img image.Image) []byte {
				var buf bytes.Buffer
				if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 90}); err != nil {
					t.Fatal(err)
				}
				return buf.Bytes()
			},
		},
		{
			name: "webp",
			encode: func(img image.Image) []byte {
				var buf bytes.Buffer
				if err := webp.Encode(&buf, img, &webp.Options{Quality: 85}); err != nil {
					t.Fatal(err)
				}
				return buf.Bytes()
			},
		},
		{
			name: "gif",
			encode: func(img image.Image) []byte {
				var buf bytes.Buffer
				if err := gif.Encode(&buf, img, nil); err != nil {
					t.Fatal(err)
				}
				return buf.Bytes()
			},
		},
	}

	srcImg := makeGradientImage(500, 700, 180)
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			raw := tc.encode(srcImg)
			out, err := thumbnail.RenderCoverSmall(bytes.NewReader(raw))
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
}

func TestRenderCoverSmallDoesNotUpscaleSmallImage(t *testing.T) {
	t.Parallel()
	var buf bytes.Buffer
	if err := png.Encode(&buf, makeGradientImage(60, 84, 255)); err != nil {
		t.Fatal(err)
	}
	out, err := thumbnail.RenderCoverSmall(bytes.NewReader(buf.Bytes()))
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
			if x < 16 && y < 16 {
				alpha = 0
			} else if y >= 16 && y < 32 {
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

func TestRenderCoverOptimizedPreservesResolutionAndAlphaAndShrinksPNG(t *testing.T) {
	t.Parallel()
	srcImg := makeTexturedAlphaImage(320, 448)
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, srcImg); err != nil {
		t.Fatal(err)
	}
	out, err := thumbnail.RenderCoverOptimized(bytes.NewReader(pngBuf.Bytes()))
	if err != nil {
		t.Fatalf("optimize failed: %v", err)
	}
	if gotType := http.DetectContentType(out); gotType != "image/webp" {
		t.Fatalf("got content-type=%s want image/webp", gotType)
	}
	if len(out) >= pngBuf.Len() {
		t.Fatalf("optimized webp (%d) did not shrink png (%d)", len(out), pngBuf.Len())
	}
	decoded, err := webp.Decode(bytes.NewReader(out))
	if err != nil {
		t.Fatalf("decode optimized webp: %v", err)
	}
	if decoded.Bounds().Dx() != 320 || decoded.Bounds().Dy() != 448 {
		t.Fatalf("got %dx%d, want 320x448", decoded.Bounds().Dx(), decoded.Bounds().Dy())
	}
	_, _, _, cornerAlpha := decoded.At(4, 4).RGBA()
	if cornerAlpha>>8 > 16 {
		t.Fatalf("transparent corner lost alpha: %d", cornerAlpha>>8)
	}
	_, _, _, bandAlpha := decoded.At(40, 24).RGBA()
	if bandAlpha>>8 < 96 || bandAlpha>>8 > 160 {
		t.Fatalf("semi-transparent band alpha=%d, want ~128", bandAlpha>>8)
	}
}

func TestRenderCoverOptimizedSkipsNonPNGAndUnshrinkablePNG(t *testing.T) {
	t.Parallel()
	srcImg := makeTexturedAlphaImage(128, 128)
	var jpgBuf, webpBuf, gifBuf bytes.Buffer
	if err := jpeg.Encode(&jpgBuf, srcImg, &jpeg.Options{Quality: 85}); err != nil {
		t.Fatal(err)
	}
	if err := webp.Encode(&webpBuf, srcImg, &webp.Options{Quality: 85}); err != nil {
		t.Fatal(err)
	}
	if err := gif.Encode(&gifBuf, srcImg, nil); err != nil {
		t.Fatal(err)
	}
	for name, raw := range map[string][]byte{
		"jpeg": jpgBuf.Bytes(),
		"webp": webpBuf.Bytes(),
		"gif":  gifBuf.Bytes(),
	} {
		if _, err := thumbnail.RenderCoverOptimized(bytes.NewReader(raw)); !errors.Is(err, thumbnail.ErrOptimizationSkipped) {
			t.Fatalf("%s: got err=%v, want ErrOptimizationSkipped", name, err)
		}
	}
	tiny := image.NewRGBA(image.Rect(0, 0, 4, 4))
	var tinyPNG bytes.Buffer
	if err := png.Encode(&tinyPNG, tiny); err != nil {
		t.Fatal(err)
	}
	if _, err := thumbnail.RenderCoverOptimized(bytes.NewReader(tinyPNG.Bytes())); !errors.Is(err, thumbnail.ErrOptimizationSkipped) {
		t.Fatalf("tiny png: got err=%v, want ErrOptimizationSkipped", err)
	}
}
