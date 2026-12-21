package model

import "strings"

const (
	CoverSmallThumbnailVariant = "cover-sm"
	CoverOptimizedVariant      = "cover-opt"
)

// ValidThumbnailVariant reports whether variant is a managed derived cover cache variant.
func ValidThumbnailVariant(variant string) bool {
	return variant == CoverSmallThumbnailVariant || variant == CoverOptimizedVariant
}

// ThumbnailStorageKey builds the deterministic managed-cache path for a derived cover cache file.
func ThumbnailStorageKey(variant, sha256 string) (string, error) {
	if !ValidThumbnailVariant(variant) || !Hash(sha256) {
		return "", ErrInvalid
	}
	return "thumbnails/" + variant + "/" + sha256[:2] + "/" + sha256 + ".webp", nil
}

// ParseThumbnailStorageKey parses and validates a managed cover-cache key.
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
