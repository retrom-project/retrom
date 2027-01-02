package backup

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"time"

	"github.com/google/uuid"

	"retrom/internal/model"
)

const (
	taskPersistThrottle = 2 * time.Second
	taskPersistTimeout  = 5 * time.Second
)

// RecoverPersistedTask loads the last persisted restore/repair task on backend startup,
// prunes orphaned work/backup-restore/ staging directories, and automatically resumes any
// task that was interrupted while status=running.
func (m *Manager) RecoverPersistedTask(ctx context.Context) error {
	if m == nil || m.Repository == nil || m.Storage == nil {
		return nil
	}
	rec, found, err := m.Repository.LoadBackupTask(ctx)
	if err != nil {
		return fmt.Errorf("load persisted backup task: %w", err)
	}
	if !found {
		if pruneErr := m.Storage.PruneBackupRestoreDirs(nil); pruneErr != nil {
			slog.Warn("prune orphaned backup restore dirs", "error", pruneErr)
		}
		return nil
	}
	if rec.State.Status != model.BackupTaskStateRunning {
		m.mu.Lock()
		m.task = cloneTaskState(rec.State)
		m.taskRecord = rec
		m.mu.Unlock()
		if pruneErr := m.Storage.PruneBackupRestoreDirs(nil); pruneErr != nil {
			slog.Warn("prune completed backup restore dirs", "error", pruneErr)
		}
		return nil
	}
	if !m.Enabled() {
		now := m.Now().UnixMilli()
		rec.State.Status = model.BackupTaskStateFailed
		rec.State.FinishedAtMs = &now
		rec.State.UpdatedAtMs = &now
		rec.State.LastError = "S3 备份配置未启用，无法自动续跑中断的任务"
		m.mu.Lock()
		m.task = cloneTaskState(rec.State)
		m.taskRecord = rec
		m.mu.Unlock()
		if saveErr := m.Repository.SaveBackupTask(ctx, rec); saveErr != nil {
			slog.Warn("save disabled interrupted backup task", "error", saveErr)
		}
		m.recordAppLog(ctx, model.AppLogLevelWarn, "restore_recovery_blocked", rec.JobID,
			"备份配置未启用，无法自动续跑中断的重建任务", rec.State.LastError,
			"restore_recovery_blocked|"+rec.JobID)
		_ = m.Storage.PruneBackupRestoreDirs(nil)
		return nil
	}
	keep := map[string]struct{}{}
	if model.UUID(rec.JobID) {
		keep[rec.JobID] = struct{}{}
	}
	if pruneErr := m.Storage.PruneBackupRestoreDirs(keep); pruneErr != nil {
		slog.Warn("prune unrelated backup restore dirs", "error", pruneErr)
	}
	slog.Info("auto-resuming interrupted backup task", "kind", rec.State.Kind, "jobId", rec.JobID)
	m.launchResumedTask(ctx, rec)
	return nil
}

func (m *Manager) launchResumedTask(ctx context.Context, rec model.BackupTaskRecord) {
	if !model.UUID(rec.JobID) {
		rec.JobID = uuid.NewString()
	}
	runCtx, cancel := m.detachedTaskContext(ctx)
	now := m.Now().UnixMilli()
	rec.State.UpdatedAtMs = &now
	rec.State.BytesPerSecond = 0

	m.mu.Lock()
	m.task = cloneTaskState(rec.State)
	m.taskRecord = rec
	m.taskCancel = cancel
	m.taskUserCancelled = false
	m.sessionStartMs = now
	m.sessionDownloaded = 0
	m.lastPersistAt = m.Now()
	m.mu.Unlock()

	m.backgroundWg.Add(1)
	go func() {
		defer m.backgroundWg.Done()
		defer cancel()
		var execErr error
		switch rec.State.Kind {
		case model.BackupTaskKindRestore:
			execErr = m.resumeRestoreJob(runCtx, rec)
		default:
			execErr = fmt.Errorf("unknown backup task kind %q: %w", rec.State.Kind, model.ErrInvalid)
		}
		m.finishTask(runCtx, execErr)
	}()
}

func (m *Manager) resumeRestoreJob(ctx context.Context, rec model.BackupTaskRecord) error {
	snapKey, err := m.ensurePersistedSnapshotForJob(ctx, rec)
	if err != nil {
		return err
	}
	return m.executeRestoreFromPersistedFile(ctx, rec.JobID, rec.AdminUserID, snapKey, rec.SkipMissingAttachments)
}

func (m *Manager) ensurePersistedSnapshotForJob(ctx context.Context, rec model.BackupTaskRecord) (string, error) {
	if rec.SnapshotFileKey != "" {
		abs, absErr := m.Storage.BackupRestoreAbsolutePath(rec.SnapshotFileKey)
		if absErr == nil {
			if info, statErr := os.Stat(abs); statErr == nil && info.Mode().IsRegular() {
				return rec.SnapshotFileKey, nil
			}
		}
	}
	if rec.Source != "s3" || rec.SnapshotID == "" {
		return "", fmt.Errorf("persisted snapshot file missing for resumed upload restore: %w", ErrSnapshotCorrupt)
	}
	snapKey, err := m.downloadS3SnapshotToJobDir(ctx, rec.JobID, rec.SnapshotID)
	if err != nil {
		return "", err
	}
	m.mu.Lock()
	m.taskRecord.SnapshotFileKey = snapKey
	m.mu.Unlock()
	m.persistTaskSnapshot(ctx, true)
	return snapKey, nil
}

// DismissTask clears a terminal (non-running) backup restore/repair task record back to idle.
func (m *Manager) DismissTask(ctx context.Context) error {
	m.mu.Lock()
	if m.task.Status == model.BackupTaskStateRunning || m.activeOp == backupOpRestore {
		m.mu.Unlock()
		return fmt.Errorf("dismiss backup task: %w", ErrBackupBusy)
	}
	oldJobID := m.taskRecord.JobID
	m.task = idleTaskState()
	m.taskRecord = model.BackupTaskRecord{State: idleTaskState()}
	m.sessionDownloaded = 0
	m.sessionStartMs = 0
	m.mu.Unlock()

	if m.Repository != nil {
		if err := m.Repository.DeleteBackupTask(ctx); err != nil {
			return fmt.Errorf("delete persisted backup task: %w", err)
		}
	}
	if m.Storage != nil && model.UUID(oldJobID) {
		if err := m.Storage.RemoveBackupRestoreDir(oldJobID); err != nil {
			slog.Warn("remove dismissed backup restore dir", "jobId", oldJobID, "error", err)
		}
	}
	return nil
}

func idleTaskState() model.BackupTaskState {
	return model.BackupTaskState{
		Status:   model.BackupTaskStateIdle,
		Warnings: []model.BackupTaskIssue{},
		Failures: []model.BackupTaskIssue{},
	}
}

func (m *Manager) beginTaskWithRecord(ctx context.Context, rec model.BackupTaskRecord,
	cancel context.CancelFunc,
) error {
	m.mu.Lock()
	if m.task.Status == model.BackupTaskStateRunning ||
		(m.activeOp != "" && m.activeOp != backupOpRestore) {
		m.mu.Unlock()
		return fmt.Errorf("start %s task: %w", rec.State.Kind, ErrBackupBusy)
	}
	m.activeOp = ""
	prevJobID := m.taskRecord.JobID
	now := m.Now().UnixMilli()
	rec.State.Status = model.BackupTaskStateRunning
	rec.State.StartedAtMs = &now
	rec.State.UpdatedAtMs = &now
	rec.State.FinishedAtMs = nil
	rec.State.Warnings = []model.BackupTaskIssue{}
	rec.State.Failures = []model.BackupTaskIssue{}
	m.task = cloneTaskState(rec.State)
	m.taskRecord = rec
	m.taskCancel = cancel
	m.taskUserCancelled = false
	m.sessionStartMs = now
	m.sessionDownloaded = 0
	m.lastPersistAt = time.Time{}
	m.mu.Unlock()

	m.cancelActiveSync()
	if m.Storage != nil && model.UUID(prevJobID) && prevJobID != rec.JobID {
		_ = m.Storage.RemoveBackupRestoreDir(prevJobID)
	}
	m.persistTaskSnapshot(ctx, true)
	return nil
}

func (m *Manager) isShutdownInterruption(runCtx context.Context, fatalErr error) bool {
	if fatalErr == nil {
		return false
	}
	m.mu.Lock()
	userCancelled := m.taskUserCancelled
	m.mu.Unlock()
	if userCancelled {
		return false
	}
	return m.BaseCtx != nil && m.BaseCtx.Err() != nil && (errors.Is(fatalErr, context.Canceled) || runCtx.Err() != nil)
}

func (m *Manager) finishTask(ctx context.Context, fatalErr error) {
	if m.isShutdownInterruption(ctx, fatalErr) {
		m.mu.Lock()
		now := m.Now().UnixMilli()
		m.task.UpdatedAtMs = &now
		m.task.BytesPerSecond = 0
		m.taskCancel = nil
		m.mu.Unlock()
		// Keep status=running and work/backup-restore/<jobId> intact so startup auto-resumes.
		m.persistTaskSnapshot(ctx, true)
		return
	}

	m.mu.Lock()
	now := m.Now().UnixMilli()
	jobID := m.taskRecord.JobID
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
	finalState := cloneTaskState(m.task)
	m.mu.Unlock()

	m.recordFinishedTaskLog(ctx, jobID, finalState, fatalErr)
	m.persistTaskSnapshot(ctx, true)
	m.signalConfigReload()
	if m.OnLibraryRestored != nil && (finalState.CompletedItems > 0 ||
		finalState.Status == model.BackupTaskStateCompleted ||
		finalState.Status == model.BackupTaskStateCompletedWithIssues) {
		m.OnLibraryRestored(context.WithoutCancel(ctx))
	}
	if m.Storage != nil && model.UUID(jobID) {
		if rmErr := m.Storage.RemoveBackupRestoreDir(jobID); rmErr != nil {
			slog.Warn("cleanup finished backup restore dir", "jobId", jobID, "error", rmErr)
		}
	}
}

func (m *Manager) recordFinishedTaskLog(ctx context.Context, jobID string,
	state model.BackupTaskState, fatalErr error,
) {
	switch state.Status {
	case model.BackupTaskStateFailed:
		m.recordBackupErrorLog(ctx, model.AppLogLevelError, "restore_failed", "游戏库重建任务失败", jobID, fatalErr)
	case model.BackupTaskStateCompletedWithIssues:
		summary := fmt.Sprintf("游戏库重建完成但存在异常（失败 %d 项，告警 %d 项）",
			state.FailedItems, state.WarningItems)
		detail := formatTaskIssuesForLog(state.Failures, state.Warnings)
		m.recordAppLog(ctx, model.AppLogLevelWarn, "restore_completed_with_issues", jobID,
			summary, detail, "restore_completed_with_issues|"+jobID)
	}
}

func (m *Manager) persistTaskSnapshot(ctx context.Context, force bool) {
	if m.Repository == nil {
		return
	}
	m.mu.Lock()
	nowTime := m.Now()
	if !force && !m.lastPersistAt.IsZero() && nowTime.Sub(m.lastPersistAt) < taskPersistThrottle {
		m.mu.Unlock()
		return
	}
	if m.task.Status == model.BackupTaskStateIdle {
		m.mu.Unlock()
		return
	}
	rec := m.taskRecord
	rec.State = cloneTaskState(m.task)
	m.lastPersistAt = nowTime
	m.mu.Unlock()

	saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), taskPersistTimeout)
	defer cancel()
	if err := m.Repository.SaveBackupTask(saveCtx, rec); err != nil {
		slog.Warn("persist backup task state", "jobId", rec.JobID, "status", rec.State.Status, "error", err)
	}
}

func upsertTaskIssue(list *[]model.BackupTaskIssue, counter *int64, issue model.BackupTaskIssue) {
	for idx, existing := range *list {
		if existing.Category == issue.Category &&
			existing.ItemID == issue.ItemID &&
			existing.StorageKey == issue.StorageKey &&
			existing.Reason == issue.Reason {
			(*list)[idx] = issue
			return
		}
	}
	*counter++
	if len(*list) < maxTaskIssuesStored {
		*list = append(*list, issue)
	}
}
