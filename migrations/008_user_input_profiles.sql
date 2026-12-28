CREATE TABLE user_input_profile_tab (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  bindings_json JSONB NOT NULL,
  version BIGINT NOT NULL,
  created_at_ms BIGINT NOT NULL,
  updated_at_ms BIGINT NOT NULL
);

CREATE UNIQUE INDEX user_input_profile_owner_scope_idx
  ON user_input_profile_tab (user_id, scope, scope_key);

CREATE INDEX user_input_profile_user_updated_idx
  ON user_input_profile_tab (user_id, updated_at_ms DESC, id);
