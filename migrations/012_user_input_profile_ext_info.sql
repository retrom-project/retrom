ALTER TABLE user_input_profile_tab ADD COLUMN ext_info JSONB NOT NULL DEFAULT '{}'::jsonb;
