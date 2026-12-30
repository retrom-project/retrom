//go:build integration

package persistence_test

import (
	"errors"
	"testing"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/testsupport"
)

func TestAppKVTypedCRUDVersionAndMapRejection(t *testing.T) {
	ctx := t.Context()
	repo := testsupport.Database(t)
	assertSchemaPolicy(t, repo)

	if _, found, err := persistence.GetKV(ctx, repo, model.KVStorageS3); err != nil || found {
		t.Fatalf("expected missing storage.s3, found=%v err=%v", found, err)
	}
	adminID := uuid.NewString()
	rec1 := mustUpsertS3KV(t, repo, adminID, "retrom-bucket", 1000, 1)
	rec2 := mustUpsertS3KV(t, repo, adminID, "retrom-bucket-2", 2000, 2)
	if rec2.ID != rec1.ID || rec2.CreatedAtMs != 1000 {
		t.Fatalf("expected stable id and created_at across updates: rec1=%+v rec2=%+v", rec1, rec2)
	}
	assertMapKVRejectedAndDeleteWorks(t, repo, adminID)
}

func mustUpsertS3KV(t *testing.T, repo *persistence.Repository, adminID, bucket string,
	nowMs, wantVersion int64,
) model.KVRecord[model.S3StorageConfig] {
	t.Helper()
	s3In := model.S3StorageConfig{
		Endpoint: "https://r2.example.com", Region: "auto", Bucket: bucket,
		Prefix: "retrom", ForcePathStyle: true, AccessKeyID: "ak-1", SecretAccessKey: "sk-1",
	}
	rec, err := persistence.SetKV(t.Context(), repo, model.KVStorageS3, s3In, adminID, nowMs)
	if err != nil || rec.ID <= 0 || rec.Version != wantVersion || rec.UpdatedAtMs != nowMs {
		t.Fatalf("SetKV failed: rec=%+v err=%v", rec, err)
	}
	loaded, found, err := persistence.GetKV(t.Context(), repo, model.KVStorageS3)
	if err != nil || !found || loaded.Value != s3In || loaded.Version != wantVersion {
		t.Fatalf("GetKV mismatch: found=%v loaded=%+v err=%v", found, loaded, err)
	}
	return rec
}

func assertMapKVRejectedAndDeleteWorks(t *testing.T, repo *persistence.Repository, adminID string) {
	t.Helper()
	ctx := t.Context()
	badSpec := model.KVSpec[map[string]any]{Key: "bad.map"}
	if _, err := persistence.SetKV(ctx, repo, badSpec, map[string]any{"a": 1}, adminID, 3000); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("expected ErrInvalid for map KV value, got %v", err)
	}
	if err := persistence.DeleteKV(ctx, repo, model.KVStorageS3); err != nil {
		t.Fatalf("DeleteKV failed: %v", err)
	}
	if _, found, err := persistence.GetKV(ctx, repo, model.KVStorageS3); err != nil || found {
		t.Fatalf("expected absent after DeleteKV, found=%v err=%v", found, err)
	}
}

func TestBackupTaskPersistenceUsesAppKVAndAccurateRemainingBytes(t *testing.T) {
	repo := testsupport.Database(t)
	now := int64(1700000000000)
	assertBackupTaskRoundTripInAppKV(t, repo, now)
	assertPartialUploadRemainingBytesAndReset(t, repo, now)
}

func assertBackupTaskRoundTripInAppKV(t *testing.T, repo *persistence.Repository, now int64) {
	t.Helper()
	ctx := t.Context()
	task := model.BackupTaskRecord{
		JobID: uuid.NewString(), Source: "s3", SnapshotID: uuid.NewString(),
		AdminUserID: uuid.NewString(), SkipMissingAttachments: true,
		State: model.BackupTaskState{
			Kind: model.BackupTaskKindRestore, Status: model.BackupTaskStateRunning,
			StartedAtMs: &now, UpdatedAtMs: &now, TotalItems: 5, TotalBytes: 10000,
			Warnings: []model.BackupTaskIssue{}, Failures: []model.BackupTaskIssue{},
		},
	}
	if err := repo.SaveBackupTask(ctx, task); err != nil {
		t.Fatalf("SaveBackupTask: %v", err)
	}
	loaded, found, err := repo.LoadBackupTask(ctx)
	if err != nil || !found || loaded.JobID != task.JobID || loaded.State.Status != model.BackupTaskStateRunning {
		t.Fatalf("LoadBackupTask mismatch: found=%v loaded=%+v err=%v", found, loaded, err)
	}
	if err = repo.DeleteBackupTask(ctx); err != nil {
		t.Fatalf("DeleteBackupTask: %v", err)
	}
	if _, found, err = repo.LoadBackupTask(ctx); err != nil || found {
		t.Fatalf("expected deleted backup task, found=%v err=%v", found, err)
	}
}

func assertPartialUploadRemainingBytesAndReset(t *testing.T, repo *persistence.Repository, now int64) {
	t.Helper()
	ctx := t.Context()
	key := "games/" + uuid.NewString() + "/" + uuid.NewString()
	obj := model.BackupObject{
		StorageKey: key, SourceTable: "game_file_tab", OwnerID: uuid.NewString(),
		DisplayName: "Partial Game / rom.bin", PlainSizeBytes: 300 * 1024, PlainSHA256: "sha",
		ChunkSizeBytes: 100 * 1024, ChunkCount: 3, UploadedChunks: 0,
		EncryptionScheme: model.BackupEncryptionSchemeV1, KeyID: "0123456789abcdef",
		WrappedDEK: make([]byte, 60), RemotePrefix: "retrom/blobs/aa/p1",
		Status: model.BackupStatusPending, CreatedAtMs: now, UpdatedAtMs: now,
	}
	if _, err := repo.EnsureBackupObject(ctx, obj); err != nil {
		t.Fatal(err)
	}
	if err := repo.UpdateBackupObjectUploading(ctx, key, now); err != nil {
		t.Fatal(err)
	}
	for idx := range int64(2) {
		if err := repo.UpsertBackupObjectChunk(ctx, model.BackupObjectChunk{
			StorageKey: key, ChunkIndex: idx, PlainOffset: idx * 100 * 1024,
			PlainSizeBytes: 100 * 1024, PlainSHA256: "sha",
			CipherSizeBytes: 100*1024 + 42, CipherSHA256: "csha",
			RemoteKey: obj.RemotePrefix + "/0000" + string(rune('0'+idx)), RemoteETag: "e", CreatedAtMs: now,
		}); err != nil {
			t.Fatal(err)
		}
	}
	summary, remaining, err := repo.BackupStatusSummaryWithRemaining(ctx)
	if err != nil || summary.Uploading.Count != 1 || remaining != 100*1024 {
		t.Fatalf("expected 100 KiB remaining after 2/3 chunks, got summary=%+v remaining=%d err=%v",
			summary, remaining, err)
	}
	resetCount, err := repo.ResetUploadingBackupObjects(ctx, now+1000)
	if err != nil || resetCount != 1 {
		t.Fatalf("expected 1 reset uploading row, got count=%d err=%v", resetCount, err)
	}
	afterReset, err := repo.GetBackupObject(ctx, key)
	if err != nil || afterReset.Status != model.BackupStatusPending || afterReset.UploadedChunks != 2 {
		t.Fatalf("expected pending with 2 preserved chunks, got %+v err=%v", afterReset, err)
	}
}

func TestMigration010MigratesExistingBackupTaskIntoAppKV(t *testing.T) {
	ctx := t.Context()
	repo := testsupport.Database(t)
	seedLegacyBackupTaskSchema(t, repo)

	if err := repo.Migrate(ctx); err != nil {
		t.Fatalf("re-apply 010_app_kv migration: %v", err)
	}
	assertSchemaPolicy(t, repo)

	loaded, found, err := repo.LoadBackupTask(ctx)
	if err != nil || !found {
		t.Fatalf("expected migrated task in app_kv_tab, found=%v err=%v", found, err)
	}
	if loaded.JobID != "11111111-1111-1111-1111-111111111111" ||
		loaded.State.Status != model.BackupTaskStateRunning ||
		loaded.State.ProcessedBytes != 2048 ||
		len(loaded.State.Warnings) != 1 || loaded.State.Warnings[0].Reason != "missing_cover" {
		t.Fatalf("unexpected migrated task record: %+v", loaded)
	}
}

func seedLegacyBackupTaskSchema(t *testing.T, repo *persistence.Repository) {
	t.Helper()
	ctx := t.Context()
	for _, stmt := range []string{
		`DROP TABLE app_kv_tab`,
		`DELETE FROM schema_migrations_tab WHERE id='010_app_kv'`,
		`CREATE TABLE backup_task_tab (
 slot TEXT PRIMARY KEY, job_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,
 source TEXT NOT NULL, snapshot_id TEXT NOT NULL, snapshot_file_key TEXT NOT NULL,
 admin_user_id TEXT NOT NULL, skip_missing_attachments BOOLEAN NOT NULL,
 started_at_ms BIGINT, updated_at_ms BIGINT, finished_at_ms BIGINT,
 total_items BIGINT NOT NULL, completed_items BIGINT NOT NULL, skipped_items BIGINT NOT NULL,
 warning_items BIGINT NOT NULL, failed_items BIGINT NOT NULL,
 total_bytes BIGINT NOT NULL, processed_bytes BIGINT NOT NULL,
 current_item TEXT NOT NULL, current_file TEXT NOT NULL,
 current_chunk BIGINT NOT NULL, total_chunks BIGINT NOT NULL,
 warnings_json TEXT NOT NULL, failures_json TEXT NOT NULL, last_error TEXT NOT NULL
)`,
		`INSERT INTO backup_task_tab VALUES (
 'active','11111111-1111-1111-1111-111111111111','restore','running',
 's3','22222222-2222-2222-2222-222222222222','backup-restore/1111/snapshot.retrom-snap',
 '33333333-3333-3333-3333-333333333333',true,
 1700000000000,1700000005000,NULL,
 10,3,1,1,0,4096,2048,'Game A','games/a/1',1,2,
 '[{"category":"media","itemId":"g1","displayName":"Game A","reason":"missing_cover","detail":"404"}]',
 '[]',''
)`,
	} {
		if err := repo.Execute(ctx, stmt); err != nil {
			t.Fatalf("seed legacy 009 schema: %v", err)
		}
	}
}
