package persistence

import (
	"context"

	"retrom/internal/model"
)

// LoadBackupTask returns the persisted backup restore task record from app_kv_tab, if any.
func (r *Repository) LoadBackupTask(ctx context.Context) (model.BackupTaskRecord, bool, error) {
	entry, found, err := GetKV(ctx, r, model.KVBackupRestoreTask)
	if err != nil || !found {
		return model.BackupTaskRecord{}, found, err
	}
	rec := entry.Value
	if rec.State.Warnings == nil {
		rec.State.Warnings = []model.BackupTaskIssue{}
	}
	if rec.State.Failures == nil {
		rec.State.Failures = []model.BackupTaskIssue{}
	}
	return rec, true, nil
}

// SaveBackupTask persists the active or terminal backup task record atomically in app_kv_tab.
func (r *Repository) SaveBackupTask(ctx context.Context, rec model.BackupTaskRecord) error {
	if rec.State.Warnings == nil {
		rec.State.Warnings = []model.BackupTaskIssue{}
	}
	if rec.State.Failures == nil {
		rec.State.Failures = []model.BackupTaskIssue{}
	}
	nowMs := int64(0)
	if rec.State.UpdatedAtMs != nil {
		nowMs = *rec.State.UpdatedAtMs
	} else if rec.State.StartedAtMs != nil {
		nowMs = *rec.State.StartedAtMs
	}
	_, err := SetKV(ctx, r, model.KVBackupRestoreTask, rec, rec.AdminUserID, nowMs)
	return err
}

// DeleteBackupTask removes the persisted backup task record from app_kv_tab when dismissed.
func (r *Repository) DeleteBackupTask(ctx context.Context) error {
	return DeleteKV(ctx, r, model.KVBackupRestoreTask)
}
