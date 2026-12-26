CREATE INDEX game_media_sha256_idx ON game_media_tab(sha256,kind,status);
CREATE INDEX game_translation_sha256_idx ON game_translation_tab(sha256,status);
CREATE INDEX play_room_host_run_idx ON play_room_tab(host_run_id,active_slot,status);
CREATE INDEX account_link_target_idx ON account_link_tab(target_user_id,created_at_ms DESC,id);
CREATE INDEX account_link_created_idx ON account_link_tab(created_at_ms DESC,id);
CREATE INDEX auth_session_idle_idx ON auth_session_tab(idle_expires_at_ms,id);
CREATE INDEX auth_session_revoked_idx ON auth_session_tab(revoked_at_ms,id);
