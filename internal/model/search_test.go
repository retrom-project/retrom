package model

import (
	"encoding/json"
	"errors"
	"math"
	"strings"
	"testing"
)

func TestValidateEmbeddingProviderConfigDefaultsAndBounds(t *testing.T) {
	t.Parallel()
	valid, err := ValidateEmbeddingProviderConfig(EmbeddingProviderConfig{
		Enabled: true,
		BaseURL: "  https://api.cloudflare.com/client/v4/accounts/acct/ai/v1  ",
		APIKey:  "  cf-token-12345678  ",
		Model:   "  @cf/baai/bge-m3  ",
	})
	if err != nil {
		t.Fatalf("expected valid config, got %v", err)
	}
	wantValid := EmbeddingProviderConfig{
		Enabled:        true,
		BaseURL:        "https://api.cloudflare.com/client/v4/accounts/acct/ai/v1",
		APIKey:         "cf-token-12345678",
		Model:          "@cf/baai/bge-m3",
		Dimensions:     0,
		MaxInputRunes:  DefaultEmbeddingMaxInputRunes,
		BatchSize:      DefaultEmbeddingBatchSize,
		Concurrency:    DefaultEmbeddingConcurrency,
		QueryTimeoutMs: DefaultEmbeddingQueryTimeoutMs,
		MinSimilarity:  0.38,
	}
	if valid != wantValid {
		t.Fatalf("unexpected normalized config: got=%+v want=%+v", valid, wantValid)
	}

	// Local unauth Ollama URL with empty API key is valid.
	localCfg, err := ValidateEmbeddingProviderConfig(EmbeddingProviderConfig{
		Enabled:    true,
		BaseURL:    "http://192.168.50.162:11434/v1",
		Model:      "bge-m3",
		Dimensions: 1024,
	})
	if err != nil || localCfg.Dimensions != 1024 {
		t.Fatalf("local config failed: cfg=%+v err=%v", localCfg, err)
	}

	base := EmbeddingProviderConfig{
		Enabled:        true,
		BaseURL:        "https://example.com/v1",
		Model:          "bge-m3",
		MaxInputRunes:  1400,
		BatchSize:      32,
		Concurrency:    2,
		QueryTimeoutMs: 3000,
		MinSimilarity:  0.35,
	}
	badCases := map[string]func(*EmbeddingProviderConfig){
		"empty_url":          func(c *EmbeddingProviderConfig) { c.BaseURL = "" },
		"bad_scheme":         func(c *EmbeddingProviderConfig) { c.BaseURL = "ftp://example.com/v1" },
		"missing_host":       func(c *EmbeddingProviderConfig) { c.BaseURL = "https:///v1" },
		"empty_model":        func(c *EmbeddingProviderConfig) { c.Model = "   " },
		"dim_too_low":        func(c *EmbeddingProviderConfig) { c.Dimensions = 64 },
		"dim_too_high":       func(c *EmbeddingProviderConfig) { c.Dimensions = 4096 },
		"dim_negative":       func(c *EmbeddingProviderConfig) { c.Dimensions = -1 },
		"runes_too_low":      func(c *EmbeddingProviderConfig) { c.MaxInputRunes = 199 },
		"runes_too_high":     func(c *EmbeddingProviderConfig) { c.MaxInputRunes = 6001 },
		"batch_too_high":     func(c *EmbeddingProviderConfig) { c.BatchSize = 101 },
		"batch_negative":     func(c *EmbeddingProviderConfig) { c.BatchSize = -1 },
		"concurrency_high":   func(c *EmbeddingProviderConfig) { c.Concurrency = 5 },
		"timeout_too_low":    func(c *EmbeddingProviderConfig) { c.QueryTimeoutMs = 499 },
		"timeout_too_high":   func(c *EmbeddingProviderConfig) { c.QueryTimeoutMs = 15001 },
		"similarity_too_low": func(c *EmbeddingProviderConfig) { c.MinSimilarity = 0.05 },
		"similarity_high":    func(c *EmbeddingProviderConfig) { c.MinSimilarity = 0.95 },
		"similarity_nan":     func(c *EmbeddingProviderConfig) { c.MinSimilarity = math.NaN() },
	}
	for name, mutate := range badCases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			cfg := base
			mutate(&cfg)
			if _, err := ValidateEmbeddingProviderConfig(cfg); !errors.Is(err, ErrInvalid) {
				t.Fatalf("case %s: err = %v, want ErrInvalid", name, err)
			}
		})
	}
}

func TestEmbeddingConfigRedactedViewHidesRawAPIKey(t *testing.T) {
	t.Parallel()
	cfg := EmbeddingProviderConfig{
		Enabled:        true,
		BaseURL:        "https://api.example.com/v1",
		APIKey:         "sk-super-secret-value-9999",
		Model:          "@cf/baai/bge-m3",
		MaxInputRunes:  1400,
		BatchSize:      32,
		Concurrency:    2,
		QueryTimeoutMs: 3000,
		MinSimilarity:  0.35,
	}
	view := cfg.RedactedView()
	if !view.HasAPIKey || view.APIKeyMasked != "sk-s****9999" {
		t.Fatalf("unexpected redacted view: %+v", view)
	}
	encoded, err := json.Marshal(view)
	if err != nil {
		t.Fatalf("marshal view: %v", err)
	}
	if strings.Contains(string(encoded), "super-secret") || strings.Contains(string(encoded), `"apiKey"`) {
		t.Fatalf("raw apiKey leaked into JSON: %s", encoded)
	}

	shortView := EmbeddingProviderConfig{APIKey: "short"}.RedactedView()
	if !shortView.HasAPIKey || shortView.APIKeyMasked != "****" {
		t.Fatalf("short key mask failed: %+v", shortView)
	}
	emptyView := EmbeddingProviderConfig{}.RedactedView()
	if emptyView.HasAPIKey || emptyView.APIKeyMasked != "" {
		t.Fatalf("empty key mask failed: %+v", emptyView)
	}
}

func TestPageSearchMetaOmitEmptyAndSearchModelsJSON(t *testing.T) {
	t.Parallel()
	plainPage := Page[Game]{Items: []Game{}, Total: 0, Offset: 0, Limit: 24}
	plainJSON, err := json.Marshal(plainPage)
	if err != nil {
		t.Fatalf("marshal plain page: %v", err)
	}
	if strings.Contains(string(plainJSON), "searchMeta") {
		t.Fatalf("expected searchMeta omitted when nil: %s", plainJSON)
	}

	searchPage := Page[Game]{
		Items: []Game{},
		Total: 1,
		Limit: 24,
		SearchMeta: &SearchMeta{
			RequestedMode: SearchModeHybrid,
			EffectiveMode: SearchModeLexical,
			Degraded:      true,
			TookMs:        12,
		},
	}
	searchJSON, err := json.Marshal(searchPage)
	if err != nil {
		t.Fatalf("marshal search page: %v", err)
	}
	for _, key := range []string{`"searchMeta"`, `"requestedMode":"hybrid"`, `"effectiveMode":"lexical"`, `"degraded":true`, `"tookMs":12`} {
		if !strings.Contains(string(searchJSON), key) {
			t.Fatalf("missing %s in %s", key, searchJSON)
		}
	}

	if KVSearchEmbeddingConfig.Key != "search.embedding_config" || KVSearchEmbeddingControl.Key != "search.embedding_control" {
		t.Fatalf("unexpected KV specs: %q / %q", KVSearchEmbeddingConfig.Key, KVSearchEmbeddingControl.Key)
	}
}

func TestValidateSearchFilterTagIDsAndDebugRequest(t *testing.T) {
	t.Parallel()
	id1 := "11111111-1111-4111-8111-111111111111"
	id2 := "22222222-2222-4222-8222-222222222222"
	id3 := "33333333-3333-4333-8333-333333333333"
	id4 := "44444444-4444-4444-8444-444444444444"
	id5 := "55555555-5555-4555-8555-555555555555"
	id6 := "66666666-6666-4666-8666-666666666666"

	if err := ValidateSearchFilterTagIDs([]string{id1, id2, id3, id4, id5}); err != nil {
		t.Fatalf("5 valid tags rejected: %v", err)
	}
	if err := ValidateSearchFilterTagIDs([]string{id1, id2, id3, id4, id5, id6}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("6 tags should fail: %v", err)
	}
	if err := ValidateSearchFilterTagIDs([]string{id1, id1}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("duplicate tags should fail: %v", err)
	}

	debugReq, err := ValidateSearchDebugRequest(SearchDebugRequest{
		Query:         "  合金弹头  ",
		TagIDs:        []string{id1},
		ExcludeTagIDs: []string{id2},
	})
	if err != nil || debugReq.Query != "合金弹头" || debugReq.Limit != DefaultDebugLimit {
		t.Fatalf("debug req validation failed: req=%+v err=%v", debugReq, err)
	}
	var decodedDebug SearchDebugRequest
	if err := json.Unmarshal([]byte(`{"q":"合金弹头","platformInstanceId":null,"limit":5}`), &decodedDebug); err != nil {
		t.Fatalf("unmarshal nullable platformInstanceId: %v", err)
	}
	if validated, err := ValidateSearchDebugRequest(decodedDebug); err != nil || validated.PlatformInstanceID != "" || validated.Limit != 5 {
		t.Fatalf("validated nullable platformInstanceId failed: %+v err=%v", validated, err)
	}

	if _, err := ValidateSearchDebugRequest(SearchDebugRequest{Query: " ", Limit: 10}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("blank debug query should fail: %v", err)
	}
	if _, err := ValidateSearchDebugRequest(SearchDebugRequest{Query: "ok", Limit: 21}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("debug limit > 20 should fail: %v", err)
	}
}
