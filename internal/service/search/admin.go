package search

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"retrom/internal/embedclient"
	"retrom/internal/format/searchnorm"
	"retrom/internal/model"
	"retrom/internal/persistence"
)

// Status returns the full admin search configuration (redacted), control state, live embedding
// stats, and recent failure diagnostics.
func (m *Manager) Status(ctx context.Context) (model.AdminSearchStatus, error) {
	m.mu.RLock()
	cfg := m.config
	ctrl := m.control
	workerRunning := m.workerRunning
	lastSynced := m.lastSyncedAtMs
	m.mu.RUnlock()

	snap := m.snapshot.Load()
	if snap == nil {
		snap = emptySnapshot(m.now().UnixMilli())
	}

	states, err := m.Repository.LoadEmbeddingStates(ctx)
	if err != nil {
		return model.AdminSearchStatus{}, fmt.Errorf("load embedding status states: %w", err)
	}
	failures, err := m.Repository.RecentEmbeddingFailures(ctx, 20)
	if err != nil {
		return model.AdminSearchStatus{}, fmt.Errorf("load recent embedding failures: %w", err)
	}
	if failures == nil {
		failures = []model.EmbeddingFailureItem{}
	}

	stats := computeEmbeddingStats(cfg, snap, states, workerRunning, lastSynced)
	configured := cfg.IsConfigured()
	return model.AdminSearchStatus{
		Configured:        configured,
		SemanticAvailable: cfg.Enabled && configured && snap.VectorCount > 0,
		Config:            cfg.RedactedView(),
		Control:           ctrl,
		Stats:             stats,
		RecentFailures:    failures,
	}, nil
}

func computeEmbeddingStats(
	cfg model.EmbeddingProviderConfig,
	snap *CatalogSnapshot,
	states map[string]persistence.EmbeddingRowMeta,
	workerRunning bool,
	lastSynced *int64,
) model.EmbeddingStats {
	stats := model.EmbeddingStats{
		TotalPublished:     int64(len(snap.Entries)),
		DetectedDimensions: snap.Dimensions,
		MemoryBytes:        snap.MemoryBytes,
		LastSyncedAtMs:     lastSynced,
		WorkerRunning:      workerRunning,
	}
	configured := cfg.IsConfigured()
	modelName := strings.TrimSpace(cfg.Model)
	var latestReadyMs int64

	for i := range snap.Entries {
		entry := &snap.Entries[i]
		meta, exists := states[entry.GameID]
		if !exists {
			if configured {
				stats.PendingCount++
			}
			continue
		}
		if meta.Status == model.EmbeddingStatusFailed {
			stats.FailedCount++
			continue
		}
		if configured && embeddingMetaMatches(meta, modelName, cfg.Dimensions, entry.SourceHash) {
			stats.ReadyCount++
			if stats.DetectedDimensions == 0 && meta.Dimensions > 0 {
				stats.DetectedDimensions = meta.Dimensions
			}
			if meta.UpdatedAtMs > latestReadyMs {
				latestReadyMs = meta.UpdatedAtMs
			}
			continue
		}
		if configured {
			stats.StaleCount++
		}
	}
	if stats.LastSyncedAtMs == nil && latestReadyMs > 0 {
		stats.LastSyncedAtMs = &latestReadyMs
	}
	return stats
}

func embeddingMetaMatches(meta persistence.EmbeddingRowMeta, modelName string, cfgDims int, sourceHash string) bool {
	if meta.Status != model.EmbeddingStatusReady || meta.Encoding != model.EmbeddingEncodingF16LE {
		return false
	}
	if meta.Model != modelName || meta.SourceHash != sourceHash {
		return false
	}
	if cfgDims > 0 && meta.Dimensions != cfgDims {
		return false
	}
	return meta.Dimensions > 0
}

// TestEmbedding probes an OpenAI-compatible embeddings endpoint with a Chinese sample text and
// returns detected dimensions and latency.
func (m *Manager) TestEmbedding(
	ctx context.Context,
	req model.EmbeddingTestRequest,
) (model.EmbeddingTestResponse, error) {
	validated, err := model.ValidateEmbeddingTestRequest(req)
	if err != nil {
		return model.EmbeddingTestResponse{}, fmt.Errorf("validate embedding test request: %w", err)
	}
	apiKey := validated.APIKey
	if apiKey == "" {
		savedCfg, _ := m.currentState()
		savedURL := strings.TrimRight(strings.TrimSpace(savedCfg.BaseURL), "/")
		if savedCfg.IsConfigured() && savedURL == strings.TrimRight(validated.BaseURL, "/") {
			apiKey = savedCfg.APIKey
		}
	}

	timeout := time.Duration(validated.QueryTimeoutMs) * time.Millisecond
	probeCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	client, err := m.newEmbedClient(embedclient.Options{
		BaseURL:      validated.BaseURL,
		APIKey:       apiKey,
		Model:        validated.Model,
		Dimensions:   validated.Dimensions,
		Timeout:      timeout,
		DisableRetry: true,
	})
	if err != nil {
		return model.EmbeddingTestResponse{}, fmt.Errorf("create test embedding client: %w", err)
	}
	started := m.now()
	res, err := client.Embed(probeCtx, []string{embeddingProbeSampleText})
	elapsed := m.now().Sub(started).Milliseconds()
	if err != nil {
		return model.EmbeddingTestResponse{
			OK:        false,
			LatencyMs: elapsed,
			Error:     err.Error(),
		}, nil
	}
	return model.EmbeddingTestResponse{
		OK:         true,
		Dimensions: res.Dimensions,
		LatencyMs:  elapsed,
	}, nil
}

// SaveConfig validates and persists EmbeddingProviderConfig, preserving the existing API key
// when apiKey is empty. Once configured, model, dimensions, and maxInputRunes are immutable and
// require DeleteConfig before reconfiguring.
func (m *Manager) SaveConfig(
	ctx context.Context,
	adminUserID string,
	input model.EmbeddingProviderConfig,
) (model.AdminSearchStatus, error) {
	m.configMu.Lock()
	defer m.configMu.Unlock()

	prevCfg, _ := m.currentState()
	if prevCfg.IsConfigured() && strings.TrimSpace(input.APIKey) == "" {
		input.APIKey = prevCfg.APIKey
	}
	validated, err := model.ValidateEmbeddingProviderConfig(input)
	if err != nil {
		return model.AdminSearchStatus{}, fmt.Errorf("validate embedding provider config: %w", err)
	}
	if prevCfg.IsConfigured() && embeddingImmutableFieldsChanged(prevCfg, validated) {
		return model.AdminSearchStatus{}, ErrEmbeddingConfigImmutable
	}
	if _, err = persistence.SetKV(
		ctx, m.Repository, model.KVSearchEmbeddingConfig, validated, adminUserID, m.now().UnixMilli(),
	); err != nil {
		return model.AdminSearchStatus{}, fmt.Errorf("save search embedding config: %w", err)
	}

	m.mu.Lock()
	m.config = validated
	m.mu.Unlock()

	if !prevCfg.IsConfigured() {
		if err = m.RefreshSnapshot(ctx); err != nil {
			return model.AdminSearchStatus{}, err
		}
	}
	if validated.Enabled {
		m.wakeWorker()
	}
	return m.Status(ctx)
}

func embeddingImmutableFieldsChanged(existing, next model.EmbeddingProviderConfig) bool {
	if strings.TrimSpace(existing.Model) != strings.TrimSpace(next.Model) {
		return true
	}
	if max(existing.Dimensions, 0) != max(next.Dimensions, 0) {
		return true
	}
	return effectiveMaxInputRunes(existing) != effectiveMaxInputRunes(next)
}

// DeleteConfig clears the persisted embedding provider config and frees in-memory vectors
// without deleting persisted rows in game_embedding_tab.
func (m *Manager) DeleteConfig(ctx context.Context) (model.AdminSearchStatus, error) {
	m.configMu.Lock()
	defer m.configMu.Unlock()

	if err := persistence.DeleteKV(ctx, m.Repository, model.KVSearchEmbeddingConfig); err != nil {
		return model.AdminSearchStatus{}, fmt.Errorf("delete search embedding config: %w", err)
	}
	m.mu.Lock()
	m.config = model.DefaultEmbeddingProviderConfig()
	m.lastSyncedAtMs = nil
	m.mu.Unlock()

	if err := m.RefreshSnapshot(ctx); err != nil {
		return model.AdminSearchStatus{}, err
	}
	return m.Status(ctx)
}

// UpdateControl pauses or resumes background embedding synchronization.
func (m *Manager) UpdateControl(
	ctx context.Context,
	adminUserID string,
	input model.EmbeddingControlInput,
) (model.AdminSearchStatus, error) {
	nowMs := m.now().UnixMilli()
	m.mu.Lock()
	ctrl := m.control
	ctrl.IndexingEnabled = input.IndexingEnabled
	if input.IndexingEnabled {
		ctrl.PausedAtMs = nil
	} else {
		pausedAt := nowMs
		ctrl.PausedAtMs = &pausedAt
	}
	m.mu.Unlock()

	if _, err := persistence.SetKV(
		ctx, m.Repository, model.KVSearchEmbeddingControl, ctrl, adminUserID, nowMs,
	); err != nil {
		return model.AdminSearchStatus{}, fmt.Errorf("save search embedding control: %w", err)
	}
	m.mu.Lock()
	m.control = ctrl
	m.mu.Unlock()

	if ctrl.IndexingEnabled {
		m.wakeWorker()
	}
	return m.Status(ctx)
}

// Reindex triggers incremental gap-fill (force=false) or full re-embedding (force=true).
func (m *Manager) Reindex(ctx context.Context, adminUserID string, force bool) (model.AdminSearchStatus, error) {
	cfg, ctrl := m.currentState()
	if !cfg.IsConfigured() {
		return model.AdminSearchStatus{}, ErrEmbeddingNotConfigured
	}
	nowMs := m.now().UnixMilli()
	ctrl.IndexingEnabled = true
	ctrl.PausedAtMs = nil
	if force {
		ctrl.Generation++
		if err := m.Repository.ResetEmbeddingsForForceReindex(ctx); err != nil {
			return model.AdminSearchStatus{}, fmt.Errorf("reset embeddings for force reindex: %w", err)
		}
	} else if err := m.Repository.ResetFailedEmbeddings(ctx); err != nil {
		return model.AdminSearchStatus{}, fmt.Errorf("reset failed embeddings: %w", err)
	}
	if _, err := persistence.SetKV(
		ctx, m.Repository, model.KVSearchEmbeddingControl, ctrl, adminUserID, nowMs,
	); err != nil {
		return model.AdminSearchStatus{}, fmt.Errorf("save reindex control: %w", err)
	}
	m.mu.Lock()
	m.control = ctrl
	m.mu.Unlock()

	if force {
		if err := m.RefreshSnapshot(ctx); err != nil {
			return model.AdminSearchStatus{}, err
		}
	}
	m.wakeWorker()
	return m.Status(ctx)
}

// Purge clears game_embedding_tab and releases the in-memory vector matrix.
func (m *Manager) Purge(ctx context.Context) (model.AdminSearchStatus, error) {
	if err := m.Repository.PurgeAllEmbeddings(ctx); err != nil {
		return model.AdminSearchStatus{}, fmt.Errorf("purge embeddings: %w", err)
	}
	m.mu.Lock()
	m.lastSyncedAtMs = nil
	m.mu.Unlock()

	if err := m.RefreshSnapshot(ctx); err != nil {
		return model.AdminSearchStatus{}, err
	}
	return m.Status(ctx)
}

// Debug executes lexical, semantic, and hybrid recall side-by-side for admin inspection and tuning.
func (m *Manager) Debug(ctx context.Context, req model.SearchDebugRequest) (model.SearchDebugResponse, error) {
	validated, err := model.ValidateSearchDebugRequest(req)
	if err != nil {
		return model.SearchDebugResponse{}, fmt.Errorf("validate search debug request: %w", err)
	}
	if err = m.Repository.ValidateSearchTags(ctx, validated.TagIDs, validated.ExcludeTagIDs); err != nil {
		return model.SearchDebugResponse{}, fmt.Errorf("validate debug tags: %w", err)
	}

	normQuery := searchnorm.Normalize(validated.Query)
	tokens := searchnorm.Tokenize(validated.Query)
	resp := model.SearchDebugResponse{
		NormalizedQuery: normQuery,
		Tokens:          tokens,
		Lexical:         []model.SearchDebugHit{},
		Semantic:        []model.SearchDebugHit{},
		Hybrid:          []model.SearchDebugHit{},
	}
	if len(tokens) == 0 {
		return resp, nil
	}

	snap := m.snapshot.Load()
	criteria := FilterCriteria{
		DirectoryID:   validated.PlatformInstanceID,
		IncludeTagIDs: validated.TagIDs,
		ExcludeTagIDs: validated.ExcludeTagIDs,
		IncludeNSFW:   validated.IncludeNSFW,
	}
	applyHackPenalty := !searchnorm.HasHackIntent(tokens)

	lexStart := m.now()
	lexHits := scoreLexical(snap, normQuery, tokens, criteria, applyHackPenalty)
	resp.LexicalTookMs = m.now().Sub(lexStart).Milliseconds()
	resp.Lexical = buildLexicalDebugHits(snap, lexHits, validated.Limit)

	cfg, _ := m.currentState()
	semStart := m.now()
	var semHits []SemanticHit
	queryVec, semErr := m.embedQuery(ctx, "", cfg, snap, normQuery)
	if semErr != nil {
		resp.SemanticDegraded = true
		resp.SemanticError = semErr.Error()
	} else {
		semHits = scoreSemantic(snap, queryVec, criteria, effectiveMinSimilarity(cfg))
		resp.Semantic = buildSemanticDebugHits(snap, semHits, validated.Limit)
	}
	resp.SemanticTookMs = m.now().Sub(semStart).Milliseconds()

	hybStart := m.now()
	if !resp.SemanticDegraded {
		hybHits := fuseRRF(snap, normQuery, lexHits, semHits, applyHackPenalty)
		resp.Hybrid = buildHybridDebugHits(snap, hybHits, validated.Limit)
	} else {
		resp.Hybrid = resp.Lexical
	}
	resp.HybridTookMs = m.now().Sub(hybStart).Milliseconds()
	return resp, nil
}

func buildLexicalDebugHits(snap *CatalogSnapshot, hits []LexicalHit, limit int) []model.SearchDebugHit {
	n := min(len(hits), limit)
	out := make([]model.SearchDebugHit, 0, n)
	for i := range n {
		score := hits[i].Score
		out = append(out, makeDebugHit(&snap.Entries[hits[i].EntryIdx], score, &score, nil))
	}
	return out
}

func buildSemanticDebugHits(snap *CatalogSnapshot, hits []SemanticHit, limit int) []model.SearchDebugHit {
	n := min(len(hits), limit)
	out := make([]model.SearchDebugHit, 0, n)
	for i := range n {
		sim := hits[i].Similarity
		out = append(out, makeDebugHit(&snap.Entries[hits[i].EntryIdx], sim, nil, &sim))
	}
	return out
}

func buildHybridDebugHits(snap *CatalogSnapshot, hits []HybridHit, limit int) []model.SearchDebugHit {
	n := min(len(hits), limit)
	out := make([]model.SearchDebugHit, 0, n)
	for i := range n {
		out = append(out, makeDebugHit(
			&snap.Entries[hits[i].EntryIdx], hits[i].Score, hits[i].LexicalScore, hits[i].SemanticScore,
		))
	}
	return out
}

func makeDebugHit(entry *CatalogEntry, score float64, lexScore, semScore *float64) model.SearchDebugHit {
	tags := slices.Clone(entry.TagNames)
	if tags == nil {
		tags = []string{}
	}
	return model.SearchDebugHit{
		GameID:        entry.GameID,
		Title:         entry.Title,
		DirectoryName: entry.DirectoryName,
		IsHack:        entry.IsHack,
		IsNSFW:        entry.IsNSFW,
		Score:         score,
		LexicalScore:  lexScore,
		SemanticScore: semScore,
		Tags:          tags,
	}
}
