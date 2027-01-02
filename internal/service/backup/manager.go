package backup

import (
	"context"
	"encoding/hex"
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

	backupOpSnapshot = "snapshot"
	backupOpGC       = "gc"
	backupOpRestore  = "restore"
	backupOpConfig   = "config"
)

var (
	ErrBackupDisabled            = errors.New("S3 backup is not configured")
	ErrBackupS3NotConfigured     = errors.New("S3 remote storage is not configured")
	ErrBackupS3AlreadyConfigured = errors.New(
		"S3 remote storage is already configured; delete it before reconfiguring",
	)
	ErrBackupRemoteUnavailable = remotestore.ErrRemoteUnavailable
	ErrBackupBusy              = errors.New("another backup operation is in progress")
	ErrBackupSyncPaused        = errors.New("backup sync is currently paused")
	ErrBackupSyncActive        = errors.New("pause backup sync before deleting S3 configuration")
	ErrBackupKeyChangeConflict = errors.New(
		"cannot change encryption key while objects synced with another key exist",
	)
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

type activeUploadEntry struct {
	info            model.BackupActiveUpload
	meter           throughputMeter
	baseUploaded    int64
	lastChunkStream int64
}

// Manager coordinates S3 sidecar backup sync, periodic encrypted snapshots, GC, and restore.
type Manager struct {
	Repository        *persistence.Repository
	Storage           *storage.Store
	Logs              AppLogRecorder
	Now               func() time.Time
	BaseCtx           context.Context
	RetryBaseDelay    time.Duration
	NotifyDebounce    time.Duration
	StoreFactory      func(remotestore.S3Config) (remotestore.Store, error)
	OnLibraryRestored func(context.Context)

	notifyCh      chan struct{}
	immediateCh   chan struct{}
	configCh      chan struct{}
	uploadLimiter *uploadRateLimiter

	mu                    sync.Mutex
	config                model.BackupConfig
	remote                remotestore.Store
	s3Config              *model.S3StorageConfig
	settingsConfig        model.BackupSettingsConfig
	controlConfig         model.BackupControlConfig
	activeUploads         map[string]*activeUploadEntry
	syncMeter             throughputMeter
	syncPhase             string
	syncInProgress        bool
	syncCancel            context.CancelFunc
	lastCycleStartedAtMs  *int64
	lastCycleFinishedAtMs *int64
	nextScheduledSyncAtMs *int64
	sessionUploadedBytes  int64
	sessionUploadedFiles  int64
	lastSyncError         string
	latestSnapshot        *model.BackupSnapshotMeta
	latestSnapshotFP      string
	snapshotCacheAt       time.Time
	cachedSnapshots       []model.BackupSnapshotMeta
	task                  model.BackupTaskState
	taskRecord            model.BackupTaskRecord
	taskCancel            context.CancelFunc
	taskUserCancelled     bool
	activeOp              string
	sessionStartMs        int64
	sessionDownloaded     int64
	lastPersistAt         time.Time
	uploadedPreviews      map[string]uploadedPreviewEntry
	backgroundWg          sync.WaitGroup
}

type uploadedPreviewEntry struct {
	tempKey   string
	createdAt time.Time
}

func defaultStoreFactory(cfg remotestore.S3Config) (remotestore.Store, error) {
	store, err := remotestore.NewS3(cfg)
	if err != nil {
		return nil, fmt.Errorf("initialize S3 store: %w", err)
	}
	return store, nil
}

func NewManager(cfg model.BackupConfig, repo *persistence.Repository, store *storage.Store,
	remote remotestore.Store, now func() time.Time,
) *Manager {
	if now == nil {
		now = time.Now
	}
	settings, control, s3Cfg := seedInternalConfigs(cfg)
	if cfg.Enabled && cfg.Bucket != "" {
		cfg.S3Configured = true
	}
	if cfg.ChunkSizeBytes <= 0 {
		cfg.ChunkSizeBytes = int64(settings.ChunkSizeMiB) * 1024 * 1024
	}
	if cfg.SyncInterval <= 0 {
		cfg.SyncInterval = time.Duration(settings.SyncIntervalSeconds) * time.Second
	}
	if cfg.Concurrency <= 0 {
		cfg.Concurrency = settings.Concurrency
	}
	return &Manager{
		Repository:       repo,
		Storage:          store,
		Now:              now,
		StoreFactory:     defaultStoreFactory,
		notifyCh:         make(chan struct{}, 1),
		immediateCh:      make(chan struct{}, 1),
		configCh:         make(chan struct{}, 1),
		uploadLimiter:    newUploadRateLimiter(cfg.UploadRateLimitBytesPerSec),
		config:           cfg,
		remote:           remote,
		s3Config:         s3Cfg,
		settingsConfig:   settings,
		controlConfig:    control,
		activeUploads:    make(map[string]*activeUploadEntry),
		uploadedPreviews: make(map[string]uploadedPreviewEntry),
		task: model.BackupTaskState{
			Status:   model.BackupTaskStateIdle,
			Warnings: []model.BackupTaskIssue{},
			Failures: []model.BackupTaskIssue{},
		},
	}
}

func seedInternalConfigs(cfg model.BackupConfig) (
	model.BackupSettingsConfig, model.BackupControlConfig, *model.S3StorageConfig,
) {
	settings := DefaultBackupSettings()
	if cfg.ChunkSizeBytes > 0 {
		settings.ChunkSizeMiB = max(int(cfg.ChunkSizeBytes/(1024*1024)), 1)
	}
	if cfg.SyncInterval > 0 {
		settings.SyncIntervalSeconds = int(cfg.SyncInterval / time.Second)
	}
	if cfg.Concurrency > 0 {
		settings.Concurrency = cfg.Concurrency
	}
	if cfg.SnapshotIntervalDays >= 0 && cfg.Enabled {
		settings.SnapshotIntervalDays = cfg.SnapshotIntervalDays
	}
	if cfg.SnapshotKeep > 0 {
		settings.SnapshotKeep = cfg.SnapshotKeep
	}
	if cfg.GCGraceDays >= 0 && cfg.Enabled {
		settings.GCGraceDays = cfg.GCGraceDays
	}
	if len(cfg.MasterKey) > 0 {
		settings.EncryptionKey = hex.EncodeToString(cfg.MasterKey)
		settings.KeyID = cfg.KeyID
	}
	control := DefaultBackupControl()
	control.SyncEnabled = cfg.SyncEnabled
	control.PausedAtMs = copyInt64Ptr(cfg.PausedAtMs)
	if cfg.Enabled || cfg.UploadRateLimitBytesPerSec > 0 {
		control.UploadRateLimitBytesPerSec = cfg.UploadRateLimitBytesPerSec
	}
	var s3Cfg *model.S3StorageConfig
	if cfg.Bucket != "" {
		s3Cfg = &model.S3StorageConfig{
			Endpoint:        cfg.Endpoint,
			Region:          cfg.Region,
			Bucket:          cfg.Bucket,
			Prefix:          cfg.Prefix,
			ForcePathStyle:  cfg.ForcePathStyle,
			AccessKeyID:     cfg.AccessKeyID,
			SecretAccessKey: cfg.SecretAccessKey,
		}
	}
	return settings, control, s3Cfg
}

func (m *Manager) runtimeSnapshot() (model.BackupConfig, remotestore.Store) {
	if m == nil {
		return model.BackupConfig{}, nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.config, m.remote
}

func (m *Manager) S3Ready() bool {
	cfg, remote := m.runtimeSnapshot()
	return cfg.S3Configured && remote != nil
}

func (m *Manager) Enabled() bool {
	cfg, remote := m.runtimeSnapshot()
	return cfg.Enabled && remote != nil
}

func (m *Manager) isSyncEnabled() bool {
	cfg, remote := m.runtimeSnapshot()
	return cfg.Enabled && remote != nil && cfg.SyncEnabled
}

// Wait drains any background restore goroutines launched by HTTP triggers.
func (m *Manager) Wait() {
	if m == nil {
		return
	}
	m.backgroundWg.Wait()
}

// Notify wakes the background backup sync loop (debounced to coalesce burst library changes).
func (m *Manager) Notify() {
	if !m.isSyncEnabled() {
		return
	}
	select {
	case m.notifyCh <- struct{}{}:
	default:
	}
}

// NotifyImmediate wakes the background backup sync loop immediately without debounce delay.
func (m *Manager) NotifyImmediate() {
	if !m.isSyncEnabled() {
		return
	}
	select {
	case m.immediateCh <- struct{}{}:
	default:
	}
}

func (m *Manager) signalConfigReload() {
	if m == nil {
		return
	}
	select {
	case m.configCh <- struct{}{}:
	default:
	}
}

func (m *Manager) wrapUploadReader(ctx context.Context, r io.Reader) io.Reader {
	if m == nil || m.uploadLimiter == nil {
		return r
	}
	return &rateLimitedReader{ctx: ctx, reader: r, limiter: m.uploadLimiter}
}

// Status returns sanitized configuration, sync telemetry, object summary counts, live uploads,
// latest cached snapshot, and restore task state without blocking on remote S3 requests.
func (m *Manager) Status(ctx context.Context) (model.BackupStatusResponse, error) {
	if m == nil {
		return emptyStatusResponse(), nil
	}
	cfg, remote := m.runtimeSnapshot()
	s3Ready := cfg.S3Configured && remote != nil
	enabled := cfg.Enabled && remote != nil

	summary := model.BackupStatusSummary{}
	var dbRemainingBytes int64
	if m.Repository != nil && s3Ready {
		var err error
		summary, dbRemainingBytes, err = m.Repository.BackupStatusSummaryWithRemaining(ctx)
		if err != nil {
			return model.BackupStatusResponse{}, fmt.Errorf("read backup status summary: %w", err)
		}
	}

	now := m.Now()
	m.mu.Lock()
	active, inFlightChunkBytes := m.snapshotActiveUploadsLocked(now)
	totalRate := m.syncMeter.bytesPerSecond(now)
	if len(active) == 0 {
		totalRate = 0
	}
	remaining := max(dbRemainingBytes-inFlightChunkBytes, 0)
	var eta *int64
	if totalRate > 0 && remaining > 0 {
		secs := max((remaining+totalRate-1)/totalRate, 1)
		eta = &secs
	}
	syncState := m.effectiveSyncStateLocked(enabled, cfg.SyncEnabled)
	syncStatus := model.BackupSyncStatus{
		Enabled:               cfg.SyncEnabled,
		PausedAtMs:            copyInt64Ptr(cfg.PausedAtMs),
		State:                 syncState,
		BytesPerSecond:        totalRate,
		RemainingBytes:        remaining,
		ETASeconds:            eta,
		LastCycleStartedAtMs:  copyInt64Ptr(m.lastCycleStartedAtMs),
		LastCycleFinishedAtMs: copyInt64Ptr(m.lastCycleFinishedAtMs),
		NextScheduledSyncAtMs: copyInt64Ptr(m.nextScheduledSyncAtMs),
		SessionUploadedBytes:  m.sessionUploadedBytes,
		SessionUploadedFiles:  m.sessionUploadedFiles,
	}
	lastErr := m.lastSyncError
	taskCopy := cloneTaskState(m.task)
	var latest *model.BackupSnapshotMeta
	if m.latestSnapshot != nil {
		c := *m.latestSnapshot
		latest = &c
	}
	m.mu.Unlock()

	return model.BackupStatusResponse{
		Enabled:                    enabled,
		S3Configured:               s3Ready,
		HasSecretAccessKey:         cfg.SecretAccessKey != "",
		HasEncryptionKey:           len(cfg.MasterKey) > 0,
		Endpoint:                   cfg.Endpoint,
		Region:                     cfg.Region,
		Bucket:                     cfg.Bucket,
		Prefix:                     cfg.Prefix,
		ForcePathStyle:             cfg.ForcePathStyle,
		AccessKeyID:                cfg.AccessKeyID,
		KeyID:                      cfg.KeyID,
		ChunkSizeBytes:             cfg.ChunkSizeBytes,
		SyncIntervalSeconds:        int64(cfg.SyncInterval / time.Second),
		Concurrency:                cfg.Concurrency,
		UploadRateLimitBytesPerSec: cfg.UploadRateLimitBytesPerSec,
		SnapshotIntervalDays:       cfg.SnapshotIntervalDays,
		SnapshotKeep:               cfg.SnapshotKeep,
		GCGraceDays:                cfg.GCGraceDays,
		Summary:                    summary,
		Sync:                       syncStatus,
		ActiveUploads:              active,
		LatestSnapshot:             latest,
		LastSyncError:              lastErr,
		Task:                       taskCopy,
	}, nil
}

func emptyStatusResponse() model.BackupStatusResponse {
	settings := DefaultBackupSettings()
	control := DefaultBackupControl()
	return model.BackupStatusResponse{
		ChunkSizeBytes:             int64(settings.ChunkSizeMiB) * 1024 * 1024,
		SyncIntervalSeconds:        int64(settings.SyncIntervalSeconds),
		Concurrency:                settings.Concurrency,
		UploadRateLimitBytesPerSec: control.UploadRateLimitBytesPerSec,
		SnapshotIntervalDays:       settings.SnapshotIntervalDays,
		SnapshotKeep:               settings.SnapshotKeep,
		GCGraceDays:                settings.GCGraceDays,
		Sync: model.BackupSyncStatus{
			State: model.BackupSyncStateUnconfigured,
		},
		ActiveUploads: []model.BackupActiveUpload{},
		Task:          idleTaskState(),
	}
}

func (m *Manager) snapshotActiveUploadsLocked(now time.Time) ([]model.BackupActiveUpload, int64) {
	active := make([]model.BackupActiveUpload, 0, len(m.activeUploads))
	var inFlightChunkBytes int64
	for _, entry := range m.activeUploads {
		item := entry.info
		item.BytesPerSecond = entry.meter.bytesPerSecond(now)
		active = append(active, item)
		inFlightChunkBytes += entry.info.ChunkUploadedBytes
	}
	slices.SortFunc(active, func(a, b model.BackupActiveUpload) int {
		return strings.Compare(a.StorageKey, b.StorageKey)
	})
	return active, inFlightChunkBytes
}

func (m *Manager) effectiveSyncStateLocked(enabled, syncEnabled bool) string {
	if !enabled {
		return model.BackupSyncStateUnconfigured
	}
	if m.task.Status == model.BackupTaskStateRunning {
		return model.BackupSyncStateBlockedByTask
	}
	if !syncEnabled {
		return model.BackupSyncStatePaused
	}
	if m.syncInProgress && m.syncPhase != "" {
		return m.syncPhase
	}
	return model.BackupSyncStateIdle
}

// ListObjects returns a paginated admin table view of backup_object_tab (capped at the latest 2,000 rows).
func (m *Manager) ListObjects(ctx context.Context, q model.BackupObjectQuery,
) (model.BackupObjectPage, error) {
	if !m.S3Ready() {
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
	if !m.isSyncEnabled() {
		return 0, fmt.Errorf("trigger backup sync: %w", ErrBackupSyncPaused)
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

// CancelTask cancels an active restore background task if one is running.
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

func (m *Manager) isExclusiveOpActiveLocked() bool {
	return m.task.Status == model.BackupTaskStateRunning || m.activeOp != ""
}

func (m *Manager) isExclusiveOpActive() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.isExclusiveOpActiveLocked()
}

func (m *Manager) beginExclusiveOp(op string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.isExclusiveOpActiveLocked() {
		return false
	}
	m.activeOp = op
	return true
}

func (m *Manager) endExclusiveOp(op string) {
	m.mu.Lock()
	if m.activeOp == op {
		m.activeOp = ""
	}
	m.mu.Unlock()
}

func (m *Manager) isCancelled(ctx context.Context, err error) bool {
	return ctx.Err() != nil ||
		(m.BaseCtx != nil && m.BaseCtx.Err() != nil) ||
		errors.Is(err, context.Canceled)
}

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
	m.latestSnapshot = nil
	m.latestSnapshotFP = ""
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
	dst.StartedAtMs = copyInt64Ptr(src.StartedAtMs)
	dst.UpdatedAtMs = copyInt64Ptr(src.UpdatedAtMs)
	dst.FinishedAtMs = copyInt64Ptr(src.FinishedAtMs)
	return dst
}

func copyInt64Ptr(src *int64) *int64 {
	if src == nil {
		return nil
	}
	v := *src
	return &v
}
