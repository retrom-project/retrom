package runtimeclient

import (
	"encoding/json"
	"testing"

	"retrom/internal/model"
)

func sampleProjectionClient() *Client {
	return &Client{
		Catalog: model.Catalog{
			Platforms: []model.Platform{
				{ID: "psx", Name: "PlayStation"},
				{ID: "saturn", Name: "Sega Saturn"},
			},
			Cores: []model.Core{
				{ID: "mednafen_psx_hw", Name: "Beetle PSX HW", PlatformIDs: []string{"psx"}},
			},
			Providers: []json.RawMessage{json.RawMessage(`{"providerId":"p","targets":[{"id":"t"}]}`)},
		},
		Bindings: []Binding{
			{
				CoreID:       "mednafen_psx_hw",
				ProviderID:   "emulatorjs",
				TargetID:     "mednafen_psx_hw",
				PlatformIDs:  []string{"psx", "saturn"},
				ContentKinds: []string{"disc"},
				RemoteKeyMap: map[string]int{"south": 0},
				ControlGuide: json.RawMessage(`{
					"summary": "default guide",
					"schemes": [{"id":"kb","label":"键盘","groups":[]}],
					"byPlatform": {
						"psx": {"summary": "psx guide", "schemes": [{"id":"kb","label":"PSX","groups":[]}]}
					}
				}`),
				InputSchema: json.RawMessage(`{
					"mode": "STANDARD_PAD",
					"maxLocalPorts": 2,
					"actions": [],
					"defaults": {"ports": {}},
					"byPlatform": {
						"psx": {"mode": "STANDARD_PAD", "maxLocalPorts": 4, "actions": [], "defaults": {"ports": {}}}
					}
				}`),
			},
		},
	}
}

func TestCatalogSummaryOmitsHeavyMetadata(t *testing.T) {
	t.Parallel()
	summary := sampleProjectionClient().CatalogSummary()
	if len(summary.Platforms) != 2 || len(summary.Cores) != 1 || len(summary.Bindings) != 1 {
		t.Fatalf("unexpected summary counts: %+v", summary)
	}
	if summary.Bindings[0].RemoteKeyMap["south"] != 0 {
		t.Fatalf("missing remoteKeyMap in summary: %+v", summary.Bindings[0])
	}
	rawSummary, err := json.Marshal(summary)
	if err != nil {
		t.Fatal(err)
	}
	if jsonContainsKey(t, rawSummary, "providers") ||
		jsonContainsKey(t, rawSummary, "controlGuide") ||
		jsonContainsKey(t, rawSummary, "inputSchema") {
		t.Fatalf("summary leaked omitted fields: %s", string(rawSummary))
	}
}

func TestResolveTargetInputPlatformOverrideAndFallback(t *testing.T) {
	t.Parallel()
	client := sampleProjectionClient()
	coreName, guide, schema := client.ResolveTargetInput("mednafen_psx_hw", "mednafen_psx_hw", "PlayStation")
	if coreName != "Beetle PSX HW" {
		t.Fatalf("coreName=%q want Beetle PSX HW", coreName)
	}
	if !jsonFieldEquals(t, guide, "summary", "psx guide") {
		t.Fatalf("expected psx platform guide override, got %s", string(guide))
	}
	if jsonContainsKey(t, guide, "byPlatform") || jsonContainsKey(t, schema, "byPlatform") {
		t.Fatalf("resolved variant must strip byPlatform: guide=%s schema=%s", string(guide), string(schema))
	}
	var parsedSchema struct {
		MaxLocalPorts int `json:"maxLocalPorts"`
	}
	if err := json.Unmarshal(schema, &parsedSchema); err != nil || parsedSchema.MaxLocalPorts != 4 {
		t.Fatalf("expected psx maxLocalPorts=4, got %s (%v)", string(schema), err)
	}

	_, fallbackGuide, fallbackSchema := client.ResolveTargetInput("mednafen_psx_hw", "mednafen_psx_hw", "Sega Saturn")
	if !jsonFieldEquals(t, fallbackGuide, "summary", "default guide") {
		t.Fatalf("expected default guide fallback, got %s", string(fallbackGuide))
	}
	if jsonContainsKey(t, fallbackGuide, "byPlatform") || jsonContainsKey(t, fallbackSchema, "byPlatform") {
		t.Fatalf("fallback variant must strip byPlatform")
	}
}

func jsonContainsKey(t *testing.T, raw []byte, key string) bool {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	if _, ok := m[key]; ok {
		return true
	}
	if bindings, ok := m["bindings"].([]any); ok {
		for _, item := range bindings {
			if bm, ok := item.(map[string]any); ok {
				if _, exists := bm[key]; exists {
					return true
				}
			}
		}
	}
	return false
}

func jsonFieldEquals(t *testing.T, raw []byte, key, want string) bool {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	got, _ := m[key].(string)
	return got == want
}
