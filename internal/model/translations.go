package model

import (
	"strings"
	"unicode/utf8"
)

const MaximumTranslationBytes int64 = 64 * 1024 * 1024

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
