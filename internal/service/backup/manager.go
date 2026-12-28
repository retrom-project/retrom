package backup

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"time"

	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/remotestore"
	"retrom/internal/storage"
)

const (
	snapshotListCacheTTL = 60 * time.Second
	maxTaskIssuesStored  = 200
)

var (
	ErrBackupDisabled   = errors.New("S3 backup is not configured")
	ErrBackupBusy       = errors.New("another backup restore or repair task is running")
	ErrSnapshotNotReady = errors.New("library has unsynced files; complete sync before creating a snapshot")
	ErrSnapshotCorrupt  = errors.New("snapshot verification failed")
	ErrGCAborted        = errors.New("GC aborted because an existing snapshot could not be verified")
)

var libraryBackupTables = []string{
	"game_file_tab",
	"game_media_tab",
	"bios_file_tab",
	"game_translation_tab",
}

// Manager coordinates S3 sidecar backup sync, periodic encrypted snapshots, GC, restore, and repair.
type Manager struct {
	Config         model.BackupConfig
	Repository     *persistence.Repository
	Storage        *storage.Store
	Remote         remotestore.Store
	Now            func() time.Time
	BaseCtx        context.Context
	RetryBaseDelay time.Duration
	NotifyDebounce time.Duration

	notifyCh      chan struct{}
	immediateCh   chan struct{}
	uploadLimiter *uploadRateLimiter

	mu                sync.Mutex
	activeUploads     map[string]*model.BackupActiveUpload
	lastSyncError     string
	latestSnapshot    *model.BackupSnapshotMeta
	latestSnapshotFP  string
	snapshotCacheAt   time.Time
	cachedSnapshots   []model.BackupSnapshotMeta
	task              model.BackupTaskState
	taskRecord        model.BackupTaskRecord
	taskCancel        context.CancelFunc
	taskUserCancelled bool
	sessionStartMs    int64
	sessionDownloaded int64
	lastPersistAt     time.Time
	uploadedPreviews  map[string]uploadedPreviewEntry
	syncInProgress    bool
	backgroundWg      sync.WaitGroup
}

type uploadedPreviewEntry struct {
	tempKey   string
	createdAt time.Time
}

func NewManager(cfg model.BackupConfig, repo *persistence.Repository, store *storage.Store,
	remote remotestore.Store, now func() time.Time,
) *Manager {
	if now == nil {
		now = time.Now
	}
	return &Manager{
		Config:           cfg,
		Repository:       repo,
		Storage:          store,
		Remote:           remote,
		Now:              now,
		notifyCh:         make(chan struct{}, 1),
		immediateCh:      make(chan struct{}, 1),
		uploadLimiter:    newUploadRateLimiter(cfg.UploadRateLimitBytesPerSec),
		activeUploads:    make(map[string]*model.BackupActiveUpload),
		uploadedPreviews: make(map[string]uploadedPreviewEntry),
		task: model.BackupTaskState{
			Status:   model.BackupTaskStateIdle,
			Warnings: []model.BackupTaskIssue{},
			Failures: []model.BackupTaskIssue{},
		},
	}
}

func (m *Manager) Enabled() bool {
	return m != nil && m.Config.Enabled && m.Remote != nil
}

// Wait drains any background restore/repair goroutines launched by HTTP triggers.
func (m *Manager) Wait() {
	if m == nil {
		return
	}
	m.backgroundWg.Wait()
}

// Notify wakes the background backup sync loop (debounced to coalesce burst library changes).
func (m *Manager) Notify() {
	if !m.Enabled() {
		return
	}
	select {
	case m.notifyCh <- struct{}{}:
	default:
	}
}

// NotifyImmediate wakes the background backup sync loop immediately without debounce delay.
func (m *Manager) NotifyImmediate() {
	if !m.Enabled() {
		return
	}
	select {
	case m.immediateCh <- struct{}{}:
	default:
	}
}

func (m *Manager) wrapUploadReader(ctx context.Context, r io.Reader) io.Reader {
	if m == nil || m.uploadLimiter == nil {
		return r
	}
	return &rateLimitedReader{ctx: ctx, reader: r, limiter: m.uploadLimiter}
}

// Status returns sanitized configuration, object summary counts, live uploads, latest snapshot, and task state.
func (m *Manager) Status(ctx context.Context) (model.BackupStatusResponse, error) {
	if m == nil {
		return model.BackupStatusResponse{
			ActiveUploads: []model.BackupActiveUpload{},
			Task: model.BackupTaskState{
				Status:   model.BackupTaskStateIdle,
				Warnings: []model.BackupTaskIssue{},
				Failures: []model.BackupTaskIssue{},
			},
		}, nil
	}
	summary := model.BackupStatusSummary{}
	if m.Repository != nil && m.Enabled() {
		var err error
		summary, err = m.Repository.BackupStatusSummary(ctx)
		if err != nil {
			return model.BackupStatusResponse{}, fmt.Errorf("read backup status summary: %w", err)
		}
	}
	var latest *model.BackupSnapshotMeta
	if m.Enabled() {
		if snaps, err := m.ListSnapshots(ctx, false); err == nil && len(snaps) > 0 {
			copyMeta := snaps[0]
			latest = &copyMeta
		}
	}
	m.mu.Lock()
	active := make([]model.BackupActiveUpload, 0, len(m.activeUploads))
	for _, up := range m.activeUploads {
		active = append(active, *up)
	}
	slices.SortFunc(active, func(a, b model.BackupActiveUpload) int {
		return strings.Compare(a.StorageKey, b.StorageKey)
	})
	lastErr := m.lastSyncError
	taskCopy := cloneTaskState(m.task)
	if latest == nil && m.latestSnapshot != nil {
		c := *m.latestSnapshot
		latest = &c
	}
	m.mu.Unlock()

	return model.BackupStatusResponse{
		Enabled:                    m.Enabled(),
		Endpoint:                   m.Config.Endpoint,
		Region:                     m.Config.Region,
		Bucket:                     m.Config.Bucket,
		Prefix:                     m.Config.Prefix,
		KeyID:                      m.Config.KeyID,
		ChunkSizeBytes:             m.Config.ChunkSizeBytes,
		SyncIntervalSeconds:        int64(m.Config.SyncInterval / time.Second),
		Concurrency:                m.Config.Concurrency,
		UploadRateLimitBytesPerSec: m.Config.UploadRateLimitBytesPerSec,
		SnapshotIntervalDays:       m.Config.SnapshotIntervalDays,
		SnapshotKeep:               m.Config.SnapshotKeep,
		GCGraceDays:                m.Config.GCGraceDays,
		Summary:                    summary,
		ActiveUploads:              active,
		LatestSnapshot:             latest,
		LastSyncError:              lastErr,
		Task:                       taskCopy,
	}, nil
}

// ListObjects returns a paginated admin table view of backup_object_tab (capped at the latest 2,000 rows).
func (m *Manager) ListObjects(ctx context.Context, q model.BackupObjectQuery,
) (model.BackupObjectPage, error) {
	if !m.Enabled() {
		return model.BackupObjectPage{
			Items:  []model.BackupObject{},
			Limit:  q.Limit,
			Offset: q.Offset,
		}, nil
	}
	if q.Limit < 1 || q.Limit > 100 || q.Offset < 0 || q.Offset >= model.MaxBackupObjectsWindow {
		return model.BackupObjectPage{}, model.ErrInvalid
	}
	if q.Status != "" && !model.OneOf(q.Status,
		model.BackupStatusPending, model.BackupStatusUploading,
		model.BackupStatusSynced, model.BackupStatusFailed, model.BackupStatusDeleted,
	) {
		return model.BackupObjectPage{}, model.ErrInvalid
	}
	if q.SourceTable != "" && !model.OneOf(q.SourceTable,
		"game_file_tab", "game_media_tab", "bios_file_tab", "game_translation_tab",
	) {
		return model.BackupObjectPage{}, model.ErrInvalid
	}
	page, err := m.Repository.ListBackupObjects(ctx, q)
	if err != nil {
		return model.BackupObjectPage{}, fmt.Errorf("list backup objects: %w", err)
	}
	return page, nil
}

// TriggerSync optionally resets failed objects for immediate retry and wakes the sync worker.
func (m *Manager) TriggerSync(ctx context.Context, retryFailed bool) (int64, error) {
	if !m.Enabled() {
		return 0, fmt.Errorf("trigger backup sync: %w", ErrBackupDisabled)
	}
	var reset int64
	if retryFailed {
		var err error
		reset, err = m.Repository.ResetFailedBackupObjects(ctx, m.Now().UnixMilli())
		if err != nil {
			return 0, fmt.Errorf("reset failed backup objects: %w", err)
		}
	}
	m.NotifyImmediate()
	return reset, nil
}

// CancelTask cancels an active restore or repair background task if one is running.
func (m *Manager) CancelTask() bool {
	m.mu.Lock()
	cancel := m.taskCancel
	running := m.task.Status == model.BackupTaskStateRunning
	if running {
		m.taskUserCancelled = true
	}
	m.mu.Unlock()
	if !running || cancel == nil {
		return false
	}
	cancel()
	return true
}

func (m *Manager) isTaskRunning() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.task.Status == model.BackupTaskStateRunning
}

func (m *Manager) isCancelled(ctx context.Context, err error) bool {
	return ctx.Err() != nil ||
		(m.BaseCtx != nil && m.BaseCtx.Err() != nil) ||
		errors.Is(err, context.Canceled)
}

// detachedTaskContext derives a cancellable context that survives HTTP request completion
// while still canceling if the service BaseCtx shuts down.
func (m *Manager) detachedTaskContext(reqCtx context.Context) (context.Context, context.CancelFunc) {
	base := context.WithoutCancel(reqCtx)
	runCtx, cancel := context.WithCancel(base)
	if m.BaseCtx != nil {
		stop := context.AfterFunc(m.BaseCtx, cancel)
		return runCtx, func() {
			stop()
			cancel()
		}
	}
	return runCtx, cancel
}

func (m *Manager) updateTask(fn func(state *model.BackupTaskState)) {
	m.mu.Lock()
	now := m.Now().UnixMilli()
	m.task.UpdatedAtMs = &now
	fn(&m.task)
	m.mu.Unlock()
}

func (m *Manager) updateTaskAndPersist(ctx context.Context, fn func(state *model.BackupTaskState), force bool) {
	m.updateTask(fn)
	m.persistTaskSnapshot(ctx, force)
}

func (m *Manager) appendTaskWarning(ctx context.Context, issue model.BackupTaskIssue) {
	m.updateTaskAndPersist(ctx, func(s *model.BackupTaskState) {
		upsertTaskIssue(&s.Warnings, &s.WarningItems, issue)
	}, true)
}

func (m *Manager) appendTaskFailure(ctx context.Context, issue model.BackupTaskIssue) {
	m.updateTaskAndPersist(ctx, func(s *model.BackupTaskState) {
		upsertTaskIssue(&s.Failures, &s.FailedItems, issue)
	}, true)
}

func (m *Manager) recordTaskSkippedBytes(ctx context.Context, delta int64) {
	if delta <= 0 {
		return
	}
	m.updateTaskAndPersist(ctx, func(s *model.BackupTaskState) {
		s.ProcessedBytes += delta
	}, false)
}

func (m *Manager) recordTaskDownloadedBytes(ctx context.Context, delta int64) {
	if delta <= 0 {
		return
	}
	m.mu.Lock()
	now := m.Now().UnixMilli()
	m.task.UpdatedAtMs = &now
	m.task.ProcessedBytes += delta
	m.sessionDownloaded += delta
	if m.sessionStartMs > 0 {
		elapsed := now - m.sessionStartMs
		if elapsed > 0 {
			m.task.BytesPerSecond = (m.sessionDownloaded * 1000) / elapsed
		}
	}
	m.mu.Unlock()
	m.persistTaskSnapshot(ctx, false)
}

func (m *Manager) setLastSyncError(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err == nil {
		m.lastSyncError = ""
		return
	}
	m.lastSyncError = err.Error()
}

func (m *Manager) invalidateSnapshotCache() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.snapshotCacheAt = time.Time{}
	m.cachedSnapshots = nil
}

func (m *Manager) cleanupStaleUploadedPreviews() {
	cutoff := m.Now().Add(-2 * time.Hour)
	m.mu.Lock()
	var stale []string
	for token, entry := range m.uploadedPreviews {
		if entry.createdAt.Before(cutoff) {
			stale = append(stale, entry.tempKey)
			delete(m.uploadedPreviews, token)
		}
	}
	m.mu.Unlock()
	for _, key := range stale {
		if err := m.Storage.Remove(key); err != nil {
			slog.Warn("remove stale snapshot preview upload", "key", key, "error", err)
		}
	}
}

func cloneTaskState(src model.BackupTaskState) model.BackupTaskState {
	dst := src
	dst.Warnings = append([]model.BackupTaskIssue{}, src.Warnings...)
	dst.Failures = append([]model.BackupTaskIssue{}, src.Failures...)
	if src.StartedAtMs != nil {
		v := *src.StartedAtMs
		dst.StartedAtMs = &v
	}
	if src.UpdatedAtMs != nil {
		v := *src.UpdatedAtMs
		dst.UpdatedAtMs = &v
	}
	if src.FinishedAtMs != nil {
		v := *src.FinishedAtMs
		dst.FinishedAtMs = &v
	}
	return dst
}
