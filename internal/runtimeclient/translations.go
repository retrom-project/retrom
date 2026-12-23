package runtimeclient

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"

	"retrom/internal/model"
)

type (
	TranslationInput struct {
		LogicalKey string `json:"logicalKey"`
		SizeBytes  int64  `json:"sizeBytes"`
		SHA256     string `json:"sha256"`
	}
	ExtractTextStats struct {
		Files    int64 `json:"files"`
		Entries  int64 `json:"entries"`
		Speakers int64 `json:"speakers"`
	}
	ExtractTextResult struct {
		Format           string           `json:"format"`
		Engine           string           `json:"engine"`
		SourceDigest     string           `json:"sourceDigest"`
		ExtractorVersion int64            `json:"extractorVersion"`
		SizeBytes        int64            `json:"sizeBytes"`
		SHA256           string           `json:"sha256"`
		Stats            ExtractTextStats `json:"stats"`
	}
	ValidateTranslationResult struct {
		Format       string                            `json:"format"`
		Engine       string                            `json:"engine"`
		SourceDigest string                            `json:"sourceDigest"`
		SizeBytes    int64                             `json:"sizeBytes"`
		SHA256       string                            `json:"sha256"`
		Report       model.TranslationValidationReport `json:"report"`
		Issues       []model.TranslationIssue          `json:"issues"`
	}
	ExportTranslationResult struct {
		SizeBytes         int64            `json:"sizeBytes"`
		SHA256            string           `json:"sha256"`
		Stats             ExtractTextStats `json:"stats"`
		IssueCount        int64            `json:"issueCount"`
		UntranslatedCount int64            `json:"untranslatedCount"`
		Scope             string           `json:"scope"`
		Tokenized         bool             `json:"tokenized"`
	}
)

// TranslationTarget reports whether a platform/core/content binding supports managed text translations.
func (c *Client) TranslationTarget(platformID, coreID, contentKind string) (string, bool) {
	for _, binding := range c.Bindings {
		if binding.CoreID != coreID || !slices.Contains(binding.PlatformIDs, platformID) {
			continue
		}
		if contentKind != "" && !slices.Contains(binding.ContentKinds, contentKind) {
			continue
		}
		if c.targetAcceptsTranslation(binding.ProviderID, binding.TargetID) {
			return binding.TargetID, true
		}
	}
	return "", false
}

func (c *Client) targetAcceptsTranslation(providerID, targetID string) bool {
	for _, raw := range c.Catalog.Providers {
		var provider struct {
			ProviderID string `json:"providerId"`
			Targets    []struct {
				ID     string `json:"id"`
				Inputs []struct {
					Role string `json:"role"`
					Kind string `json:"kind"`
				} `json:"inputs"`
			} `json:"targets"`
		}
		if json.Unmarshal(raw, &provider) != nil || provider.ProviderID != providerID {
			continue
		}
		for _, target := range provider.Targets {
			if target.ID != targetID {
				continue
			}
			for _, input := range target.Inputs {
				if input.Role == "translation" && input.Kind == "ROM_BLOB" {
					return true
				}
			}
		}
	}
	return false
}

func (c *Client) ExtractText(ctx context.Context, platformID, coreID string, config json.RawMessage,
	files []model.ContentFile, outputPath string,
) (ExtractTextResult, error) {
	locators := make(map[string]Locator, len(files))
	if c.Locate != nil {
		for _, file := range files {
			absolute, err := c.Locate(file.StorageKey)
			if err != nil {
				return ExtractTextResult{}, fmt.Errorf("extract text locator: %w", err)
			}
			locators[file.LogicalKey] = Locator{Path: absolute, Offset: file.Offset, SizeBytes: file.SizeBytes}
		}
	}
	var result ExtractTextResult
	err := c.Call(ctx, "extract-text", map[string]any{
		"platformId": platformID,
		"coreId":     coreID,
		"config":     config,
		"files":      Files(files),
		"locators":   locators,
		"outputPath": outputPath,
	}, &result)
	return result, err
}

func (c *Client) ValidateTranslation(ctx context.Context, sourcePath, uploadPath, outputPath string,
) (ValidateTranslationResult, error) {
	var result ValidateTranslationResult
	err := c.Call(ctx, "validate-translation", map[string]any{
		"sourcePath": sourcePath,
		"uploadPath": uploadPath,
		"outputPath": outputPath,
	}, &result)
	return result, err
}

func (c *Client) PatchTranslation(ctx context.Context, sourcePath, basePath, uploadPath, outputPath string,
	existingIssues []model.TranslationIssue,
) (ValidateTranslationResult, error) {
	var result ValidateTranslationResult
	err := c.Call(ctx, "validate-translation", map[string]any{
		"sourcePath":     sourcePath,
		"basePath":       basePath,
		"uploadPath":     uploadPath,
		"outputPath":     outputPath,
		"existingIssues": existingIssues,
	}, &result)
	return result, err
}

func (c *Client) ApplyTranslationInlineEdits(ctx context.Context, sourcePath, basePath, outputPath string,
	existingIssues []model.TranslationIssue, edits []model.TranslationInlineEdit,
) (ValidateTranslationResult, error) {
	var result ValidateTranslationResult
	err := c.Call(ctx, "validate-translation", map[string]any{
		"sourcePath":     sourcePath,
		"basePath":       basePath,
		"outputPath":     outputPath,
		"existingIssues": existingIssues,
		"inlineEdits":    edits,
	}, &result)
	return result, err
}

func (c *Client) ExportTranslationSource(ctx context.Context, sourcePath, outputPath string, tokenized bool,
) (ExportTranslationResult, error) {
	var result ExportTranslationResult
	err := c.Call(ctx, "export-translation-source", map[string]any{
		"sourcePath": sourcePath,
		"outputPath": outputPath,
		"tokenized":  tokenized,
	}, &result)
	return result, err
}

func (c *Client) ExportTranslationDelta(ctx context.Context, sourcePath, translationPath, outputPath string,
	existingIssues []model.TranslationIssue, scope string, tokenized bool,
) (ExportTranslationResult, error) {
	var result ExportTranslationResult
	err := c.Call(ctx, "export-translation-delta", map[string]any{
		"sourcePath":      sourcePath,
		"translationPath": translationPath,
		"outputPath":      outputPath,
		"existingIssues":  existingIssues,
		"scope":           scope,
		"tokenized":       tokenized,
	}, &result)
	return result, err
}
