package search

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"retrom/internal/embedclient"
	"retrom/internal/format/searchnorm"
	"retrom/internal/model"
	"retrom/internal/persistence"
)

// Run runs the background embedding synchronization and orphan cleanup loop until ctx is cancelled.
func (m *Manager) Run(ctx context.Context) {
	if m == nil || m.Repository == nil {
		return
	}
	m.runOnce.Do(func() {
		m.wg.Add(1)
		defer m.wg.Done()

		ticker := time.NewTicker(workerReconcileInterval)
		defer ticker.Stop()

		m.runSyncPass(ctx)
		for {
			select {
			case <-ctx.Done():
				return
			case <-m.wakeCh:
				m.runSyncPass(ctx)
			case <-ticker.C:
				m.runSyncPass(ctx)
			}
		}
	})
}

// Wait blocks until Run has exited cleanly.
func (m *Manager) Wait() {
	if m == nil {
		return
	}
	m.wg.Wait()
}

// RunSyncPassOnce executes a single synchronous reconciliation pass (primarily for deterministic tests).
func (m *Manager) RunSyncPassOnce(ctx context.Context) {
	m.runSyncPass(ctx)
}

func (m *Manager) runSyncPass(ctx context.Context) {
	if ctx.Err() != nil || m.Repository == nil {
		return
	}
	if _, err := m.Repository.DeleteOrphanEmbeddings(ctx); err != nil && ctx.Err() == nil {
		slog.Warn("delete orphan embeddings failed", "error", err)
	}

	cfg, ctrl := m.currentState()
	if !cfg.Enabled || !cfg.IsConfigured() || !ctrl.IndexingEnabled {
		return
	}

	m.setWorkerRunning(true)
	defer m.setWorkerRunning(false)
	m.syncPendingEmbeddings(ctx, cfg, ctrl)
}

func (m *Manager) syncPendingEmbeddings(
	ctx context.Context,
	cfg model.EmbeddingProviderConfig,
	ctrl model.EmbeddingControlConfig,
) {
	snap := m.snapshot.Load()
	if snap == nil || len(snap.Entries) == 0 {
		return
	}
	states, err := m.Repository.LoadEmbeddingStates(ctx)
	if err != nil {
		if ctx.Err() == nil {
			slog.Warn("load embedding states for worker failed", "error", err)
		}
		return
	}
	items := collectPendingEmbeddingItems(snap, states, cfg, m.now().UnixMilli())
	if len(items) == 0 {
		return
	}
	client, err := m.newEmbedClient(embedclient.Options{
		BaseURL:    cfg.BaseURL,
		APIKey:     cfg.APIKey,
		Model:      cfg.Model,
		Dimensions: cfg.Dimensions,
	})
	if err != nil {
		slog.Warn("create worker embedding client failed", "error", err)
		return
	}
	batches := embedclient.SplitBatches(items, effectiveBatchSize(cfg), embedclient.DefaultMaxBatchRunes)
	succeededIDs := m.executeEmbeddingBatches(ctx, client, cfg, ctrl, states, batches, effectiveConcurrency(cfg))
	if len(succeededIDs) > 0 && ctx.Err() == nil {
		nowSynced := m.now().UnixMilli()
		m.mu.Lock()
		m.lastSyncedAtMs = &nowSynced
		m.mu.Unlock()
		if patchErr := m.patchSnapshotForGames(ctx, succeededIDs); patchErr != nil {
			slog.Warn("patch snapshot after embedding sync failed", "error", patchErr)
		}
	}
}

func effectiveBatchSize(cfg model.EmbeddingProviderConfig) int {
	if cfg.BatchSize > 0 {
		return cfg.BatchSize
	}
	return model.DefaultEmbeddingBatchSize
}

func effectiveConcurrency(cfg model.EmbeddingProviderConfig) int {
	if cfg.Concurrency > 0 {
		return cfg.Concurrency
	}
	return model.DefaultEmbeddingConcurrency
}

func (m *Manager) setWorkerRunning(running bool) {
	m.mu.Lock()
	m.workerRunning = running
	m.mu.Unlock()
}

func (m *Manager) isIndexingActive(cfg model.EmbeddingProviderConfig, ctrl model.EmbeddingControlConfig) bool {
	curCfg, curCtrl := m.currentState()
	return curCfg.Enabled && curCfg.IsConfigured() && curCtrl.IndexingEnabled &&
		curCfg.Model == cfg.Model && curCfg.BaseURL == cfg.BaseURL &&
		curCfg.APIKey == cfg.APIKey && curCfg.Dimensions == cfg.Dimensions &&
		curCtrl.Generation == ctrl.Generation
}

func collectPendingEmbeddingItems(
	snap *CatalogSnapshot,
	states map[string]persistence.EmbeddingRowMeta,
	cfg model.EmbeddingProviderConfig,
	nowMs int64,
) []embedclient.BatchItem {
	modelName := strings.TrimSpace(cfg.Model)
	items := make([]embedclient.BatchItem, 0, len(snap.Entries))
	for i := range snap.Entries {
		entry := &snap.Entries[i]
		meta, exists := states[entry.GameID]
		if exists {
			if embeddingMetaMatches(meta, modelName, cfg.Dimensions, entry.SourceHash) {
				continue
			}
			if meta.Status == model.EmbeddingStatusFailed &&
				meta.Model == modelName &&
				meta.SourceHash == entry.SourceHash &&
				meta.NextRetryAtMs > nowMs {
				continue
			}
		}
		items = append(items, embedclient.BatchItem{
			ID:         entry.GameID,
			Text:       entry.EmbedText,
			SourceHash: entry.SourceHash,
			Runes:      utf8.RuneCountInString(entry.EmbedText),
		})
	}
	return items
}

func (m *Manager) executeEmbeddingBatches(
	ctx context.Context,
	client *embedclient.Client,
	cfg model.EmbeddingProviderConfig,
	ctrl model.EmbeddingControlConfig,
	states map[string]persistence.EmbeddingRowMeta,
	batches [][]embedclient.BatchItem,
	concurrency int,
) []string {
	workers := min(concurrency, len(batches))
	jobs := make(chan []embedclient.BatchItem, len(batches))
	for _, batch := range batches {
		jobs <- batch
	}
	close(jobs)

	var (
		mu           sync.Mutex
		succeededIDs []string
		wg           sync.WaitGroup
	)
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for batch := range jobs {
				if ctx.Err() != nil || !m.isIndexingActive(cfg, ctrl) {
					return
				}
				ids := m.processEmbeddingBatch(ctx, client, cfg, states, batch)
				if len(ids) > 0 {
					mu.Lock()
					succeededIDs = append(succeededIDs, ids...)
					mu.Unlock()
				}
			}
		}()
	}
	wg.Wait()
	return succeededIDs
}

func (m *Manager) processEmbeddingBatch(
	ctx context.Context,
	client *embedclient.Client,
	cfg model.EmbeddingProviderConfig,
	states map[string]persistence.EmbeddingRowMeta,
	batch []embedclient.BatchItem,
) []string {
	texts := make([]string, len(batch))
	for i, item := range batch {
		texts[i] = item.Text
	}
	res, err := client.Embed(ctx, texts)
	if err == nil {
		return m.persistBatchSuccess(ctx, cfg, batch, res)
	}
	if errors.Is(err, embedclient.ErrContextLengthExceeded) {
		return m.processAdaptiveShrinkBatch(ctx, client, cfg, states, batch)
	}
	if ctx.Err() != nil {
		return nil
	}
	m.markBatchFailed(ctx, cfg, states, batch, err)
	return nil
}

func (m *Manager) persistBatchSuccess(
	ctx context.Context,
	cfg model.EmbeddingProviderConfig,
	batch []embedclient.BatchItem,
	res *embedclient.Result,
) []string {
	nowMs := m.now().UnixMilli()
	rows := make([]model.GameEmbedding, len(batch))
	ids := make([]string, len(batch))
	for i, item := range batch {
		ids[i] = item.ID
		rows[i] = model.GameEmbedding{
			GameID:      item.ID,
			Model:       strings.TrimSpace(cfg.Model),
			Dimensions:  res.Dimensions,
			Encoding:    model.EmbeddingEncodingF16LE,
			SourceHash:  item.SourceHash,
			Vector:      embedclient.EncodeFloat16LE(res.Vectors[i]),
			Status:      model.EmbeddingStatusReady,
			CreatedAtMs: nowMs,
			UpdatedAtMs: nowMs,
		}
	}
	if err := m.Repository.UpsertGameEmbeddings(ctx, rows); err != nil {
		slog.Warn("upsert game embeddings failed", "count", len(rows), "error", err)
		return nil
	}
	return ids
}

func (m *Manager) processAdaptiveShrinkBatch(
	ctx context.Context,
	client *embedclient.Client,
	cfg model.EmbeddingProviderConfig,
	states map[string]persistence.EmbeddingRowMeta,
	batch []embedclient.BatchItem,
) []string {
	succeeded := make([]string, 0, len(batch))
	for _, item := range batch {
		if ctx.Err() != nil {
			break
		}
		if m.embedSingleWithAdaptiveShrink(ctx, client, cfg, states, item) {
			succeeded = append(succeeded, item.ID)
		}
	}
	return succeeded
}

func (m *Manager) embedSingleWithAdaptiveShrink(
	ctx context.Context,
	client *embedclient.Client,
	cfg model.EmbeddingProviderConfig,
	states map[string]persistence.EmbeddingRowMeta,
	item embedclient.BatchItem,
) bool {
	budget := effectiveMaxInputRunes(cfg)
	text := item.Text
	var loadedRow *persistence.SearchCatalogRow
	var lastErr error

	for step := 0; step <= adaptiveShrinkMaxSteps; step++ {
		res, err := client.Embed(ctx, []string{text})
		if err == nil {
			ids := m.persistBatchSuccess(ctx, cfg, []embedclient.BatchItem{item}, res)
			if len(ids) > 0 && step > 0 {
				m.recordShrinkWarning(ctx, item.ID, cfg.Model, effectiveMaxInputRunes(cfg), budget)
			}
			return len(ids) > 0
		}
		lastErr = err
		if !errors.Is(err, embedclient.ErrContextLengthExceeded) || step == adaptiveShrinkMaxSteps {
			break
		}
		budget = max(budget/2, adaptiveShrinkMinRunes)
		if loadedRow == nil {
			loadedRow = m.loadRowForShrink(ctx, item.ID)
		}
		if loadedRow != nil {
			text, _ = searchnorm.BuildEmbeddingDocument(rowToEmbeddingInput(*loadedRow), budget)
		} else {
			text = searchnorm.TruncateRunes(text, budget)
		}
	}
	if ctx.Err() == nil && lastErr != nil {
		m.markBatchFailed(ctx, cfg, states, []embedclient.BatchItem{item}, lastErr)
	}
	return false
}

func (m *Manager) loadRowForShrink(ctx context.Context, gameID string) *persistence.SearchCatalogRow {
	rows, err := m.Repository.LoadSearchCatalogByGameIDs(ctx, []string{gameID}, "", 0)
	if err != nil || len(rows) == 0 {
		return nil
	}
	return &rows[0]
}

func (m *Manager) recordShrinkWarning(ctx context.Context, gameID, modelName string, configuredRunes, usedRunes int) {
	if m.Logs == nil {
		return
	}
	m.Logs.Record(ctx, model.AppLogRecordInput{
		Catalog:   model.AppLogCatalogSystem,
		Level:     model.AppLogLevelWarn,
		EventCode: "EMBEDDING_CONTEXT_SHRUNK",
		Summary: fmt.Sprintf(
			"Embedding input exceeded model context limit and was halved to %d runes; consider lowering maxInputRunes",
			usedRunes,
		),
		Detail: fmt.Sprintf(
			"gameId=%s model=%s configuredMaxInputRunes=%d shrunkRunes=%d",
			gameID, modelName, configuredRunes, usedRunes,
		),
		TargetKey:   gameID,
		Fingerprint: "embedding_context_shrunk:" + strings.TrimSpace(modelName),
	})
}

func (m *Manager) markBatchFailed(
	ctx context.Context,
	cfg model.EmbeddingProviderConfig,
	states map[string]persistence.EmbeddingRowMeta,
	batch []embedclient.BatchItem,
	cause error,
) {
	nowMs := m.now().UnixMilli()
	errText := strings.TrimSpace(cause.Error())
	if len(errText) > 512 {
		errText = errText[:512]
	}
	modelName := strings.TrimSpace(cfg.Model)
	for _, item := range batch {
		prevAttempts := int64(0)
		if meta, ok := states[item.ID]; ok && meta.Status == model.EmbeddingStatusFailed && meta.Model == modelName {
			prevAttempts = meta.AttemptCount
		}
		nextRetryAtMs := nowMs + retryBackoffForAttempt(prevAttempts+1).Milliseconds()
		if err := m.Repository.MarkGameEmbeddingFailed(
			ctx, item.ID, modelName, cfg.Dimensions, item.SourceHash, errText, nextRetryAtMs, nowMs,
		); err != nil {
			slog.Warn("mark game embedding failed", "gameId", item.ID, "error", err)
		}
	}
}

func retryBackoffForAttempt(attempt int64) time.Duration {
	if attempt <= 1 {
		return workerBaseRetryDelay
	}
	shift := min(attempt-1, 7)
	delay := workerBaseRetryDelay << shift
	if delay > workerMaxRetryDelay {
		return workerMaxRetryDelay
	}
	return delay
}
