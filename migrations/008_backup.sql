CREATE TABLE backup_object_tab (
 storage_key TEXT PRIMARY KEY,
 source_table TEXT NOT NULL,
 owner_id TEXT NOT NULL,
 display_name TEXT NOT NULL,
 plain_size_bytes BIGINT NOT NULL,
 plain_sha256 TEXT NOT NULL,
 chunk_size_bytes BIGINT NOT NULL,
 chunk_count BIGINT NOT NULL,
 uploaded_chunks BIGINT NOT NULL,
 encryption_scheme TEXT NOT NULL,
 key_id TEXT NOT NULL,
 wrapped_dek BYTEA NOT NULL,
 remote_prefix TEXT NOT NULL,
 status TEXT NOT NULL,
 attempt_count BIGINT NOT NULL,
 next_retry_at_ms BIGINT NOT NULL,
 last_error TEXT NOT NULL,
 synced_at_ms BIGINT,
 deleted_at_ms BIGINT,
 created_at_ms BIGINT NOT NULL,
 updated_at_ms BIGINT NOT NULL
);
CREATE INDEX backup_object_status_idx ON backup_object_tab(status, next_retry_at_ms, updated_at_ms, storage_key);
CREATE INDEX backup_object_owner_idx ON backup_object_tab(source_table, owner_id);
CREATE INDEX backup_object_updated_idx ON backup_object_tab(updated_at_ms DESC, storage_key);
CREATE INDEX backup_object_status_updated_idx ON backup_object_tab(status, updated_at_ms DESC, storage_key);
CREATE INDEX backup_object_source_updated_idx ON backup_object_tab(source_table, updated_at_ms DESC, storage_key);
CREATE INDEX backup_object_status_source_updated_idx ON backup_object_tab(status, source_table, updated_at_ms DESC, storage_key);

CREATE TABLE backup_object_chunk_tab (
 storage_key TEXT NOT NULL,
 chunk_index BIGINT NOT NULL,
 plain_offset BIGINT NOT NULL,
 plain_size_bytes BIGINT NOT NULL,
 plain_sha256 TEXT NOT NULL,
 cipher_size_bytes BIGINT NOT NULL,
 cipher_sha256 TEXT NOT NULL,
 remote_key TEXT NOT NULL,
 remote_etag TEXT NOT NULL,
 created_at_ms BIGINT NOT NULL,
 PRIMARY KEY(storage_key, chunk_index)
);

CREATE TABLE backup_task_tab (
 slot TEXT PRIMARY KEY,
 job_id TEXT NOT NULL,
 kind TEXT NOT NULL,
 status TEXT NOT NULL,
 source TEXT NOT NULL,
 snapshot_id TEXT NOT NULL,
 snapshot_file_key TEXT NOT NULL,
 admin_user_id TEXT NOT NULL,
 skip_missing_attachments BOOLEAN NOT NULL,
 started_at_ms BIGINT,
 updated_at_ms BIGINT,
 finished_at_ms BIGINT,
 total_items BIGINT NOT NULL,
 completed_items BIGINT NOT NULL,
 skipped_items BIGINT NOT NULL,
 warning_items BIGINT NOT NULL,
 failed_items BIGINT NOT NULL,
 total_bytes BIGINT NOT NULL,
 processed_bytes BIGINT NOT NULL,
 current_item TEXT NOT NULL,
 current_file TEXT NOT NULL,
 current_chunk BIGINT NOT NULL,
 total_chunks BIGINT NOT NULL,
 warnings_json TEXT NOT NULL,
 failures_json TEXT NOT NULL,
 last_error TEXT NOT NULL
);
