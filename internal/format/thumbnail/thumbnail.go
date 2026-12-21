package thumbnail

import (
	"bytes"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/gif"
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

	// CoverOptimizedVariant identifies the full-resolution quality-95 WebP optimization for PNG covers.
	CoverOptimizedVariant = "cover-opt"
	CoverOptimizedQuality = 95

	maxSourceDimension = 16384
	maxSourcePixels    = 64 * 1024 * 1024
)

var (
	// ErrUnsupportedFormat reports media that is not a supported raster image format.
	ErrUnsupportedFormat = errors.New("unsupported thumbnail image format")
	// ErrImageTooLarge reports source dimensions that exceed safe thumbnail decode limits.
	ErrImageTooLarge = errors.New("thumbnail source dimensions exceed limit")
	// ErrOptimizationSkipped reports a cover that is not eligible for WebP optimization
	// or whose encoded WebP output is not smaller than the original source.
	ErrOptimizationSkipped = errors.New("cover does not benefit from webp optimization")
	// darkCanvas matches Retrom's dark cover frame so transparent covers blend cleanly into WebP output.
	darkCanvas = color.RGBA{R: 0x17, G: 0x1d, B: 0x30, A: 0xff}
)

// RenderCoverSmall decodes a JPEG, PNG, GIF, or WebP cover stream and renders a compact WebP thumbnail
// bounded to CoverSmallMaxWidth x CoverSmallMaxHeight while preserving aspect ratio.
func RenderCoverSmall(src io.ReadSeeker) ([]byte, error) {
	mediaType, err := sniffImageType(src)
	if err != nil {
		return nil, err
	}
	cfg, err := decodeConfig(src, mediaType)
	if err != nil {
		return nil, err
	}
	if cfg.Width <= 0 || cfg.Height <= 0 ||
		cfg.Width > maxSourceDimension || cfg.Height > maxSourceDimension ||
		int64(cfg.Width)*int64(cfg.Height) > maxSourcePixels {
		return nil, ErrImageTooLarge
	}
	img, err := decodeImage(src, mediaType)
	if err != nil {
		return nil, err
	}
	bounds := img.Bounds()
	width, height := fitWithin(bounds.Dx(), bounds.Dy(), CoverSmallMaxWidth, CoverSmallMaxHeight)
	dst := image.NewRGBA(image.Rect(0, 0, width, height))
	xdraw.Draw(dst, dst.Bounds(), &image.Uniform{C: darkCanvas}, image.Point{}, xdraw.Src)
	xdraw.CatmullRom.Scale(dst, dst.Bounds(), img, bounds, xdraw.Over, nil)

	opts := webp.DefaultOptions()
	opts.Quality = CoverSmallQuality
	opts.Method = 4
	opts.UseSharpYUV = true

	var out bytes.Buffer
	if err = webp.Encode(&out, dst, opts); err != nil {
		return nil, fmt.Errorf("encode cover thumbnail: %w", err)
	}
	return out.Bytes(), nil
}

// RenderCoverOptimized converts a PNG cover to a quality-95 WebP at its original resolution
// while preserving transparency. Non-PNG inputs and outputs that do not reduce byte size return
// ErrOptimizationSkipped so callers retain the original bytes.
func RenderCoverOptimized(src io.ReadSeeker) ([]byte, error) {
	mediaType, err := sniffImageType(src)
	if err != nil {
		return nil, err
	}
	if mediaType != "image/png" {
		return nil, ErrOptimizationSkipped
	}
	sourceSize, err := src.Seek(0, io.SeekEnd)
	if err != nil {
		return nil, fmt.Errorf("measure cover source: %w", err)
	}
	cfg, err := decodeConfig(src, mediaType)
	if err != nil {
		return nil, err
	}
	if cfg.Width <= 0 || cfg.Height <= 0 ||
		cfg.Width > maxSourceDimension || cfg.Height > maxSourceDimension ||
		int64(cfg.Width)*int64(cfg.Height) > maxSourcePixels {
		return nil, ErrImageTooLarge
	}
	img, err := decodeImage(src, mediaType)
	if err != nil {
		return nil, err
	}
	opts := webp.DefaultOptions()
	opts.Quality = CoverOptimizedQuality
	opts.Method = 4
	opts.UseSharpYUV = true

	var out bytes.Buffer
	if err = webp.Encode(&out, img, opts); err != nil {
		return nil, fmt.Errorf("encode optimized cover: %w", err)
	}
	if int64(out.Len()) >= sourceSize {
		return nil, ErrOptimizationSkipped
	}
	return out.Bytes(), nil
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
	case "image/jpeg", "image/png", "image/gif", "image/webp":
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
	case "image/gif":
		cfg, err = gif.DecodeConfig(src)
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
	case "image/gif":
		img, err = gif.Decode(src)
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
