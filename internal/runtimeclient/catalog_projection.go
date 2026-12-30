package runtimeclient

import (
	"encoding/json"
	"slices"

	"retrom/internal/model"
)

// CatalogSummary returns a lightweight view of the runtime catalog omitting
// provider target declarations, BIOS manifests, control guides, and input schemas.
func (c *Client) CatalogSummary() model.CatalogSummary {
	bindings := make([]model.RuntimeBindingSummary, 0, len(c.Bindings))
	for _, b := range c.Bindings {
		summary := model.RuntimeBindingSummary{
			CoreID:       b.CoreID,
			ProviderID:   b.ProviderID,
			TargetID:     b.TargetID,
			PlatformIDs:  b.PlatformIDs,
			ContentKinds: b.ContentKinds,
			Engine:       b.Engine,
			RemoteKeyMap: b.RemoteKeyMap,
		}
		if b.ROMSetSelection != nil {
			if raw, err := json.Marshal(b.ROMSetSelection); err == nil {
				summary.ROMSetSelection = raw
			}
		}
		if b.DependencyFiles != nil {
			if raw, err := json.Marshal(b.DependencyFiles); err == nil {
				summary.DependencyFiles = raw
			}
		}
		bindings = append(bindings, summary)
	}
	platforms := c.Catalog.Platforms
	if platforms == nil {
		platforms = []model.Platform{}
	}
	cores := c.Catalog.Cores
	if cores == nil {
		cores = []model.Core{}
	}
	return model.CatalogSummary{
		Platforms: platforms,
		Cores:     cores,
		Bindings:  bindings,
	}
}

// ResolveTargetInput resolves the display core name, ControlGuideVariant, and
// InputSchemaVariant for one launched run target, matching the frontend
// resolveBindingVariant rules so the player page does not need the full catalog.
func (c *Client) ResolveTargetInput(coreID, targetID, platformName string) (string, json.RawMessage, json.RawMessage) {
	if c == nil || coreID == "" {
		return "", nil, nil
	}
	coreName := ""
	for _, core := range c.Catalog.Cores {
		if core.ID == coreID {
			coreName = core.Name
			break
		}
	}
	platformID := ""
	if platformName != "" {
		for _, platform := range c.Catalog.Platforms {
			if platform.Name == platformName {
				platformID = platform.ID
				break
			}
		}
	}
	guideBinding := selectBindingForMetadata(c.Bindings, coreID, targetID, platformID, func(b Binding) bool {
		return hasJSONValue(b.ControlGuide)
	})
	schemaBinding := selectBindingForMetadata(c.Bindings, coreID, targetID, platformID, func(b Binding) bool {
		return hasJSONValue(b.InputSchema)
	})
	var guide, schema json.RawMessage
	if guideBinding != nil {
		guide = resolvePlatformVariant(guideBinding.ControlGuide, platformID)
	}
	if schemaBinding != nil {
		schema = resolvePlatformVariant(schemaBinding.InputSchema, platformID)
	}
	return coreName, guide, schema
}

func selectBindingForMetadata(
	bindings []Binding, coreID, targetID, platformID string, hasMetadata func(Binding) bool,
) *Binding {
	candidates := make([]Binding, 0, 4)
	for _, b := range bindings {
		if b.CoreID == coreID && hasMetadata(b) {
			candidates = append(candidates, b)
		}
	}
	if len(candidates) == 0 {
		return nil
	}
	if targetID != "" {
		for i := range candidates {
			if candidates[i].TargetID == targetID {
				return &candidates[i]
			}
		}
	}
	if platformID != "" {
		for i := range candidates {
			if slices.Contains(candidates[i].PlatformIDs, platformID) {
				return &candidates[i]
			}
		}
	}
	return &candidates[0]
}

func hasJSONValue(raw json.RawMessage) bool {
	return len(raw) > 0 && string(raw) != "null"
}

func resolvePlatformVariant(raw json.RawMessage, platformID string) json.RawMessage {
	if !hasJSONValue(raw) {
		return nil
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(raw, &obj); err != nil {
		return nil
	}
	if variant := lookupPlatformVariant(obj, platformID); variant != nil {
		return variant
	}
	delete(obj, "byPlatform")
	encoded, err := json.Marshal(obj)
	if err != nil {
		return nil
	}
	return encoded
}

func lookupPlatformVariant(obj map[string]json.RawMessage, platformID string) json.RawMessage {
	if platformID == "" {
		return nil
	}
	byPlatformRaw, ok := obj["byPlatform"]
	if !ok {
		return nil
	}
	var byPlatform map[string]json.RawMessage
	if json.Unmarshal(byPlatformRaw, &byPlatform) != nil {
		return nil
	}
	if variant, exists := byPlatform[platformID]; exists && hasJSONValue(variant) {
		return variant
	}
	return nil
}
