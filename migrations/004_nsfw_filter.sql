ALTER TABLE user_tab ADD COLUMN ext_info JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE tag_tab ADD COLUMN nsfw BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX tag_nsfw_idx ON tag_tab(status, nsfw, id);
CREATE INDEX game_letter_idx ON game_tab(status, title_initial, title_sort_key, title, id);
