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
