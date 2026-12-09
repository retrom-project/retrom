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
