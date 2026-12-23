ALTER TABLE game_translation_tab ADD COLUMN auto_fixed_entries BIGINT NOT NULL DEFAULT 0;
ALTER TABLE game_translation_tab ADD COLUMN issues_json JSONB NOT NULL DEFAULT '[]'::jsonb;
