package model

import (
	"strings"
	"unicode/utf8"
)

const (
	MaximumTranslationBytes int64 = 64 * 1024 * 1024

	TranslationTextHookVariant   = "texthook"
	TranslationTextHookBrVariant = "texthook-br"
	TranslationTextHookGzVariant = "texthook-gz"
	TranslationJSONBrVariant     = "json-br"
	TranslationJSONGzVariant     = "json-gz"
)

type (
	GameTranslation struct {
		ID                 string `json:"id"`
		GameID             string `json:"gameId"`
		CoreID             string `json:"coreId"`
		Engine             string `json:"engine"`
		Name               string `json:"name"`
		Language           string `json:"language"`
		StorageKey         string `json:"-"`
		SizeBytes          int64  `json:"sizeBytes"`
		SHA256             string `json:"sha256"`
		TotalEntries       int64  `json:"totalEntries"`
		TranslatedEntries  int64  `json:"translatedEntries"`
		TotalSpeakers      int64  `json:"totalSpeakers"`
		TranslatedSpeakers int64  `json:"translatedSpeakers"`
		WarningCount       int64  `json:"warningCount"`
		Enabled            bool   `json:"enabled"`
		Version            int64  `json:"version"`
		CreatedByUserID    string `json:"-"`
		CreatedAtMs        int64  `json:"createdAtMs"`
		UpdatedAtMs        int64  `json:"updatedAtMs"`
	}
	TranslationWarning struct {
		Code    string `json:"code"`
		File    string `json:"file"`
		ID      string `json:"id"`
		Message string `json:"message"`
	}
	TranslationValidationReport struct {
		InputMode          string               `json:"inputMode"`
		TotalEntries       int64                `json:"totalEntries"`
		TranslatedEntries  int64                `json:"translatedEntries"`
		AutoFixedEntries   int64                `json:"autoFixedEntries"`
		TotalSpeakers      int64                `json:"totalSpeakers"`
		TranslatedSpeakers int64                `json:"translatedSpeakers"`
		WarningCount       int64                `json:"warningCount"`
		Warnings           []TranslationWarning `json:"warnings"`
	}
	GameTranslationsState struct {
		Supported           bool              `json:"supported"`
		CoreID              string            `json:"coreId"`
		Engine              string            `json:"engine"`
		HasStaticOverlay    bool              `json:"hasStaticOverlay"`
		ActiveTranslationID *string           `json:"activeTranslationId"`
		Items               []GameTranslation `json:"items"`
	}
	TranslationUploadResult struct {
		Translation GameTranslation             `json:"translation"`
		Report      TranslationValidationReport `json:"report"`
	}
)

func ValidTranslationName(value string) (string, error) {
	trimmed := strings.TrimSpace(value)
	if !Text(trimmed, 80) {
		return "", ErrInvalid
	}
	return trimmed, nil
}

func ValidTranslationLanguage(value string) (string, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return "zh-Hans", nil
	}
	if !BoundedText(trimmed, 32) || utf8.RuneCountInString(trimmed) < 2 {
		return "", ErrInvalid
	}
	return trimmed, nil
}

// ValidTranslationCacheVariant reports whether variant is a managed derived translation cache variant.
func ValidTranslationCacheVariant(variant string) bool {
	_, ok := translationCacheExtension(variant)
	return ok
}

// TranslationCacheKey builds the deterministic managed-cache path for a derived translation file.
func TranslationCacheKey(variant, sourceSHA256 string) (string, error) {
	ext, ok := translationCacheExtension(variant)
	if !ok || !Hash(sourceSHA256) {
		return "", ErrInvalid
	}
	return "translations/" + variant + "/" + sourceSHA256[:2] + "/" + sourceSHA256 + ext, nil
}

// ParseTranslationCacheKey parses and validates a derived translation cache key.
func ParseTranslationCacheKey(key string) (string, string, bool) {
	parts := strings.Split(key, "/")
	if len(parts) != 4 || parts[0] != "translations" {
		return "", "", false
	}
	ext, ok := translationCacheExtension(parts[1])
	if !ok {
		return "", "", false
	}
	name := parts[3]
	if parts[1] != TranslationTextHookVariant {
		name = strings.TrimSuffix(name, ".skip")
	}
	digest, ok := strings.CutSuffix(name, ext)
	if !ok || !Hash(digest) || parts[2] != digest[:2] {
		return "", "", false
	}
	return parts[1], digest, true
}

func translationCacheExtension(variant string) (string, bool) {
	switch variant {
	case TranslationTextHookVariant:
		return ".rthk", true
	case TranslationTextHookBrVariant, TranslationJSONBrVariant:
		return ".br", true
	case TranslationTextHookGzVariant, TranslationJSONGzVariant:
		return ".gz", true
	default:
		return "", false
	}
}
