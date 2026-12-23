CREATE TABLE game_translation_source_tab (
 id TEXT PRIMARY KEY, game_id TEXT NOT NULL, content_hash TEXT NOT NULL, core_id TEXT NOT NULL,
 engine TEXT NOT NULL, extractor_version BIGINT NOT NULL, storage_key TEXT NOT NULL,
 size_bytes BIGINT NOT NULL, sha256 TEXT NOT NULL, file_count BIGINT NOT NULL,
 entry_count BIGINT NOT NULL, speaker_count BIGINT NOT NULL, status TEXT NOT NULL,
 active_slot SMALLINT, created_at_ms BIGINT NOT NULL, updated_at_ms BIGINT NOT NULL
);
CREATE UNIQUE INDEX game_translation_source_active_idx ON game_translation_source_tab(game_id,core_id,active_slot);
CREATE INDEX game_translation_source_game_idx ON game_translation_source_tab(game_id,status);
CREATE INDEX game_translation_source_cleanup_idx ON game_translation_source_tab(status,updated_at_ms,id);
CREATE INDEX game_translation_source_reference_idx ON game_translation_source_tab(storage_key,status);
CREATE TABLE game_translation_tab (
 id TEXT PRIMARY KEY, game_id TEXT NOT NULL, core_id TEXT NOT NULL, engine TEXT NOT NULL,
 source_digest TEXT NOT NULL, name TEXT NOT NULL, language TEXT NOT NULL, storage_key TEXT NOT NULL,
 size_bytes BIGINT NOT NULL, sha256 TEXT NOT NULL, total_entries BIGINT NOT NULL,
 translated_entries BIGINT NOT NULL, total_speakers BIGINT NOT NULL, translated_speakers BIGINT NOT NULL,
 warning_count BIGINT NOT NULL, status TEXT NOT NULL, enabled_slot SMALLINT, version BIGINT NOT NULL,
 created_by_user_id TEXT NOT NULL, created_at_ms BIGINT NOT NULL, updated_at_ms BIGINT NOT NULL
);
CREATE UNIQUE INDEX game_translation_enabled_idx ON game_translation_tab(game_id,enabled_slot);
CREATE INDEX game_translation_game_idx ON game_translation_tab(game_id,status,updated_at_ms DESC,id);
CREATE INDEX game_translation_cleanup_idx ON game_translation_tab(status,updated_at_ms,id);
CREATE INDEX game_translation_reference_idx ON game_translation_tab(storage_key,status);
