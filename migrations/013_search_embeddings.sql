CREATE TABLE game_embedding_tab (
 game_id TEXT PRIMARY KEY,
 model TEXT NOT NULL,
 dimensions INTEGER NOT NULL,
 encoding TEXT NOT NULL,
 source_hash TEXT NOT NULL,
 vector BYTEA NOT NULL,
 status TEXT NOT NULL,
 attempt_count BIGINT NOT NULL,
 next_retry_at_ms BIGINT NOT NULL,
 last_error TEXT NOT NULL,
 created_at_ms BIGINT NOT NULL,
 updated_at_ms BIGINT NOT NULL
);
CREATE INDEX game_embedding_status_idx ON game_embedding_tab(status, next_retry_at_ms, updated_at_ms, game_id);
CREATE INDEX game_embedding_model_idx ON game_embedding_tab(model, dimensions, status);
