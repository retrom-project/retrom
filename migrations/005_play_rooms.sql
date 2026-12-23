CREATE TABLE play_room_tab (
 id TEXT PRIMARY KEY, invite_code TEXT NOT NULL, host_user_id TEXT NOT NULL, host_run_id TEXT NOT NULL,
 game_id TEXT NOT NULL, core_id TEXT NOT NULL, mode TEXT NOT NULL, visibility TEXT NOT NULL,
 max_players BIGINT NOT NULL, seats_json JSONB NOT NULL, frozen_context_json JSONB NOT NULL,
 status TEXT NOT NULL, version BIGINT NOT NULL, active_slot SMALLINT,
 created_at_ms BIGINT NOT NULL, updated_at_ms BIGINT NOT NULL, closed_at_ms BIGINT
);
CREATE UNIQUE INDEX play_room_host_active_idx ON play_room_tab(host_user_id,active_slot);
CREATE UNIQUE INDEX play_room_code_active_idx ON play_room_tab(invite_code,active_slot);
CREATE INDEX play_room_lobby_idx ON play_room_tab(status,visibility,updated_at_ms DESC,id);
CREATE INDEX play_room_game_idx ON play_room_tab(game_id,status,updated_at_ms DESC,id);
CREATE INDEX play_room_cleanup_idx ON play_room_tab(status,closed_at_ms,id);
