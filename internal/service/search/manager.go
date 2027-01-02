package search

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"retrom/internal/embedclient"
	"retrom/internal/format/searchnorm"
	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/service/applogs"
	"retrom/internal/temporary"
)

const (
	queryVectorCacheTTL      = 10 * time.Minute
	semanticRateLimitPerMin  = 30
	semanticRateLimitWindow  = time.Minute
	workerReconcileInterval  = 60 * time.Second
	workerBaseRetryDelay     = 30 * time.Second
	workerMaxRetryDelay      = time.Hour
	adaptiveShrinkMaxSteps   = 2
	adaptiveShrinkMinRunes   = 64
	embeddingProbeSampleText = "合金弹头 Metal Slug 像素横版射击"
)

var (
	// ErrEmbeddingNotConfigured indicates an embedding operation requires a configured provider.
	ErrEmbeddingNotConfigured = errors.New("embedding provider is not configured")
	// ErrEmbeddingConfigImmutable indicates an edit attempted to change model, dimensions, or
	// maxInputRunes on an already-configured embedding provider.
	ErrEmbeddingConfigImmutable = errors.New(
		"model, dimensions, and maxInputRunes cannot be changed while configured; delete and reconfigure instead",
	)
	errSemanticUnavailable = errors.New("semantic search is unavailable")
)

// Manager owns the in-memory published catalog snapshot, hybrid query orchestration,
// similar-game recommendations, admin controls, and background embedding worker.
type Manager struct {
	Repository       *persistence.Repository
	Redis            *temporary.Redis
	Logs             *applogs.Service
	Now              func() time.Time
	DisableRateLimit bool
	ClientFactory    func(embedclient.Options) (*embedclient.Client, error)

	snapshot atomic.Pointer[CatalogSnapshot]

	configMu       sync.Mutex
	mu             sync.RWMutex
	config         model.EmbeddingProviderConfig
	control        model.EmbeddingControlConfig
	workerRunning  bool
	lastSyncedAtMs *int64

	wakeCh  chan struct{}
	runOnce sync.Once
	wg      sync.WaitGroup
}

// NewManager constructs a Manager initialized with default unconfigured settings and an empty snapshot.
func NewManager(
	repo *persistence.Repository,
	redis *temporary.Redis,
	logs *applogs.Service,
	now func() time.Time,
	disableRateLimit bool,
) *Manager {
	if now == nil {
		now = time.Now
	}
	m := &Manager{
		Repository:       repo,
		Redis:            redis,
		Logs:             logs,
		Now:              now,
		DisableRateLimit: disableRateLimit,
		ClientFactory:    embedclient.New,
		config:           model.DefaultEmbeddingProviderConfig(),
		control:          model.EmbeddingControlConfig{IndexingEnabled: true},
		wakeCh:           make(chan struct{}, 1),
	}
	m.snapshot.Store(emptySnapshot(now().UnixMilli()))
	return m
}

func (m *Manager) now() time.Time {
	if m != nil && m.Now != nil {
		return m.Now()
	}
	return time.Now()
}

func (m *Manager) newEmbedClient(opts embedclient.Options) (*embedclient.Client, error) {
	if m != nil && m.ClientFactory != nil {
		return m.ClientFactory(opts)
	}
	client, err := embedclient.New(opts)
	if err != nil {
		return nil, fmt.Errorf("initialize embedding client: %w", err)
	}
	return client, nil
}

func (m *Manager) currentState() (model.EmbeddingProviderConfig, model.EmbeddingControlConfig) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.config, m.control
}

// LoadPersistedState loads persisted embedding configuration/control from app_kv_tab and
// builds the initial published catalog snapshot from PostgreSQL.
func (m *Manager) LoadPersistedState(ctx context.Context) error {
	if m == nil || m.Repository == nil {
		return nil
	}
	cfgRec, hasCfg, err := persistence.GetKV(ctx, m.Repository, model.KVSearchEmbeddingConfig)
	if err != nil {
		return fmt.Errorf("load search embedding config: %w", err)
	}
	cfg := model.DefaultEmbeddingProviderConfig()
	if hasCfg {
		cfg = cfgRec.Value
		applyConfigDefaults(&cfg)
	}

	ctrlRec, hasCtrl, err := persistence.GetKV(ctx, m.Repository, model.KVSearchEmbeddingControl)
	if err != nil {
		return fmt.Errorf("load search embedding control: %w", err)
	}
	ctrl := model.EmbeddingControlConfig{IndexingEnabled: true}
	if hasCtrl {
		ctrl = ctrlRec.Value
	}

	m.mu.Lock()
	m.config = cfg
	m.control = ctrl
	m.mu.Unlock()

	return m.RefreshSnapshot(ctx)
}

// RefreshSnapshot reloads the entire published catalog snapshot atomically from PostgreSQL.
func (m *Manager) RefreshSnapshot(ctx context.Context) error {
	if m == nil || m.Repository == nil {
		return nil
	}
	cfg, _ := m.currentState()
	modelName := ""
	dims := 0
	if cfg.IsConfigured() {
		modelName = strings.TrimSpace(cfg.Model)
		dims = cfg.Dimensions
	}
	rows, err := m.Repository.LoadSearchCatalog(ctx, modelName, dims)
	if err != nil {
		return fmt.Errorf("load search catalog snapshot: %w", err)
	}
	snap := buildCatalogSnapshot(rows, modelName, dims, effectiveMaxInputRunes(cfg), m.now().UnixMilli())
	m.snapshot.Store(snap)
	return nil
}

// NotifyGames patches the in-memory snapshot for gameIDs immediately (Copy-on-Write) and wakes
// the background embedding worker.
func (m *Manager) NotifyGames(ctx context.Context, gameIDs ...string) error {
	if m == nil || m.Repository == nil || len(gameIDs) == 0 {
		return nil
	}
	if err := m.patchSnapshotForGames(ctx, gameIDs); err != nil {
		return err
	}
	m.wakeWorker()
	return nil
}

// NotifyFullRefresh reloads the full published snapshot and wakes the background embedding worker.
func (m *Manager) NotifyFullRefresh(ctx context.Context) error {
	if m == nil || m.Repository == nil {
		return nil
	}
	if err := m.RefreshSnapshot(ctx); err != nil {
		return err
	}
	m.wakeWorker()
	return nil
}

func (m *Manager) patchSnapshotForGames(ctx context.Context, gameIDs []string) error {
	cfg, _ := m.currentState()
	modelName := ""
	dims := 0
	if cfg.IsConfigured() {
		modelName = strings.TrimSpace(cfg.Model)
		dims = cfg.Dimensions
	}
	rows, err := m.Repository.LoadSearchCatalogByGameIDs(ctx, gameIDs, modelName, dims)
	if err != nil {
		return fmt.Errorf("load incremental search catalog games: %w", err)
	}
	old := m.snapshot.Load()
	next := patchCatalogSnapshot(old, gameIDs, rows, modelName, dims, effectiveMaxInputRunes(cfg), m.now().UnixMilli())
	m.snapshot.Store(next)
	return nil
}

func (m *Manager) wakeWorker() {
	if m == nil || m.wakeCh == nil {
		return
	}
	select {
	case m.wakeCh <- struct{}{}:
	default:
	}
}

// Capabilities reports non-sensitive semantic availability and index counts for authenticated users.
func (m *Manager) Capabilities(_ context.Context) model.SearchCapabilities {
	if m == nil {
		return model.SearchCapabilities{}
	}
	cfg, _ := m.currentState()
	snap := m.snapshot.Load()
	totalPublished := int64(0)
	indexedCount := int64(0)
	if snap != nil {
		totalPublished = int64(len(snap.Entries))
		indexedCount = int64(snap.VectorCount)
	}
	return model.SearchCapabilities{
		SemanticAvailable: cfg.Enabled && cfg.IsConfigured() && indexedCount > 0,
		IndexedCount:      indexedCount,
		TotalPublished:    totalPublished,
	}
}

// SearchGames executes lexical, semantic, or hybrid RRF search over published games and hydrates
// the requested page authoritatively from PostgreSQL with 3-consecutive-empty-rounds protection.
func (m *Manager) SearchGames(ctx context.Context, p model.Principal, q model.Query) (model.Page[model.Game], error) {
	started := m.now()
	page := model.Page[model.Game]{Items: []model.Game{}, Offset: q.Offset, Limit: q.Limit}

	criteria, requestedMode, sortMode, err := m.prepareSearchQuery(ctx, p, q)
	if err != nil {
		return page, err
	}
	normQuery := searchnorm.Normalize(q.Search)
	tokens := searchnorm.Tokenize(q.Search)
	if len(tokens) == 0 {
		page.SearchMeta = &model.SearchMeta{
			RequestedMode: requestedMode,
			EffectiveMode: model.SearchModeLexical,
			TookMs:        m.now().Sub(started).Milliseconds(),
		}
		return page, nil
	}

	snap := m.snapshot.Load()
	applyHackPenalty := sortMode == "relevance" && !searchnorm.HasHackIntent(tokens)
	candidateIdx, effectiveMode, degraded := m.rankCandidates(
		ctx, p.User.ID, snap, normQuery, tokens, criteria, requestedMode, applyHackPenalty,
	)

	if err = m.reorderCandidatesBySort(ctx, p.User.ID, snap, candidateIdx, sortMode); err != nil {
		return page, err
	}
	candidateIDs := entryIndicesToIDs(snap, candidateIdx)
	items, err := hydrateCandidates(ctx, func(callCtx context.Context, ids []string) ([]model.Game, error) {
		return m.Repository.GamesByIDsFiltered(callCtx, p.User.ID, "published", ids, q)
	}, candidateIDs, q.Offset, q.Limit)
	if err != nil {
		return page, fmt.Errorf("hydrate searched games: %w", err)
	}

	page.Items = items
	page.Total = int64(len(candidateIDs))
	page.SearchMeta = &model.SearchMeta{
		RequestedMode: requestedMode,
		EffectiveMode: effectiveMode,
		Degraded:      degraded,
		TookMs:        m.now().Sub(started).Milliseconds(),
	}
	return page, nil
}

// SearchLetters returns title-initial letter groups matching a lexical search query so letter
// navigation remains aligned with SearchGames when sorted by title.
func (m *Manager) SearchLetters(ctx context.Context, p model.Principal, q model.Query) ([]model.TitleLetter, error) {
	criteria, _, _, err := m.prepareSearchQuery(ctx, p, q)
	if err != nil {
		return nil, err
	}
	normQuery := searchnorm.Normalize(q.Search)
	tokens := searchnorm.Tokenize(q.Search)
	if len(tokens) == 0 {
		return []model.TitleLetter{}, nil
	}
	snap := m.snapshot.Load()
	hits := scoreLexical(snap, normQuery, tokens, criteria, false)
	if len(hits) == 0 {
		return []model.TitleLetter{}, nil
	}
	return groupHitsByLetter(snap, hits), nil
}

func (m *Manager) prepareSearchQuery(
	ctx context.Context,
	p model.Principal,
	q model.Query,
) (FilterCriteria, string, string, error) {
	requestedMode := strings.TrimSpace(q.SearchMode)
	if requestedMode == "" {
		requestedMode = model.SearchModeLexical
	}
	if !model.ValidSearchMode(requestedMode) {
		return FilterCriteria{}, "", "", model.ErrInvalid
	}
	sortMode := strings.TrimSpace(q.Sort)
	if sortMode == "" {
		sortMode = "relevance"
	}
	if !model.OneOf(sortMode, "relevance", "title", "recent") {
		return FilterCriteria{}, "", "", model.ErrInvalid
	}
	if q.Unclassified && q.FolderID != "" {
		return FilterCriteria{}, "", "", model.ErrInvalid
	}
	includeTags := mergeQueryIncludeTags(q)
	if err := m.Repository.ValidateSearchTags(ctx, includeTags, q.ExcludeTagIDs); err != nil {
		return FilterCriteria{}, "", "", fmt.Errorf("validate search tags: %w", err)
	}
	var favIDs map[string]struct{}
	if q.FolderID != "" {
		if _, err := m.Repository.Folder(ctx, p.User.ID, q.FolderID, q.IncludeNSFW); err != nil {
			return FilterCriteria{}, "", "", fmt.Errorf("validate favorite folder: %w", err)
		}
	}
	if q.Favorite || q.FolderID != "" || q.Unclassified {
		loaded, err := m.Repository.UserFavoriteGameIDs(ctx, p.User.ID, q.FolderID, q.Unclassified)
		if err != nil {
			return FilterCriteria{}, "", "", fmt.Errorf("load favorite game ids: %w", err)
		}
		favIDs = loaded
	}
	return FilterCriteria{
		DirectoryID:   q.DirectoryID,
		PlatformID:    q.PlatformID,
		IncludeTagIDs: includeTags,
		ExcludeTagIDs: q.ExcludeTagIDs,
		IncludeNSFW:   q.IncludeNSFW,
		FavoriteIDs:   favIDs,
	}, requestedMode, sortMode, nil
}

func (m *Manager) rankCandidates(
	ctx context.Context,
	userID string,
	snap *CatalogSnapshot,
	normQuery string,
	tokens []string,
	criteria FilterCriteria,
	requestedMode string,
	applyHackPenalty bool,
) ([]int, string, bool) {
	lexicalHits := scoreLexical(snap, normQuery, tokens, criteria, applyHackPenalty)
	if requestedMode == model.SearchModeLexical {
		return lexicalHitIndices(lexicalHits), model.SearchModeLexical, false
	}

	cfg, _ := m.currentState()
	queryVec, err := m.embedQuery(ctx, userID, cfg, snap, normQuery)
	if err != nil {
		return lexicalHitIndices(lexicalHits), model.SearchModeLexical, true
	}

	semanticHits := scoreSemantic(snap, queryVec, criteria, effectiveMinSimilarity(cfg))
	if requestedMode == model.SearchModeSemantic {
		out := make([]int, len(semanticHits))
		for i, h := range semanticHits {
			out[i] = h.EntryIdx
		}
		return out, model.SearchModeSemantic, false
	}

	hybridHits := fuseRRF(snap, normQuery, lexicalHits, semanticHits, applyHackPenalty)
	out := make([]int, len(hybridHits))
	for i, h := range hybridHits {
		out[i] = h.EntryIdx
	}
	return out, model.SearchModeHybrid, false
}

func (m *Manager) embedQuery(
	ctx context.Context,
	userID string,
	cfg model.EmbeddingProviderConfig,
	snap *CatalogSnapshot,
	normQuery string,
) ([]float32, error) {
	if !cfg.Enabled || !cfg.IsConfigured() || snap == nil || snap.VectorCount == 0 || snap.Dimensions <= 0 {
		return nil, errSemanticUnavailable
	}
	cacheKey := queryVectorCacheKey(cfg.Model, snap.Dimensions, normQuery)
	if vec, ok := m.readCachedQueryVector(ctx, cacheKey, snap.Dimensions); ok {
		return vec, nil
	}
	if err := m.checkSemanticRateLimit(ctx, userID); err != nil {
		return nil, err
	}

	timeout := time.Duration(effectiveQueryTimeoutMs(cfg)) * time.Millisecond
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	client, err := m.newEmbedClient(embedclient.Options{
		BaseURL:      cfg.BaseURL,
		APIKey:       cfg.APIKey,
		Model:        cfg.Model,
		Dimensions:   cfg.Dimensions,
		Timeout:      timeout,
		DisableRetry: true,
	})
	if err != nil {
		return nil, fmt.Errorf("create query embedding client: %w", err)
	}
	vec, err := client.EmbedOne(reqCtx, normQuery)
	if err != nil {
		return nil, fmt.Errorf("embed search query: %w", err)
	}
	if len(vec) != snap.Dimensions {
		return nil, fmt.Errorf("query dim %d != snapshot dim %d: %w",
			len(vec), snap.Dimensions, embedclient.ErrDimensionMismatch)
	}
	m.writeCachedQueryVector(ctx, cacheKey, vec)
	return vec, nil
}

func (m *Manager) checkSemanticRateLimit(ctx context.Context, userID string) error {
	if m.DisableRateLimit || m.Redis == nil || strings.TrimSpace(userID) == "" {
		return nil
	}
	err := m.Redis.LimitWindow(ctx, "search_semantic:"+userID, semanticRateLimitPerMin, semanticRateLimitWindow)
	if errors.Is(err, model.ErrRateLimited) {
		return fmt.Errorf("semantic search rate limited: %w", err)
	}
	if err != nil {
		slog.Debug("semantic query rate limit skipped due to redis error", "error", err)
	}
	return nil
}

func (m *Manager) readCachedQueryVector(ctx context.Context, key string, expectedDims int) ([]float32, bool) {
	if m.Redis == nil {
		return nil, false
	}
	raw, err := m.Redis.GetBytes(ctx, key)
	if err != nil || len(raw) != expectedDims*2 {
		return nil, false
	}
	vec, err := embedclient.DecodeFloat16LE(raw)
	if err != nil || len(vec) != expectedDims {
		return nil, false
	}
	return vec, true
}

func (m *Manager) writeCachedQueryVector(ctx context.Context, key string, vec []float32) {
	if m.Redis == nil {
		return
	}
	encoded := embedclient.EncodeFloat16LE(vec)
	if err := m.Redis.SetBytes(ctx, key, encoded, queryVectorCacheTTL); err != nil {
		slog.Debug("cache query vector failed", "error", err)
	}
}

func queryVectorCacheKey(modelName string, dims int, normQuery string) string {
	sum := sha256.Sum256([]byte(normQuery))
	return fmt.Sprintf("search:qvec:%s:%d:%s", strings.TrimSpace(modelName), dims, hex.EncodeToString(sum[:]))
}

func (m *Manager) reorderCandidatesBySort(
	ctx context.Context,
	userID string,
	snap *CatalogSnapshot,
	indices []int,
	sortMode string,
) error {
	if len(indices) <= 1 || sortMode == "relevance" {
		return nil
	}
	switch sortMode {
	case "title":
		sortCandidatesByTitle(snap, indices)
	case "recent":
		recentMap, err := m.Repository.UserRecentMap(ctx, userID)
		if err != nil {
			return fmt.Errorf("load recent map for search sort: %w", err)
		}
		sortCandidatesByRecent(snap, indices, recentMap)
	}
	return nil
}

func sortCandidatesByTitle(snap *CatalogSnapshot, indices []int) {
	slices.SortFunc(indices, func(a, b int) int {
		return compareEntryTitle(&snap.Entries[a], &snap.Entries[b])
	})
}

func sortCandidatesByRecent(snap *CatalogSnapshot, indices []int, recentMap map[string]int64) {
	slices.SortFunc(indices, func(a, b int) int {
		ea, eb := &snap.Entries[a], &snap.Entries[b]
		pa, hasA := recentMap[ea.GameID]
		pb, hasB := recentMap[eb.GameID]
		if cmp := compareRecentTimestamps(pa, hasA, pb, hasB); cmp != 0 {
			return cmp
		}
		return compareEntryTitle(ea, eb)
	})
}

func compareRecentTimestamps(pa int64, hasA bool, pb int64, hasB bool) int {
	if hasA != hasB {
		if hasA {
			return -1
		}
		return 1
	}
	if hasA && pa != pb {
		if pa > pb {
			return -1
		}
		return 1
	}
	return 0
}

func compareEntryTitle(a, b *CatalogEntry) int {
	if c := strings.Compare(a.TitleSortKey, b.TitleSortKey); c != 0 {
		return c
	}
	if c := strings.Compare(a.Title, b.Title); c != 0 {
		return c
	}
	return strings.Compare(a.GameID, b.GameID)
}

func groupHitsByLetter(snap *CatalogSnapshot, hits []LexicalHit) []model.TitleLetter {
	type bucket struct {
		letter   string
		count    int
		firstKey string
	}
	byLetter := make(map[string]*bucket, 27)
	for _, hit := range hits {
		entry := &snap.Entries[hit.EntryIdx]
		b, ok := byLetter[entry.TitleInitial]
		if !ok {
			byLetter[entry.TitleInitial] = &bucket{
				letter:   entry.TitleInitial,
				count:    1,
				firstKey: entry.TitleSortKey,
			}
			continue
		}
		b.count++
		if entry.TitleSortKey < b.firstKey {
			b.firstKey = entry.TitleSortKey
		}
	}
	buckets := make([]*bucket, 0, len(byLetter))
	for _, b := range byLetter {
		buckets = append(buckets, b)
	}
	slices.SortFunc(buckets, func(a, b *bucket) int {
		return strings.Compare(a.firstKey, b.firstKey)
	})
	letters := make([]model.TitleLetter, 0, len(buckets))
	offset := 0
	for _, b := range buckets {
		letters = append(letters, model.TitleLetter{
			Letter: b.letter,
			Offset: offset,
			Count:  b.count,
		})
		offset += b.count
	}
	return letters
}

func lexicalHitIndices(hits []LexicalHit) []int {
	out := make([]int, len(hits))
	for i, h := range hits {
		out[i] = h.EntryIdx
	}
	return out
}

func entryIndicesToIDs(snap *CatalogSnapshot, indices []int) []string {
	ids := make([]string, len(indices))
	for i, idx := range indices {
		ids[i] = snap.Entries[idx].GameID
	}
	return ids
}

func mergeQueryIncludeTags(q model.Query) []string {
	total := len(q.TagIDs)
	if q.TagID != "" {
		total++
	}
	if total == 0 {
		return nil
	}
	out := make([]string, 0, total)
	seen := make(map[string]struct{}, total)
	if q.TagID != "" {
		seen[q.TagID] = struct{}{}
		out = append(out, q.TagID)
	}
	for _, id := range q.TagIDs {
		if _, dup := seen[id]; dup || id == "" {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	return out
}

func applyConfigDefaults(cfg *model.EmbeddingProviderConfig) {
	if cfg.MaxInputRunes <= 0 {
		cfg.MaxInputRunes = model.DefaultEmbeddingMaxInputRunes
	}
	if cfg.BatchSize <= 0 {
		cfg.BatchSize = model.DefaultEmbeddingBatchSize
	}
	if cfg.Concurrency <= 0 {
		cfg.Concurrency = model.DefaultEmbeddingConcurrency
	}
	if cfg.QueryTimeoutMs <= 0 {
		cfg.QueryTimeoutMs = model.DefaultEmbeddingQueryTimeoutMs
	}
	if cfg.MinSimilarity <= 0 {
		cfg.MinSimilarity = model.DefaultEmbeddingMinSimilarity
	}
}

func effectiveMaxInputRunes(cfg model.EmbeddingProviderConfig) int {
	if cfg.MaxInputRunes > 0 {
		return cfg.MaxInputRunes
	}
	return model.DefaultEmbeddingMaxInputRunes
}

func effectiveQueryTimeoutMs(cfg model.EmbeddingProviderConfig) int {
	if cfg.QueryTimeoutMs > 0 {
		return cfg.QueryTimeoutMs
	}
	return model.DefaultEmbeddingQueryTimeoutMs
}

func effectiveMinSimilarity(cfg model.EmbeddingProviderConfig) float64 {
	if cfg.MinSimilarity > 0 {
		return cfg.MinSimilarity
	}
	return model.DefaultEmbeddingMinSimilarity
}
