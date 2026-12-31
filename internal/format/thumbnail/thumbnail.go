package thumbnail

import (
	"bytes"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"

	"github.com/deepteams/webp"
	xdraw "golang.org/x/image/draw"
)

const (
	// CoverSmallVariant identifies the compact 5:7 cover thumbnail used in fast-scroll previews.
	CoverSmallVariant   = "cover-sm"
	CoverSmallMaxWidth  = 120
	CoverSmallMaxHeight = 168
	CoverSmallQuality   = 82

	// CoverDisplayVariant identifies the primary WebP cover derivative served across the platform.
	CoverDisplayVariant   = "cover-lg"
	CoverDisplayMaxWidth  = 720
	CoverDisplayMaxHeight = 1008
	CoverDisplayQuality   = 90

	// ScreenshotDisplayVariant identifies the WebP derivative served for game screenshots.
	ScreenshotDisplayVariant = "screen-lg"
	ScreenshotDisplayMaxEdge = 1280
	ScreenshotDisplayQuality = 90

	maxSourceDimension = 16384
	maxSourcePixels    = 64 * 1024 * 1024
)

var (
	// ErrUnsupportedFormat reports media that is not a supported raster image format.
	ErrUnsupportedFormat = errors.New("unsupported thumbnail image format")
	// ErrImageTooLarge reports source dimensions that exceed safe thumbnail decode limits.
	ErrImageTooLarge = errors.New("thumbnail source dimensions exceed limit")
	// darkCanvas matches Retrom's dark cover frame so transparent covers blend cleanly into compact thumbnails.
	darkCanvas = color.RGBA{R: 0x17, G: 0x1d, B: 0x30, A: 0xff}
)

// RenderCoverSmall decodes a JPEG, PNG, or WebP cover stream and renders a compact WebP thumbnail
// bounded to CoverSmallMaxWidth x CoverSmallMaxHeight while preserving aspect ratio.
func RenderCoverSmall(src io.ReadSeeker) ([]byte, error) {
	img, _, _, err := loadSourceImage(src)
	if err != nil {
		return nil, err
	}
	bounds := img.Bounds()
	width, height := fitWithin(bounds.Dx(), bounds.Dy(), CoverSmallMaxWidth, CoverSmallMaxHeight)
	dst := image.NewRGBA(image.Rect(0, 0, width, height))
	xdraw.Draw(dst, dst.Bounds(), &image.Uniform{C: darkCanvas}, image.Point{}, xdraw.Src)
	xdraw.CatmullRom.Scale(dst, dst.Bounds(), img, bounds, xdraw.Over, nil)
	return encodeWebP(dst, CoverSmallQuality, "encode cover thumbnail")
}

// RenderCoverDisplay transcodes a JPEG, PNG, or WebP cover to a quality-90 WebP bounded to
// 720x1008 while preserving alpha. If the source is already WebP within 720x1008 and re-encoding
// does not shrink it, the original WebP bytes are returned verbatim.
func RenderCoverDisplay(src io.ReadSeeker) ([]byte, error) {
	return renderDisplayWebP(src, CoverDisplayMaxWidth, CoverDisplayMaxHeight, CoverDisplayQuality, "encode cover display")
}

// RenderScreenshotDisplay transcodes a JPEG, PNG, or WebP screenshot to a quality-90 WebP with
// a maximum long edge of 1280px while preserving alpha. Compact WebP inputs already within bounds
// are returned verbatim when re-encoding does not shrink them.
func RenderScreenshotDisplay(src io.ReadSeeker) ([]byte, error) {
	return renderDisplayWebP(src, ScreenshotDisplayMaxEdge, ScreenshotDisplayMaxEdge,
		ScreenshotDisplayQuality, "encode screenshot display")
}

func renderDisplayWebP(src io.ReadSeeker, maxWidth, maxHeight int, quality float32, label string) ([]byte, error) {
	img, mediaType, cfg, err := loadSourceImage(src)
	if err != nil {
		return nil, err
	}
	bounds := img.Bounds()
	width, height := fitWithin(bounds.Dx(), bounds.Dy(), maxWidth, maxHeight)

	var origWebP []byte
	if mediaType == "image/webp" && cfg.Width == width && cfg.Height == height {
		origWebP, err = readAllSource(src)
		if err != nil {
			return nil, err
		}
	}

	target := img
	if width != bounds.Dx() || height != bounds.Dy() {
		dst := image.NewNRGBA(image.Rect(0, 0, width, height))
		xdraw.CatmullRom.Scale(dst, dst.Bounds(), img, bounds, xdraw.Src, nil)
		target = dst
	}
	out, err := encodeWebP(target, quality, label)
	if err != nil {
		return nil, err
	}
	if origWebP != nil && len(out) >= len(origWebP) {
		return origWebP, nil
	}
	return out, nil
}

func loadSourceImage(src io.ReadSeeker) (image.Image, string, image.Config, error) {
	mediaType, err := sniffImageType(src)
	if err != nil {
		return nil, "", image.Config{}, err
	}
	cfg, err := decodeConfig(src, mediaType)
	if err != nil {
		return nil, "", image.Config{}, err
	}
	if cfg.Width <= 0 || cfg.Height <= 0 ||
		cfg.Width > maxSourceDimension || cfg.Height > maxSourceDimension ||
		int64(cfg.Width)*int64(cfg.Height) > maxSourcePixels {
		return nil, "", image.Config{}, ErrImageTooLarge
	}
	img, err := decodeImage(src, mediaType)
	if err != nil {
		return nil, "", image.Config{}, err
	}
	return img, mediaType, cfg, nil
}

func encodeWebP(img image.Image, quality float32, label string) ([]byte, error) {
	opts := webp.DefaultOptions()
	opts.Quality = quality
	opts.Method = 4
	opts.UseSharpYUV = true
	var out bytes.Buffer
	if err := webp.Encode(&out, img, opts); err != nil {
		return nil, fmt.Errorf("%s: %w", label, err)
	}
	return out.Bytes(), nil
}

func readAllSource(src io.ReadSeeker) ([]byte, error) {
	if _, err := src.Seek(0, io.SeekStart); err != nil {
		return nil, fmt.Errorf("seek source image: %w", err)
	}
	raw, err := io.ReadAll(src)
	if err != nil {
		return nil, fmt.Errorf("read source image: %w", err)
	}
	return raw, nil
}

func sniffImageType(src io.ReadSeeker) (string, error) {
	if _, err := src.Seek(0, io.SeekStart); err != nil {
		return "", fmt.Errorf("seek thumbnail source: %w", err)
	}
	head := make([]byte, 512)
	n, err := io.ReadFull(src, head)
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		return "", fmt.Errorf("read thumbnail header: %w", err)
	}
	mediaType := http.DetectContentType(head[:n])
	switch mediaType {
	case "image/jpeg", "image/png", "image/webp":
		return mediaType, nil
	default:
		return "", ErrUnsupportedFormat
	}
}

func decodeConfig(src io.ReadSeeker, mediaType string) (image.Config, error) {
	if _, err := src.Seek(0, io.SeekStart); err != nil {
		return image.Config{}, fmt.Errorf("seek thumbnail config: %w", err)
	}
	var (
		cfg image.Config
		err error
	)
	switch mediaType {
	case "image/jpeg":
		cfg, err = jpeg.DecodeConfig(src)
	case "image/png":
		cfg, err = png.DecodeConfig(src)
	case "image/webp":
		cfg, err = webp.DecodeConfig(src)
	default:
		return image.Config{}, ErrUnsupportedFormat
	}
	if err != nil {
		return image.Config{}, fmt.Errorf("decode thumbnail config: %w", err)
	}
	return cfg, nil
}

func decodeImage(src io.ReadSeeker, mediaType string) (image.Image, error) {
	if _, err := src.Seek(0, io.SeekStart); err != nil {
		return nil, fmt.Errorf("seek thumbnail body: %w", err)
	}
	var (
		img image.Image
		err error
	)
	switch mediaType {
	case "image/jpeg":
		img, err = jpeg.Decode(src)
	case "image/png":
		img, err = png.Decode(src)
	case "image/webp":
		img, err = webp.Decode(src)
	default:
		return nil, ErrUnsupportedFormat
	}
	if err != nil {
		return nil, fmt.Errorf("decode thumbnail image: %w", err)
	}
	return img, nil
}

func fitWithin(width, height, maxWidth, maxHeight int) (int, int) {
	if width <= maxWidth && height <= maxHeight {
		return max(1, width), max(1, height)
	}
	if int64(width)*int64(maxHeight) >= int64(height)*int64(maxWidth) {
		scaledHeight := max(1, int(int64(height)*int64(maxWidth)/int64(width)))
		return maxWidth, scaledHeight
	}
	scaledWidth := max(1, int(int64(width)*int64(maxHeight)/int64(height)))
	return scaledWidth, maxHeight
}
