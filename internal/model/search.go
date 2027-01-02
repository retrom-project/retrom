package model

import (
	"math"
	"net/url"
	"strings"
)

const (
	SearchModeLexical  = "lexical"
	SearchModeHybrid   = "hybrid"
	SearchModeSemantic = "semantic"

	SimilarSourceSemantic = "semantic"
	SimilarSourceMetadata = "metadata"

	EmbeddingEncodingF16LE = "f16le"
	EmbeddingStatusReady   = "ready"
	EmbeddingStatusFailed  = "failed"

	DefaultEmbeddingMaxInputRunes  = 1400
	MinEmbeddingMaxInputRunes      = 200
	MaxEmbeddingMaxInputRunes      = 6000
	DefaultEmbeddingBatchSize      = 32
	MinEmbeddingBatchSize          = 1
	MaxEmbeddingBatchSize          = 100
	DefaultEmbeddingConcurrency    = 2
	MinEmbeddingConcurrency        = 1
	MaxEmbeddingConcurrency        = 4
	DefaultEmbeddingQueryTimeoutMs = 3000
	MinEmbeddingQueryTimeoutMs     = 500
	MaxEmbeddingQueryTimeoutMs     = 15000
	DefaultEmbeddingMinSimilarity  = 0.35
	MinEmbeddingMinSimilarity      = 0.1
	MaxEmbeddingMinSimilarity      = 0.9
	MinEmbeddingDimensions         = 128
	MaxEmbeddingDimensions         = 3072

	MaxSearchFilterTags = 5
	DefaultSimilarLimit = 12
	MaxSimilarLimit     = 24
	DefaultDebugLimit   = 10
	MaxDebugLimit       = 20
)

type (
	// SearchMeta reports how a search query was executed and whether semantic recall degraded.
	SearchMeta struct {
		RequestedMode string `json:"requestedMode"`
		EffectiveMode string `json:"effectiveMode"`
		Degraded      bool   `json:"degraded"`
		TookMs        int64  `json:"tookMs"`
	}

	// SearchCapabilities reports non-sensitive semantic search availability for logged-in users.
	SearchCapabilities struct {
		SemanticAvailable bool  `json:"semanticAvailable"`
		IndexedCount      int64 `json:"indexedCount"`
		TotalPublished    int64 `json:"totalPublished"`
	}

	// SimilarGamesResponse is returned by GET /api/v1/games/{gameId}/similar.
	SimilarGamesResponse struct {
		Source string `json:"source"`
		Items  []Game `json:"items"`
	}

	// EmbeddingProviderConfig is persisted under app_kv_tab key "search.embedding_config".
	EmbeddingProviderConfig struct {
		Enabled        bool    `json:"enabled"`
		BaseURL        string  `json:"baseUrl"`
		APIKey         string  `json:"apiKey"`
		Model          string  `json:"model"`
		Dimensions     int     `json:"dimensions"`
		MaxInputRunes  int     `json:"maxInputRunes"`
		BatchSize      int     `json:"batchSize"`
		Concurrency    int     `json:"concurrency"`
		QueryTimeoutMs int     `json:"queryTimeoutMs"`
		MinSimilarity  float64 `json:"minSimilarity"`
	}

	// EmbeddingConfigView is the redacted representation of EmbeddingProviderConfig returned over HTTP.
	EmbeddingConfigView struct {
		Enabled        bool    `json:"enabled"`
		BaseURL        string  `json:"baseUrl"`
		HasAPIKey      bool    `json:"hasApiKey"`
		APIKeyMasked   string  `json:"apiKeyMasked"`
		Model          string  `json:"model"`
		Dimensions     int     `json:"dimensions"`
		MaxInputRunes  int     `json:"maxInputRunes"`
		BatchSize      int     `json:"batchSize"`
		Concurrency    int     `json:"concurrency"`
		QueryTimeoutMs int     `json:"queryTimeoutMs"`
		MinSimilarity  float64 `json:"minSimilarity"`
	}

	// EmbeddingControlConfig is persisted under app_kv_tab key "search.embedding_control".
	EmbeddingControlConfig struct {
		IndexingEnabled bool   `json:"indexingEnabled"`
		PausedAtMs      *int64 `json:"pausedAtMs"`
		Generation      int64  `json:"generation"`
	}

	// EmbeddingControlInput updates background vector indexing control state.
	EmbeddingControlInput struct {
		IndexingEnabled bool `json:"indexingEnabled"`
	}

	// EmbeddingStats summarizes current embedding coverage and in-memory index usage.
	EmbeddingStats struct {
		TotalPublished     int64  `json:"totalPublished"`
		ReadyCount         int64  `json:"readyCount"`
		PendingCount       int64  `json:"pendingCount"`
		StaleCount         int64  `json:"staleCount"`
		FailedCount        int64  `json:"failedCount"`
		DetectedDimensions int    `json:"detectedDimensions"`
		MemoryBytes        int64  `json:"memoryBytes"`
		LastSyncedAtMs     *int64 `json:"lastSyncedAtMs"`
		WorkerRunning      bool   `json:"workerRunning"`
	}

	// EmbeddingFailureItem describes one recent embedding failure for admin diagnostics.
	EmbeddingFailureItem struct {
		GameID        string `json:"gameId"`
		Title         string `json:"title"`
		AttemptCount  int64  `json:"attemptCount"`
		LastError     string `json:"lastError"`
		UpdatedAtMs   int64  `json:"updatedAtMs"`
		NextRetryAtMs int64  `json:"nextRetryAtMs"`
	}

	// AdminSearchStatus is the response payload for admin search configuration and index status.
	AdminSearchStatus struct {
		Configured        bool                   `json:"configured"`
		SemanticAvailable bool                   `json:"semanticAvailable"`
		Config            EmbeddingConfigView    `json:"config"`
		Control           EmbeddingControlConfig `json:"control"`
		Stats             EmbeddingStats         `json:"stats"`
		RecentFailures    []EmbeddingFailureItem `json:"recentFailures"`
	}

	// EmbeddingTestRequest tests connectivity and detects dimensions of an embedding endpoint.
	EmbeddingTestRequest struct {
		BaseURL        string `json:"baseUrl"`
		APIKey         string `json:"apiKey,omitempty"`
		Model          string `json:"model"`
		Dimensions     int    `json:"dimensions"`
		QueryTimeoutMs int    `json:"queryTimeoutMs"`
	}

	// EmbeddingTestResponse reports the outcome of an embedding connectivity probe.
	EmbeddingTestResponse struct {
		OK         bool   `json:"ok"`
		Dimensions int    `json:"dimensions"`
		LatencyMs  int64  `json:"latencyMs"`
		Error      string `json:"error,omitempty"`
	}

	// EmbeddingReindexRequest triggers incremental or forced full re-embedding.
	EmbeddingReindexRequest struct {
		Force bool `json:"force"`
	}

	// SearchDebugRequest executes side-by-side lexical, semantic, and hybrid recall in admin debug.
	SearchDebugRequest struct {
		Query              string   `json:"q"`
		PlatformInstanceID string   `json:"platformInstanceId,omitempty"`
		TagIDs             []string `json:"tagIds,omitempty"`
		ExcludeTagIDs      []string `json:"excludeTagIds,omitempty"`
		IncludeNSFW        bool     `json:"includeNsfw,omitempty"`
		Limit              int      `json:"limit,omitempty"`
	}

	// SearchDebugHit describes one ranked candidate inside a search debug recall lane.
	SearchDebugHit struct {
		GameID        string   `json:"gameId"`
		Title         string   `json:"title"`
		DirectoryName string   `json:"directoryName"`
		IsHack        bool     `json:"isHack"`
		IsNSFW        bool     `json:"isNsfw"`
		Score         float64  `json:"score"`
		LexicalScore  *float64 `json:"lexicalScore,omitempty"`
		SemanticScore *float64 `json:"semanticScore,omitempty"`
		Tags          []string `json:"tags"`
	}

	// SearchDebugResponse returns side-by-side recall comparisons for admin tuning.
	SearchDebugResponse struct {
		NormalizedQuery  string           `json:"normalizedQuery"`
		Tokens           []string         `json:"tokens"`
		LexicalTookMs    int64            `json:"lexicalTookMs"`
		SemanticTookMs   int64            `json:"semanticTookMs"`
		HybridTookMs     int64            `json:"hybridTookMs"`
		SemanticDegraded bool             `json:"semanticDegraded"`
		SemanticError    string           `json:"semanticError,omitempty"`
		Lexical          []SearchDebugHit `json:"lexical"`
		Semantic         []SearchDebugHit `json:"semantic"`
		Hybrid           []SearchDebugHit `json:"hybrid"`
	}

	// GameEmbedding represents one persisted row in game_embedding_tab.
	GameEmbedding struct {
		GameID        string
		Model         string
		Dimensions    int
		Encoding      string
		SourceHash    string
		Vector        []byte
		Status        string
		AttemptCount  int64
		NextRetryAtMs int64
		LastError     string
		CreatedAtMs   int64
		UpdatedAtMs   int64
	}
)

// DefaultEmbeddingProviderConfig returns an unconfigured EmbeddingProviderConfig populated with
// recommended defaults.
func DefaultEmbeddingProviderConfig() EmbeddingProviderConfig {
	return EmbeddingProviderConfig{
		MaxInputRunes:  DefaultEmbeddingMaxInputRunes,
		BatchSize:      DefaultEmbeddingBatchSize,
		Concurrency:    DefaultEmbeddingConcurrency,
		QueryTimeoutMs: DefaultEmbeddingQueryTimeoutMs,
		MinSimilarity:  DefaultEmbeddingMinSimilarity,
	}
}

// IsConfigured reports whether c has both a non-empty BaseURL and Model.
func (c EmbeddingProviderConfig) IsConfigured() bool {
	return strings.TrimSpace(c.BaseURL) != "" && strings.TrimSpace(c.Model) != ""
}

// RedactedView returns an HTTP-safe view of c with APIKey masked and never exposed raw.
func (c EmbeddingProviderConfig) RedactedView() EmbeddingConfigView {
	trimmedKey := strings.TrimSpace(c.APIKey)
	return EmbeddingConfigView{
		Enabled:        c.Enabled,
		BaseURL:        strings.TrimSpace(c.BaseURL),
		HasAPIKey:      trimmedKey != "",
		APIKeyMasked:   MaskAPIKey(trimmedKey),
		Model:          strings.TrimSpace(c.Model),
		Dimensions:     c.Dimensions,
		MaxInputRunes:  c.MaxInputRunes,
		BatchSize:      c.BatchSize,
		Concurrency:    c.Concurrency,
		QueryTimeoutMs: c.QueryTimeoutMs,
		MinSimilarity:  c.MinSimilarity,
	}
}

// MaskAPIKey returns an obfuscated preview of key without exposing the secret value.
func MaskAPIKey(key string) string {
	trimmed := strings.TrimSpace(key)
	if trimmed == "" {
		return ""
	}
	runes := []rune(trimmed)
	if len(runes) <= 8 {
		return "****"
	}
	return string(runes[:4]) + "****" + string(runes[len(runes)-4:])
}

// ValidSearchMode reports whether mode is one of lexical, hybrid, or semantic.
func ValidSearchMode(mode string) bool {
	return OneOf(mode, SearchModeLexical, SearchModeHybrid, SearchModeSemantic)
}

// ValidateSearchFilterTagIDs validates up to MaxSearchFilterTags (5) unique UUIDs.
func ValidateSearchFilterTagIDs(ids []string) error {
	if len(ids) > MaxSearchFilterTags {
		return Invalid("tagIds")
	}
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		if !UUID(id) || seen[id] {
			return Invalid("tagIds")
		}
		seen[id] = true
	}
	return nil
}

// ValidateEmbeddingProviderConfig applies defaults for unset numeric fields and validates all
// bounds and endpoint requirements.
func ValidateEmbeddingProviderConfig(cfg EmbeddingProviderConfig) (EmbeddingProviderConfig, error) {
	cfg.BaseURL = strings.TrimSpace(cfg.BaseURL)
	cfg.APIKey = strings.TrimSpace(cfg.APIKey)
	cfg.Model = strings.TrimSpace(cfg.Model)

	if cfg.MaxInputRunes == 0 {
		cfg.MaxInputRunes = DefaultEmbeddingMaxInputRunes
	}
	if cfg.BatchSize == 0 {
		cfg.BatchSize = DefaultEmbeddingBatchSize
	}
	if cfg.Concurrency == 0 {
		cfg.Concurrency = DefaultEmbeddingConcurrency
	}
	if cfg.QueryTimeoutMs == 0 {
		cfg.QueryTimeoutMs = DefaultEmbeddingQueryTimeoutMs
	}
	if cfg.MinSimilarity == 0 {
		cfg.MinSimilarity = DefaultEmbeddingMinSimilarity
	}

	if err := validateEmbeddingEndpoint(cfg.BaseURL, cfg.APIKey, cfg.Model); err != nil {
		return EmbeddingProviderConfig{}, err
	}
	if err := validateEmbeddingTuning(cfg); err != nil {
		return EmbeddingProviderConfig{}, err
	}
	return cfg, nil
}

// ValidateEmbeddingTestRequest normalizes and validates an admin embedding probe request.
func ValidateEmbeddingTestRequest(req EmbeddingTestRequest) (EmbeddingTestRequest, error) {
	req.BaseURL = strings.TrimSpace(req.BaseURL)
	req.APIKey = strings.TrimSpace(req.APIKey)
	req.Model = strings.TrimSpace(req.Model)
	if req.QueryTimeoutMs == 0 {
		req.QueryTimeoutMs = DefaultEmbeddingQueryTimeoutMs
	}
	if err := validateEmbeddingEndpoint(req.BaseURL, req.APIKey, req.Model); err != nil {
		return EmbeddingTestRequest{}, err
	}
	if err := validateEmbeddingDimensions(req.Dimensions); err != nil {
		return EmbeddingTestRequest{}, err
	}
	if req.QueryTimeoutMs < MinEmbeddingQueryTimeoutMs || req.QueryTimeoutMs > MaxEmbeddingQueryTimeoutMs {
		return EmbeddingTestRequest{}, Invalid("queryTimeoutMs")
	}
	return req, nil
}

// ValidateSearchDebugRequest validates and applies defaults to an admin search debug request.
func ValidateSearchDebugRequest(req SearchDebugRequest) (SearchDebugRequest, error) {
	req.Query = strings.TrimSpace(req.Query)
	req.PlatformInstanceID = strings.TrimSpace(req.PlatformInstanceID)
	if !Text(req.Query, 240) {
		return SearchDebugRequest{}, Invalid("q")
	}
	if req.PlatformInstanceID != "" && !UUID(req.PlatformInstanceID) {
		return SearchDebugRequest{}, Invalid("platformInstanceId")
	}
	if err := ValidateSearchFilterTagIDs(req.TagIDs); err != nil {
		return SearchDebugRequest{}, err
	}
	if err := ValidateSearchFilterTagIDs(req.ExcludeTagIDs); err != nil {
		return SearchDebugRequest{}, Invalid("excludeTagIds")
	}
	if req.Limit == 0 {
		req.Limit = DefaultDebugLimit
	}
	if req.Limit < 1 || req.Limit > MaxDebugLimit {
		return SearchDebugRequest{}, Invalid("limit")
	}
	return req, nil
}

func validateEmbeddingEndpoint(baseURL, apiKey, modelName string) error {
	if !validateHTTPBaseURL(baseURL) {
		return Invalid("baseUrl")
	}
	if !Text(modelName, 200) {
		return Invalid("model")
	}
	if apiKey != "" && !BoundedText(apiKey, 512) {
		return Invalid("apiKey")
	}
	return nil
}

func validateEmbeddingTuning(cfg EmbeddingProviderConfig) error {
	if err := validateEmbeddingDimensions(cfg.Dimensions); err != nil {
		return err
	}
	if cfg.MaxInputRunes < MinEmbeddingMaxInputRunes || cfg.MaxInputRunes > MaxEmbeddingMaxInputRunes {
		return Invalid("maxInputRunes")
	}
	if cfg.BatchSize < MinEmbeddingBatchSize || cfg.BatchSize > MaxEmbeddingBatchSize {
		return Invalid("batchSize")
	}
	if cfg.Concurrency < MinEmbeddingConcurrency || cfg.Concurrency > MaxEmbeddingConcurrency {
		return Invalid("concurrency")
	}
	if cfg.QueryTimeoutMs < MinEmbeddingQueryTimeoutMs || cfg.QueryTimeoutMs > MaxEmbeddingQueryTimeoutMs {
		return Invalid("queryTimeoutMs")
	}
	if math.IsNaN(cfg.MinSimilarity) || math.IsInf(cfg.MinSimilarity, 0) ||
		cfg.MinSimilarity < MinEmbeddingMinSimilarity || cfg.MinSimilarity > MaxEmbeddingMinSimilarity {
		return Invalid("minSimilarity")
	}
	return nil
}

func validateEmbeddingDimensions(dimensions int) error {
	if dimensions == 0 {
		return nil
	}
	if dimensions < MinEmbeddingDimensions || dimensions > MaxEmbeddingDimensions {
		return Invalid("dimensions")
	}
	return nil
}

func validateHTTPBaseURL(raw string) bool {
	if !Text(raw, 512) {
		return false
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return false
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return false
	}
	return strings.TrimSpace(parsed.Host) != ""
}
