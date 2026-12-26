package runtimeclient

import (
	"context"
	"encoding/json"
	"slices"

	"retrom/internal/model"
)

type (
	TranslationInput struct {
		LogicalKey string `json:"logicalKey"`
		SizeBytes  int64  `json:"sizeBytes"`
		SHA256     string `json:"sha256"`
	}
	TranslationStats struct {
		Files    int64 `json:"files"`
		Entries  int64 `json:"entries"`
		Speakers int64 `json:"speakers"`
	}
	CompiledTranslationResult struct {
		Format    string `json:"format"`
		SizeBytes int64  `json:"sizeBytes"`
		SHA256    string `json:"sha256"`
	}
	ValidateTranslationPackResult struct {
		Format    string                            `json:"format"`
		Engine    string                            `json:"engine"`
		SizeBytes int64                             `json:"sizeBytes"`
		SHA256    string                            `json:"sha256"`
		Stats     TranslationStats                  `json:"stats"`
		Report    model.TranslationValidationReport `json:"report"`
		Runtime   *CompiledTranslationResult        `json:"runtime,omitempty"`
	}
)

// TranslationTarget reports whether a platform/core/content binding supports managed text translations.
func (c *Client) TranslationTarget(platformID, coreID, contentKind, contentEngine string) (string, bool) {
	if c == nil {
		return "", false
	}
	for _, binding := range c.Bindings {
		if binding.CoreID != coreID || !slices.Contains(binding.PlatformIDs, platformID) {
			continue
		}
		if contentKind != "" && !slices.Contains(binding.ContentKinds, contentKind) {
			continue
		}
		if binding.Engine != "" && (contentKind != "RPG_MAKER_PROJECT" || binding.Engine != contentEngine) {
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

func (c *Client) ValidateTranslationPack(
	ctx context.Context, engine, uploadPath, outputPath, runtimeOutputPath string,
) (ValidateTranslationPackResult, error) {
	input := map[string]any{
		"engine":     engine,
		"uploadPath": uploadPath,
		"outputPath": outputPath,
	}
	if runtimeOutputPath != "" {
		input["runtimeOutputPath"] = runtimeOutputPath
	}
	var out ValidateTranslationPackResult
	err := c.Call(ctx, "validate-translation-pack", input, &out)
	return out, err
}

func (c *Client) CompileTranslationHook(
	ctx context.Context, inputPath, outputPath string,
) (CompiledTranslationResult, error) {
	var out CompiledTranslationResult
	err := c.Call(ctx, "compile-translation-hook", map[string]any{
		"inputPath":  inputPath,
		"outputPath": outputPath,
	}, &out)
	return out, err
}
