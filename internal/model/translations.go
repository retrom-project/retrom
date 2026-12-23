package model

import (
	"encoding/json"
	"strings"
	"unicode/utf8"
)

const MaximumTranslationBytes int64 = 64 * 1024 * 1024

type (
	TranslationSource struct {
		ID               string `json:"id"`
		GameID           string `json:"gameId"`
		ContentHash      string `json:"contentHash"`
		CoreID           string `json:"coreId"`
		Engine           string `json:"engine"`
		ExtractorVersion int64  `json:"extractorVersion"`
		StorageKey       string `json:"-"`
		SizeBytes        int64  `json:"sizeBytes"`
		SHA256           string `json:"sha256"`
		FileCount        int64  `json:"fileCount"`
		EntryCount       int64  `json:"entryCount"`
		SpeakerCount     int64  `json:"speakerCount"`
		CreatedAtMs      int64  `json:"createdAtMs"`
		UpdatedAtMs      int64  `json:"updatedAtMs"`
	}
	GameTranslation struct {
		ID                  string          `json:"id"`
		GameID              string          `json:"gameId"`
		CoreID              string          `json:"coreId"`
		Engine              string          `json:"engine"`
		SourceDigest        string          `json:"sourceDigest"`
		Name                string          `json:"name"`
		Language            string          `json:"language"`
		StorageKey          string          `json:"-"`
		SizeBytes           int64           `json:"sizeBytes"`
		SHA256              string          `json:"sha256"`
		TotalEntries        int64           `json:"totalEntries"`
		TranslatedEntries   int64           `json:"translatedEntries"`
		UntranslatedEntries int64           `json:"untranslatedEntries"`
		AutoFixedEntries    int64           `json:"autoFixedEntries"`
		TotalSpeakers       int64           `json:"totalSpeakers"`
		TranslatedSpeakers  int64           `json:"translatedSpeakers"`
		WarningCount        int64           `json:"warningCount"`
		IssueCount          int64           `json:"issueCount"`
		IssuesJSON          json.RawMessage `json:"-"`
		Enabled             bool            `json:"enabled"`
		Stale               bool            `json:"stale"`
		Version             int64           `json:"version"`
		CreatedByUserID     string          `json:"-"`
		CreatedAtMs         int64           `json:"createdAtMs"`
		UpdatedAtMs         int64           `json:"updatedAtMs"`
	}
	TranslationWarning struct {
		Code                string   `json:"code"`
		File                string   `json:"file"`
		ID                  string   `json:"id"`
		Message             string   `json:"message"`
		Speaker             string   `json:"speaker,omitempty"`
		Original            string   `json:"original,omitempty"`
		RejectedTranslation string   `json:"rejectedTranslation,omitempty"`
		Tags                []string `json:"tags,omitempty"`
	}
	TranslationIssue struct {
		Code                string   `json:"code"`
		File                string   `json:"file"`
		ID                  string   `json:"id"`
		Speaker             string   `json:"speaker,omitempty"`
		Original            string   `json:"original"`
		RejectedTranslation string   `json:"rejectedTranslation"`
		Tags                []string `json:"tags,omitempty"`
		Message             string   `json:"message"`
	}
	TranslationIssuesPage struct {
		Total    int64              `json:"total"`
		Page     int64              `json:"page"`
		PageSize int64              `json:"pageSize"`
		Items    []TranslationIssue `json:"items"`
	}
	TranslationInlineEdit struct {
		File        string `json:"file"`
		ID          string `json:"id"`
		Translation string `json:"translation"`
		Dismiss     bool   `json:"dismiss,omitempty"`
	}
	TranslationValidationReport struct {
		InputMode           string               `json:"inputMode"`
		TotalEntries        int64                `json:"totalEntries"`
		TranslatedEntries   int64                `json:"translatedEntries"`
		UntranslatedEntries int64                `json:"untranslatedEntries"`
		AutoFixedEntries    int64                `json:"autoFixedEntries"`
		TotalSpeakers       int64                `json:"totalSpeakers"`
		TranslatedSpeakers  int64                `json:"translatedSpeakers"`
		UnmatchedEntries    int64                `json:"unmatchedEntries"`
		HashMismatches      int64                `json:"hashMismatches"`
		WarningCount        int64                `json:"warningCount"`
		Warnings            []TranslationWarning `json:"warnings"`
	}
	GameTranslationsState struct {
		Supported           bool               `json:"supported"`
		CoreID              string             `json:"coreId"`
		Engine              string             `json:"engine"`
		HasStaticOverlay    bool               `json:"hasStaticOverlay"`
		Source              *TranslationSource `json:"source"`
		ActiveTranslationID *string            `json:"activeTranslationId"`
		Items               []GameTranslation  `json:"items"`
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
