package persistence

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	"retrom/internal/model"
)

const activeBackupTaskSlot = "active"

// LoadBackupTask returns the persisted backup restore/repair task record, if any.
func (r *Repository) LoadBackupTask(ctx context.Context) (model.BackupTaskRecord, bool, error) {
	var rec model.BackupTaskRecord
	var warningsJSON, failuresJSON string
	err := r.db.QueryRow(ctx, `SELECT
 job_id,kind,status,source,snapshot_id,snapshot_file_key,admin_user_id,
 skip_missing_attachments,verify_sha256,
 started_at_ms,updated_at_ms,finished_at_ms,
 total_items,completed_items,skipped_items,warning_items,failed_items,
 total_bytes,processed_bytes,current_item,current_file,current_chunk,total_chunks,
 warnings_json,failures_json,last_error
 FROM backup_task_tab WHERE slot=$1`, activeBackupTaskSlot).Scan(
		&rec.JobID, &rec.State.Kind, &rec.State.Status, &rec.Source,
		&rec.SnapshotID, &rec.SnapshotFileKey, &rec.AdminUserID,
		&rec.SkipMissingAttachments, &rec.VerifySHA256,
		&rec.State.StartedAtMs, &rec.State.UpdatedAtMs, &rec.State.FinishedAtMs,
		&rec.State.TotalItems, &rec.State.CompletedItems, &rec.State.SkippedItems,
		&rec.State.WarningItems, &rec.State.FailedItems,
		&rec.State.TotalBytes, &rec.State.ProcessedBytes,
		&rec.State.CurrentItem, &rec.State.CurrentFile,
		&rec.State.CurrentChunk, &rec.State.TotalChunks,
		&warningsJSON, &failuresJSON, &rec.State.LastError,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.BackupTaskRecord{}, false, nil
	}
	if err != nil {
		return model.BackupTaskRecord{}, false, failure("load backup task", err)
	}
	rec.State.Warnings = decodeTaskIssues(warningsJSON)
	rec.State.Failures = decodeTaskIssues(failuresJSON)
	return rec, true, nil
}

// SaveBackupTask persists the active or terminal backup task record atomically.
func (r *Repository) SaveBackupTask(ctx context.Context, rec model.BackupTaskRecord) error {
	warningsJSON, err := encodeTaskIssues(rec.State.Warnings)
	if err != nil {
		return fmt.Errorf("encode backup task warnings: %w", err)
	}
	failuresJSON, err := encodeTaskIssues(rec.State.Failures)
	if err != nil {
		return fmt.Errorf("encode backup task failures: %w", err)
	}
	return r.Execute(ctx, `INSERT INTO backup_task_tab (
 slot,job_id,kind,status,source,snapshot_id,snapshot_file_key,admin_user_id,
 skip_missing_attachments,verify_sha256,
 started_at_ms,updated_at_ms,finished_at_ms,
 total_items,completed_items,skipped_items,warning_items,failed_items,
 total_bytes,processed_bytes,current_item,current_file,current_chunk,total_chunks,
 warnings_json,failures_json,last_error
) VALUES (
 $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27
) ON CONFLICT (slot) DO UPDATE SET
 job_id=EXCLUDED.job_id,
 kind=EXCLUDED.kind,
 status=EXCLUDED.status,
 source=EXCLUDED.source,
 snapshot_id=EXCLUDED.snapshot_id,
 snapshot_file_key=EXCLUDED.snapshot_file_key,
 admin_user_id=EXCLUDED.admin_user_id,
 skip_missing_attachments=EXCLUDED.skip_missing_attachments,
 verify_sha256=EXCLUDED.verify_sha256,
 started_at_ms=EXCLUDED.started_at_ms,
 updated_at_ms=EXCLUDED.updated_at_ms,
 finished_at_ms=EXCLUDED.finished_at_ms,
 total_items=EXCLUDED.total_items,
 completed_items=EXCLUDED.completed_items,
 skipped_items=EXCLUDED.skipped_items,
 warning_items=EXCLUDED.warning_items,
 failed_items=EXCLUDED.failed_items,
 total_bytes=EXCLUDED.total_bytes,
 processed_bytes=EXCLUDED.processed_bytes,
 current_item=EXCLUDED.current_item,
 current_file=EXCLUDED.current_file,
 current_chunk=EXCLUDED.current_chunk,
 total_chunks=EXCLUDED.total_chunks,
 warnings_json=EXCLUDED.warnings_json,
 failures_json=EXCLUDED.failures_json,
 last_error=EXCLUDED.last_error`,
		activeBackupTaskSlot, rec.JobID, rec.State.Kind, rec.State.Status, rec.Source,
		rec.SnapshotID, rec.SnapshotFileKey, rec.AdminUserID,
		rec.SkipMissingAttachments, rec.VerifySHA256,
		rec.State.StartedAtMs, rec.State.UpdatedAtMs, rec.State.FinishedAtMs,
		rec.State.TotalItems, rec.State.CompletedItems, rec.State.SkippedItems,
		rec.State.WarningItems, rec.State.FailedItems,
		rec.State.TotalBytes, rec.State.ProcessedBytes,
		rec.State.CurrentItem, rec.State.CurrentFile,
		rec.State.CurrentChunk, rec.State.TotalChunks,
		warningsJSON, failuresJSON, rec.State.LastError,
	)
}

// DeleteBackupTask removes the persisted backup task record when dismissed by an admin.
func (r *Repository) DeleteBackupTask(ctx context.Context) error {
	return r.Execute(ctx, `DELETE FROM backup_task_tab WHERE slot=$1`, activeBackupTaskSlot)
}

func encodeTaskIssues(issues []model.BackupTaskIssue) (string, error) {
	if issues == nil {
		issues = []model.BackupTaskIssue{}
	}
	raw, err := json.Marshal(issues)
	if err != nil {
		return "", fmt.Errorf("marshal task issues: %w", err)
	}
	return string(raw), nil
}

func decodeTaskIssues(raw string) []model.BackupTaskIssue {
	if raw == "" {
		return []model.BackupTaskIssue{}
	}
	var out []model.BackupTaskIssue
	if err := json.Unmarshal([]byte(raw), &out); err != nil || out == nil {
		return []model.BackupTaskIssue{}
	}
	return out
}
