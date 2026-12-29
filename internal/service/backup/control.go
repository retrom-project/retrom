package backup

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"retrom/internal/format/backupcrypto"
	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/remotestore"
)

const s3TestTimeout = 15 * time.Second

// LoadPersistedConfig loads S3 storage, backup settings, and sync control records from app_kv_tab,
// initializes the S3 client when configured, and resets stale uploading rows left by a crash.
func (m *Manager) LoadPersistedConfig(ctx context.Context) error {
	if m == nil || m.Repository == nil {
		return nil
	}
	var s3Ptr *model.S3StorageConfig
	if rec, found, err := persistence.GetKV(ctx, m.Repository, model.KVStorageS3); err != nil {
		return fmt.Errorf("load storage.s3 config: %w", err)
	} else if found {
		v := rec.Value
		s3Ptr = &v
	}

	settings := DefaultBackupSettings()
	if rec, found, err := persistence.GetKV(ctx, m.Repository, model.KVBackupConfig); err != nil {
		return fmt.Errorf("load backup.config: %w", err)
	} else if found {
		settings = rec.Value
	}

	control := DefaultBackupControl()
	if rec, found, err := persistence.GetKV(ctx, m.Repository, model.KVBackupControl); err != nil {
		return fmt.Errorf("load backup.control: %w", err)
	} else if found {
		control = rec.Value
	}

	assembled, err := AssembleBackupConfig(s3Ptr, &settings, &control)
	if err != nil {
		return fmt.Errorf("assemble persisted backup config: %w", err)
	}

	var remote remotestore.Store
	if assembled.S3Configured {
		remote, err = m.buildStore(assembled)
		if err != nil {
			return err
		}
	}

	if _, resetErr := m.Repository.ResetUploadingBackupObjects(ctx, m.Now().UnixMilli()); resetErr != nil {
		slog.Warn("reset stale uploading backup objects on startup", "error", resetErr)
	}

	m.mu.Lock()
	m.s3Config = s3Ptr
	m.settingsConfig = settings
	m.controlConfig = control
	m.config = assembled
	m.remote = remote
	m.mu.Unlock()

	m.uploadLimiter.SetRate(assembled.UploadRateLimitBytesPerSec)
	if assembled.S3Configured {
		slog.Info("S3 sidecar backup config loaded",
			"bucket", assembled.Bucket, "prefix", assembled.Prefix,
			"hasKey", assembled.Enabled, "syncEnabled", assembled.SyncEnabled)
	}
	return nil
}

// TestS3Config validates S3 connectivity and prefix read permission without mutating persisted state.
// If secretAccessKey is blank, the stored secret is reused only when endpoint and accessKeyId match
// the saved configuration so stored credentials cannot be sent to a different endpoint.
func (m *Manager) TestS3Config(ctx context.Context, input model.S3StorageConfigInput,
) (model.BackupS3TestResult, error) {
	resolved, err := m.resolveS3TestConfig(input)
	if err != nil {
		return model.BackupS3TestResult{}, err
	}
	store, err := m.newStoreFromS3(resolved)
	if err != nil {
		return model.BackupS3TestResult{
			OK:      false,
			Message: err.Error(),
		}, nil
	}
	probeCtx, cancel := context.WithTimeout(ctx, s3TestTimeout)
	defer cancel()

	start := m.Now()
	objects, listErr := store.ListObjects(probeCtx, backupcrypto.SnapshotsPrefix(resolved.Prefix))
	latency := max(m.Now().Sub(start).Milliseconds(), 0)
	if listErr != nil {
		return model.BackupS3TestResult{
			OK:        false,
			LatencyMs: latency,
			Message:   listErr.Error(),
		}, nil
	}
	var snapCount int64
	for _, obj := range objects {
		if _, _, ok := backupcrypto.ParseSnapshotObjectKey(obj.Key); ok {
			snapCount++
		}
	}
	return model.BackupS3TestResult{
		OK:            true,
		SnapshotCount: snapCount,
		LatencyMs:     latency,
		Message:       "S3 存储连接成功",
	}, nil
}

func (m *Manager) resolveS3TestConfig(input model.S3StorageConfigInput) (model.S3StorageConfig, error) {
	candidate := model.S3StorageConfig{
		Endpoint:        strings.TrimSpace(input.Endpoint),
		Region:          strings.TrimSpace(input.Region),
		Bucket:          strings.TrimSpace(input.Bucket),
		Prefix:          strings.Trim(strings.TrimSpace(input.Prefix), "/"),
		ForcePathStyle:  input.ForcePathStyle,
		AccessKeyID:     strings.TrimSpace(input.AccessKeyID),
		SecretAccessKey: strings.TrimSpace(input.SecretAccessKey),
	}
	if candidate.SecretAccessKey == "" {
		m.mu.Lock()
		saved := m.s3Config
		m.mu.Unlock()
		if saved != nil && saved.SecretAccessKey != "" &&
			candidate.Endpoint == saved.Endpoint && candidate.AccessKeyID == saved.AccessKeyID {
			candidate.SecretAccessKey = saved.SecretAccessKey
		}
	}
	return NormalizeS3StorageConfig(candidate)
}

// SaveS3Config persists storage.s3 in app_kv_tab and hot-reloads the S3 client.
func (m *Manager) SaveS3Config(ctx context.Context, actorUserID string,
	input model.S3StorageConfigInput,
) (model.BackupStatusResponse, error) {
	if m.isTaskRunning() {
		return model.BackupStatusResponse{}, fmt.Errorf("save S3 config: %w", ErrBackupBusy)
	}
	prevS3, settings, control := m.snapshotControlConfigs()
	normS3, err := normalizeS3SaveCandidate(input, prevS3)
	if err != nil {
		return model.BackupStatusResponse{}, err
	}
	targetChanged := isS3TargetChanged(prevS3, normS3)
	if targetChanged {
		if guardErr := m.guardTargetChange(ctx, input.ResetSyncIndex); guardErr != nil {
			return model.BackupStatusResponse{}, guardErr
		}
	}
	assembled, remote, err := m.assembleAndBuildStore(&normS3, &settings, &control)
	if err != nil {
		return model.BackupStatusResponse{}, err
	}
	resetIdx := targetChanged && input.ResetSyncIndex
	if err = m.commitS3Config(ctx, actorUserID, normS3, assembled, remote, resetIdx); err != nil {
		return model.BackupStatusResponse{}, err
	}
	return m.Status(ctx)
}

func (m *Manager) snapshotControlConfigs() (
	*model.S3StorageConfig, model.BackupSettingsConfig, model.BackupControlConfig,
) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.s3Config, m.settingsConfig, m.controlConfig
}

func normalizeS3SaveCandidate(input model.S3StorageConfigInput, prevS3 *model.S3StorageConfig,
) (model.S3StorageConfig, error) {
	candidate := model.S3StorageConfig{
		Endpoint:        strings.TrimSpace(input.Endpoint),
		Region:          strings.TrimSpace(input.Region),
		Bucket:          strings.TrimSpace(input.Bucket),
		Prefix:          strings.Trim(strings.TrimSpace(input.Prefix), "/"),
		ForcePathStyle:  input.ForcePathStyle,
		AccessKeyID:     strings.TrimSpace(input.AccessKeyID),
		SecretAccessKey: strings.TrimSpace(input.SecretAccessKey),
	}
	if candidate.SecretAccessKey == "" && prevS3 != nil {
		candidate.SecretAccessKey = prevS3.SecretAccessKey
	}
	return NormalizeS3StorageConfig(candidate)
}

func isS3TargetChanged(prev *model.S3StorageConfig, next model.S3StorageConfig) bool {
	return prev != nil &&
		(prev.Endpoint != next.Endpoint || prev.Bucket != next.Bucket || prev.Prefix != next.Prefix)
}

func (m *Manager) assembleAndBuildStore(s3Cfg *model.S3StorageConfig,
	settings *model.BackupSettingsConfig, control *model.BackupControlConfig,
) (model.BackupConfig, remotestore.Store, error) {
	assembled, err := AssembleBackupConfig(s3Cfg, settings, control)
	if err != nil {
		return model.BackupConfig{}, nil, err
	}
	remote, err := m.buildStore(assembled)
	if err != nil {
		return model.BackupConfig{}, nil, err
	}
	return assembled, remote, nil
}

func (m *Manager) commitS3Config(ctx context.Context, actorUserID string, normS3 model.S3StorageConfig,
	assembled model.BackupConfig, remote remotestore.Store, resetIndex bool,
) error {
	m.cancelActiveSync()
	if resetIndex {
		if err := m.Repository.ClearAllBackupSyncIndex(ctx); err != nil {
			return fmt.Errorf("reset sync index on S3 target change: %w", err)
		}
	}
	if _, err := persistence.SetKV(ctx, m.Repository, model.KVStorageS3,
		normS3, actorUserID, m.Now().UnixMilli()); err != nil {
		return fmt.Errorf("save storage.s3: %w", err)
	}
	savedCopy := normS3
	m.mu.Lock()
	m.s3Config = &savedCopy
	m.config = assembled
	m.remote = remote
	m.lastSyncError = ""
	m.mu.Unlock()

	m.invalidateSnapshotCache()
	m.signalConfigReload()
	if assembled.Enabled && assembled.SyncEnabled {
		m.NotifyImmediate()
	}
	return nil
}

func (m *Manager) guardTargetChange(ctx context.Context, resetIndex bool) error {
	hasSynced, err := m.Repository.HasActiveSyncedOrUploadingObjects(ctx)
	if err != nil {
		return fmt.Errorf("check existing sync objects before changing S3 target: %w", err)
	}
	if hasSynced && !resetIndex {
		return fmt.Errorf("change S3 target: %w", ErrBackupTargetChangeRequiresReset)
	}
	return nil
}

// SaveBackupSettings persists backup.config (master encryption key and policy parameters) in app_kv_tab.
func (m *Manager) SaveBackupSettings(ctx context.Context, actorUserID string,
	input model.BackupSettingsInput,
) (model.BackupStatusResponse, error) {
	if m.isTaskRunning() {
		return model.BackupStatusResponse{}, fmt.Errorf("save backup settings: %w", ErrBackupBusy)
	}
	m.mu.Lock()
	s3Ptr := m.s3Config
	prevSettings := m.settingsConfig
	control := m.controlConfig
	m.mu.Unlock()

	candidate := model.BackupSettingsConfig{
		EncryptionKey:        strings.TrimSpace(input.EncryptionKey),
		ChunkSizeMiB:         input.ChunkSizeMiB,
		SyncIntervalSeconds:  input.SyncIntervalSeconds,
		Concurrency:          input.Concurrency,
		SnapshotIntervalDays: input.SnapshotIntervalDays,
		SnapshotKeep:         input.SnapshotKeep,
		GCGraceDays:          input.GCGraceDays,
	}
	if candidate.EncryptionKey == "" {
		candidate.EncryptionKey = prevSettings.EncryptionKey
	}
	if candidate.EncryptionKey == "" {
		return model.BackupStatusResponse{}, fmt.Errorf("encryptionKey is required: %w", model.ErrInvalid)
	}
	normSettings, _, err := NormalizeBackupSettings(candidate)
	if err != nil {
		return model.BackupStatusResponse{}, err
	}
	if m.Repository != nil {
		conflict, chkErr := m.Repository.HasBackupObjectsWithDifferentKeyID(ctx, normSettings.KeyID)
		if chkErr != nil {
			return model.BackupStatusResponse{}, fmt.Errorf("check key change conflict: %w", chkErr)
		}
		if conflict {
			return model.BackupStatusResponse{}, fmt.Errorf("change encryption key: %w", ErrBackupKeyChangeConflict)
		}
	}

	assembled, err := AssembleBackupConfig(s3Ptr, &normSettings, &control)
	if err != nil {
		return model.BackupStatusResponse{}, err
	}
	if _, err = persistence.SetKV(ctx, m.Repository, model.KVBackupConfig,
		normSettings, actorUserID, m.Now().UnixMilli()); err != nil {
		return model.BackupStatusResponse{}, fmt.Errorf("save backup.config: %w", err)
	}

	m.mu.Lock()
	m.settingsConfig = normSettings
	m.config = assembled
	m.mu.Unlock()

	m.invalidateSnapshotCache()
	m.signalConfigReload()
	if assembled.Enabled && assembled.SyncEnabled {
		m.NotifyImmediate()
	}
	return m.Status(ctx)
}

// UpdateControl updates runtime sync enable/pause state and/or aggregate upload bandwidth limit,
// persisting to app_kv_tab ("backup.control") and taking effect immediately without restart.
func (m *Manager) UpdateControl(ctx context.Context, actorUserID string,
	input model.BackupControlInput,
) (model.BackupStatusResponse, error) {
	if input.SyncEnabled == nil && input.UploadRateLimitBytesPerSec == nil {
		return model.BackupStatusResponse{}, fmt.Errorf("empty backup control update: %w", model.ErrInvalid)
	}
	s3Ptr, settings, curControl, wasEnabled := m.snapshotForControlUpdate()
	nowMs := m.Now().UnixMilli()
	normControl, err := buildNextControlConfig(curControl, input, wasEnabled, nowMs)
	if err != nil {
		return model.BackupStatusResponse{}, err
	}
	assembled, err := AssembleBackupConfig(s3Ptr, &settings, &normControl)
	if err != nil {
		return model.BackupStatusResponse{}, err
	}
	if _, err = persistence.SetKV(ctx, m.Repository, model.KVBackupControl,
		normControl, actorUserID, nowMs); err != nil {
		return model.BackupStatusResponse{}, fmt.Errorf("save backup.control: %w", err)
	}
	m.applyControlUpdate(ctx, normControl, assembled, nowMs)
	return m.Status(ctx)
}

func (m *Manager) snapshotForControlUpdate() (
	*model.S3StorageConfig, model.BackupSettingsConfig, model.BackupControlConfig, bool,
) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.s3Config, m.settingsConfig, m.controlConfig, m.config.Enabled && m.remote != nil
}

func buildNextControlConfig(cur model.BackupControlConfig, input model.BackupControlInput,
	wasEnabled bool, nowMs int64,
) (model.BackupControlConfig, error) {
	next := cur
	if input.SyncEnabled != nil {
		if *input.SyncEnabled && !wasEnabled {
			return model.BackupControlConfig{}, fmt.Errorf("enable backup sync: %w", ErrBackupDisabled)
		}
		next.SyncEnabled = *input.SyncEnabled
		if *input.SyncEnabled {
			next.PausedAtMs = nil
		} else if cur.SyncEnabled || next.PausedAtMs == nil {
			paused := nowMs
			next.PausedAtMs = &paused
		}
	}
	if input.UploadRateLimitBytesPerSec != nil {
		next.UploadRateLimitBytesPerSec = *input.UploadRateLimitBytesPerSec
	}
	return NormalizeBackupControl(next)
}

func (m *Manager) applyControlUpdate(ctx context.Context, normControl model.BackupControlConfig,
	assembled model.BackupConfig, nowMs int64,
) {
	m.mu.Lock()
	syncChanged := m.controlConfig.SyncEnabled != normControl.SyncEnabled
	m.controlConfig = normControl
	m.config = assembled
	if syncChanged {
		m.lastSyncError = ""
	}
	if !normControl.SyncEnabled {
		m.nextScheduledSyncAtMs = nil
		m.syncMeter.reset()
	}
	m.mu.Unlock()

	m.uploadLimiter.SetRate(normControl.UploadRateLimitBytesPerSec)
	if !normControl.SyncEnabled {
		m.cancelActiveSync()
		if m.Repository != nil {
			if _, resetErr := m.Repository.ResetUploadingBackupObjects(ctx, nowMs); resetErr != nil {
				slog.Warn("reset uploading backup objects on pause", "error", resetErr)
			}
		}
	}
	m.signalConfigReload()
	if normControl.SyncEnabled && assembled.Enabled {
		m.NotifyImmediate()
	}
}

func (m *Manager) cancelActiveSync() {
	if m == nil {
		return
	}
	m.mu.Lock()
	cancel := m.syncCancel
	m.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (m *Manager) buildStore(cfg model.BackupConfig) (remotestore.Store, error) {
	return m.newStoreFromS3(model.S3StorageConfig{
		Endpoint:        cfg.Endpoint,
		Region:          cfg.Region,
		Bucket:          cfg.Bucket,
		Prefix:          cfg.Prefix,
		ForcePathStyle:  cfg.ForcePathStyle,
		AccessKeyID:     cfg.AccessKeyID,
		SecretAccessKey: cfg.SecretAccessKey,
	})
}

func (m *Manager) newStoreFromS3(s3Cfg model.S3StorageConfig) (remotestore.Store, error) {
	factory := m.StoreFactory
	if factory == nil {
		factory = defaultStoreFactory
	}
	return factory(remotestore.S3Config{
		Endpoint:        s3Cfg.Endpoint,
		Region:          s3Cfg.Region,
		Bucket:          s3Cfg.Bucket,
		AccessKeyID:     s3Cfg.AccessKeyID,
		SecretAccessKey: s3Cfg.SecretAccessKey,
		ForcePathStyle:  s3Cfg.ForcePathStyle,
	})
}
