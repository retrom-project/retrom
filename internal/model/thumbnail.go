package model

import "strings"

const CoverSmallThumbnailVariant = "cover-sm"

// ThumbnailStorageKey builds the deterministic managed-cache path for a derived cover thumbnail.
func ThumbnailStorageKey(variant, sha256 string) (string, error) {
	if variant != CoverSmallThumbnailVariant || !Hash(sha256) {
		return "", ErrInvalid
	}
	return "thumbnails/" + variant + "/" + sha256[:2] + "/" + sha256 + ".webp", nil
}

// ParseThumbnailStorageKey parses and validates a managed cover-thumbnail cache key.
func ParseThumbnailStorageKey(key string) (string, string, bool) {
	parts := strings.Split(key, "/")
	if len(parts) != 4 || parts[0] != "thumbnails" || parts[1] != CoverSmallThumbnailVariant {
		return "", "", false
	}
	digest, ok := strings.CutSuffix(parts[3], ".webp")
	if !ok || !Hash(digest) || parts[2] != digest[:2] {
		return "", "", false
	}
	return parts[1], digest, true
}
