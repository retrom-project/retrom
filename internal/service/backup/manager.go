package backup

import (
	"context"
	"errors"
	"fmt"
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
	Config     model.BackupConfig
	Repository *persistence.Repository
	Storage    *storage.Store
	Remote     remotestore.Store
	Now        func() time.Time
	BaseCtx    context.Context

	notifyCh chan struct{}

	mu               sync.Mutex
	activeUploads    map[string]*model.BackupActiveUpload
	lastSyncError    string
	latestSnapshot   *model.BackupSnapshotMeta
	latestSnapshotFP string
	snapshotCacheAt  time.Time
	cachedSnapshots  []model.BackupSnapshotMeta
	task             model.BackupTaskState
	taskCancel       context.CancelFunc
	uploadedPreviews map[string]uploadedPreviewEntry
	syncInProgress   bool
	backgroundWg     sync.WaitGroup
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

// Notify wakes the background backup sync loop without blocking callers.
func (m *Manager) Notify() {
	if !m.Enabled() {
		return
	}
	select {
	case m.notifyCh <- struct{}{}:
	default:
	}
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
		Enabled:              m.Enabled(),
		Endpoint:             m.Config.Endpoint,
		Region:               m.Config.Region,
		Bucket:               m.Config.Bucket,
		Prefix:               m.Config.Prefix,
		KeyID:                m.Config.KeyID,
		ChunkSizeBytes:       m.Config.ChunkSizeBytes,
		SyncIntervalSeconds:  int64(m.Config.SyncInterval / time.Second),
		Concurrency:          m.Config.Concurrency,
		SnapshotIntervalDays: m.Config.SnapshotIntervalDays,
		SnapshotKeep:         m.Config.SnapshotKeep,
		GCGraceDays:          m.Config.GCGraceDays,
		Summary:              summary,
		ActiveUploads:        active,
		LatestSnapshot:       latest,
		LastSyncError:        lastErr,
		Task:                 taskCopy,
	}, nil
}

// ListObjects returns a paginated admin table view of backup_object_tab.
func (m *Manager) ListObjects(ctx context.Context, q model.BackupObjectQuery,
) (model.Page[model.BackupObject], error) {
	if !m.Enabled() {
		return model.Page[model.BackupObject]{
			Items:  []model.BackupObject{},
			Limit:  q.Limit,
			Offset: q.Offset,
		}, nil
	}
	if q.Limit < 1 || q.Limit > 100 || q.Offset < 0 || q.Offset > 100000 {
		return model.Page[model.BackupObject]{}, model.ErrInvalid
	}
	if q.Status != "" && !model.OneOf(q.Status,
		model.BackupStatusPending, model.BackupStatusUploading,
		model.BackupStatusSynced, model.BackupStatusFailed, model.BackupStatusDeleted,
	) {
		return model.Page[model.BackupObject]{}, model.ErrInvalid
	}
	if q.SourceTable != "" && !model.OneOf(q.SourceTable,
		"game_file_tab", "game_media_tab", "bios_file_tab", "game_translation_tab",
	) {
		return model.Page[model.BackupObject]{}, model.ErrInvalid
	}
	page, err := m.Repository.ListBackupObjects(ctx, q)
	if err != nil {
		return model.Page[model.BackupObject]{}, fmt.Errorf("list backup objects: %w", err)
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
	m.Notify()
	return reset, nil
}

// CancelTask cancels an active restore or repair background task if one is running.
func (m *Manager) CancelTask() bool {
	m.mu.Lock()
	cancel := m.taskCancel
	running := m.task.Status == model.BackupTaskStateRunning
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

func (m *Manager) beginTask(kind string, cancel context.CancelFunc) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.task.Status == model.BackupTaskStateRunning {
		return fmt.Errorf("start %s task: %w", kind, ErrBackupBusy)
	}
	now := m.Now().UnixMilli()
	m.task = model.BackupTaskState{
		Kind:        kind,
		Status:      model.BackupTaskStateRunning,
		StartedAtMs: &now,
		UpdatedAtMs: &now,
		Warnings:    []model.BackupTaskIssue{},
		Failures:    []model.BackupTaskIssue{},
	}
	m.taskCancel = cancel
	return nil
}

func (m *Manager) updateTask(fn func(state *model.BackupTaskState)) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.Now().UnixMilli()
	m.task.UpdatedAtMs = &now
	fn(&m.task)
}

func (m *Manager) appendTaskWarning(issue model.BackupTaskIssue) {
	m.updateTask(func(s *model.BackupTaskState) {
		s.WarningItems++
		if len(s.Warnings) < maxTaskIssuesStored {
			s.Warnings = append(s.Warnings, issue)
		}
	})
}

func (m *Manager) appendTaskFailure(issue model.BackupTaskIssue) {
	m.updateTask(func(s *model.BackupTaskState) {
		s.FailedItems++
		if len(s.Failures) < maxTaskIssuesStored {
			s.Failures = append(s.Failures, issue)
		}
	})
}

func (m *Manager) finishTask(ctx context.Context, fatalErr error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.Now().UnixMilli()
	m.task.UpdatedAtMs = &now
	m.task.FinishedAtMs = &now
	m.task.BytesPerSecond = 0
	m.taskCancel = nil
	switch {
	case fatalErr != nil && (errors.Is(fatalErr, context.Canceled) || ctx.Err() != nil):
		m.task.Status = model.BackupTaskStateCancelled
		m.task.LastError = "cancelled"
	case fatalErr != nil:
		m.task.Status = model.BackupTaskStateFailed
		m.task.LastError = fatalErr.Error()
	case m.task.FailedItems > 0 || m.task.WarningItems > 0:
		m.task.Status = model.BackupTaskStateCompletedWithIssues
		m.task.LastError = ""
	default:
		m.task.Status = model.BackupTaskStateCompleted
		m.task.LastError = ""
	}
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
