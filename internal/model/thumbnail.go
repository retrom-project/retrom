package model

import "strings"

const (
	CoverSmallThumbnailVariant = "cover-sm"
	CoverDisplayVariant        = "cover-lg"
	ScreenshotDisplayVariant   = "screen-lg"
)

// ThumbnailMediaKind maps a derived media cache variant to its owning game_media_tab kind.
func ThumbnailMediaKind(variant string) (string, bool) {
	switch variant {
	case CoverSmallThumbnailVariant, CoverDisplayVariant:
		return "cover", true
	case ScreenshotDisplayVariant:
		return "screenshot", true
	default:
		return "", false
	}
}

// ValidThumbnailVariant reports whether variant is a managed derived media cache variant.
func ValidThumbnailVariant(variant string) bool {
	_, ok := ThumbnailMediaKind(variant)
	return ok
}

// ThumbnailStorageKey builds the deterministic managed-cache path for a derived media cache file.
func ThumbnailStorageKey(variant, sha256 string) (string, error) {
	if !ValidThumbnailVariant(variant) || !Hash(sha256) {
		return "", ErrInvalid
	}
	return "thumbnails/" + variant + "/" + sha256[:2] + "/" + sha256 + ".webp", nil
}

// ParseThumbnailStorageKey parses and validates a managed derived media cache key.
func ParseThumbnailStorageKey(key string) (string, string, bool) {
	parts := strings.Split(key, "/")
	if len(parts) != 4 || parts[0] != "thumbnails" || !ValidThumbnailVariant(parts[1]) {
		return "", "", false
	}
	digest, ok := strings.CutSuffix(parts[3], ".webp")
	if !ok || !Hash(digest) || parts[2] != digest[:2] {
		return "", "", false
	}
	return parts[1], digest, true
}
