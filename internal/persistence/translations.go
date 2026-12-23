package persistence

import (
	"context"
	"errors"

	"retrom/internal/model"

	"github.com/jackc/pgx/v5"
)

func (r *Repository) GameTranslationSource(
	ctx context.Context, gameID, coreID string,
) (model.TranslationSource, error) {
	var item model.TranslationSource
	err := r.db.QueryRow(ctx, `SELECT id,game_id,content_hash,core_id,engine,extractor_version,
 storage_key,size_bytes,sha256,file_count,entry_count,speaker_count,created_at_ms,updated_at_ms
 FROM game_translation_source_tab
 WHERE game_id=$1 AND core_id=$2 AND status='active' AND active_slot=1`, gameID, coreID).Scan(
		&item.ID, &item.GameID, &item.ContentHash, &item.CoreID, &item.Engine, &item.ExtractorVersion,
		&item.StorageKey, &item.SizeBytes, &item.SHA256, &item.FileCount, &item.EntryCount, &item.SpeakerCount,
		&item.CreatedAtMs, &item.UpdatedAtMs,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.TranslationSource{}, model.ErrNotFound
	}
	if err != nil {
		return model.TranslationSource{}, failure("read game translation source", err)
	}
	return item, nil
}

func (r *Repository) SaveGameTranslationSource(ctx context.Context, item model.TranslationSource, now int64) error {
	if err := r.Execute(ctx, `UPDATE game_translation_source_tab
 SET status='deleted',active_slot=NULL,updated_at_ms=$3
 WHERE game_id=$1 AND core_id=$2 AND status='active'`, item.GameID, item.CoreID, now); err != nil {
		return err
	}
	return r.Execute(ctx, `INSERT INTO game_translation_source_tab
 (id,game_id,content_hash,core_id,engine,extractor_version,storage_key,size_bytes,sha256,
 file_count,entry_count,speaker_count,status,active_slot,created_at_ms,updated_at_ms)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'active',1,$13,$13)`,
		item.ID, item.GameID, item.ContentHash, item.CoreID, item.Engine, item.ExtractorVersion,
		item.StorageKey, item.SizeBytes, item.SHA256, item.FileCount, item.EntryCount, item.SpeakerCount, now)
}

func (r *Repository) GameTranslations(
	ctx context.Context, gameID, currentContentHash string,
) ([]model.GameTranslation, error) {
	rows, err := r.db.Query(ctx, `SELECT id,game_id,core_id,engine,source_digest,name,language,
 storage_key,size_bytes,sha256,total_entries,translated_entries,auto_fixed_entries,total_speakers,translated_speakers,
 warning_count,jsonb_array_length(issues_json),issues_json,
 enabled_slot IS NOT NULL,version,created_by_user_id,created_at_ms,updated_at_ms
 FROM game_translation_tab
 WHERE game_id=$1 AND status='active'
 ORDER BY enabled_slot ASC NULLS LAST,updated_at_ms DESC,id`, gameID)
	if err != nil {
		return nil, failure("list game translations", err)
	}
	defer rows.Close()
	items := make([]model.GameTranslation, 0)
	for rows.Next() {
		item, scanErr := scanGameTranslation(rows, currentContentHash)
		if scanErr != nil {
			return nil, scanErr
		}
		items = append(items, item)
	}
	return items, failure("iterate game translations", rows.Err())
}

func (r *Repository) GameTranslation(
	ctx context.Context, gameID, translationID, currentContentHash string,
) (model.GameTranslation, error) {
	row := r.db.QueryRow(ctx, `SELECT id,game_id,core_id,engine,source_digest,name,language,
 storage_key,size_bytes,sha256,total_entries,translated_entries,auto_fixed_entries,total_speakers,translated_speakers,
 warning_count,jsonb_array_length(issues_json),issues_json,
 enabled_slot IS NOT NULL,version,created_by_user_id,created_at_ms,updated_at_ms
 FROM game_translation_tab
 WHERE game_id=$1 AND id=$2 AND status='active'`, gameID, translationID)
	item, err := scanGameTranslation(row, currentContentHash)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.GameTranslation{}, model.ErrNotFound
	}
	return item, err
}

func (r *Repository) ActiveGameTranslation(ctx context.Context, gameID string) (model.GameTranslation, error) {
	row := r.db.QueryRow(ctx, `SELECT id,game_id,core_id,engine,source_digest,name,language,
 storage_key,size_bytes,sha256,total_entries,translated_entries,auto_fixed_entries,total_speakers,translated_speakers,
 warning_count,jsonb_array_length(issues_json),issues_json,
 enabled_slot IS NOT NULL,version,created_by_user_id,created_at_ms,updated_at_ms
 FROM game_translation_tab
 WHERE game_id=$1 AND status='active' AND enabled_slot=1`, gameID)
	item, err := scanGameTranslation(row, "")
	if errors.Is(err, pgx.ErrNoRows) {
		return model.GameTranslation{}, model.ErrNotFound
	}
	return item, err
}

func (r *Repository) InsertGameTranslation(
	ctx context.Context, item model.GameTranslation, activate bool, now int64,
) error {
	var enabledSlot any
	if activate {
		if err := r.Execute(ctx, `UPDATE game_translation_tab
 SET enabled_slot=NULL,version=version+1,updated_at_ms=$2
 WHERE game_id=$1 AND enabled_slot=1`, item.GameID, now); err != nil {
			return err
		}
		enabledSlot = int16(1)
	}
	issuesJSON := item.IssuesJSON
	if len(issuesJSON) == 0 {
		issuesJSON = []byte("[]")
	}
	return r.Execute(ctx, `INSERT INTO game_translation_tab
 (id,game_id,core_id,engine,source_digest,name,language,storage_key,size_bytes,sha256,
 total_entries,translated_entries,auto_fixed_entries,total_speakers,translated_speakers,warning_count,issues_json,
 status,enabled_slot,version,created_by_user_id,created_at_ms,updated_at_ms)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,'active',$18,1,$19,$20,$20)`,
		item.ID, item.GameID, item.CoreID, item.Engine, item.SourceDigest, item.Name, item.Language,
		item.StorageKey, item.SizeBytes, item.SHA256, item.TotalEntries, item.TranslatedEntries, item.AutoFixedEntries,
		item.TotalSpeakers, item.TranslatedSpeakers, item.WarningCount,
		string(issuesJSON), enabledSlot, item.CreatedByUserID, now)
}

func (r *Repository) UpdateGameTranslation(ctx context.Context, item model.GameTranslation, now int64) error {
	issuesJSON := item.IssuesJSON
	if len(issuesJSON) == 0 {
		issuesJSON = []byte("[]")
	}
	tag, err := r.db.Exec(ctx, `UPDATE game_translation_tab
 SET storage_key=$3,size_bytes=$4,sha256=$5,total_entries=$6,translated_entries=$7,auto_fixed_entries=$8,
 total_speakers=$9,translated_speakers=$10,warning_count=$11,issues_json=$12::jsonb,version=version+1,updated_at_ms=$13
 WHERE game_id=$1 AND id=$2 AND status='active'`,
		item.GameID, item.ID, item.StorageKey, item.SizeBytes, item.SHA256, item.TotalEntries, item.TranslatedEntries,
		item.AutoFixedEntries, item.TotalSpeakers, item.TranslatedSpeakers, item.WarningCount, string(issuesJSON), now)
	if err != nil {
		return failure("update game translation", err)
	}
	if tag.RowsAffected() != 1 {
		return model.ErrNotFound
	}
	return nil
}

func (r *Repository) SetActiveGameTranslation(ctx context.Context, gameID, translationID string, now int64) error {
	if err := r.Execute(ctx, `UPDATE game_translation_tab
 SET enabled_slot=NULL,version=version+1,updated_at_ms=$2
 WHERE game_id=$1 AND enabled_slot=1`, gameID, now); err != nil {
		return err
	}
	if translationID == "" {
		return nil
	}
	tag, err := r.db.Exec(ctx, `UPDATE game_translation_tab
 SET enabled_slot=1,version=version+1,updated_at_ms=$3
 WHERE game_id=$1 AND id=$2 AND status='active'`, gameID, translationID, now)
	if err != nil {
		return failure("activate game translation", err)
	}
	if tag.RowsAffected() != 1 {
		return model.ErrNotFound
	}
	return nil
}

func (r *Repository) DeleteGameTranslation(ctx context.Context, gameID, translationID string, now int64) error {
	tag, err := r.db.Exec(ctx, `UPDATE game_translation_tab
 SET status='deleted',enabled_slot=NULL,version=version+1,updated_at_ms=$3
 WHERE game_id=$1 AND id=$2 AND status='active'`, gameID, translationID, now)
	if err != nil {
		return failure("delete game translation", err)
	}
	if tag.RowsAffected() != 1 {
		return model.ErrNotFound
	}
	return nil
}

func scanGameTranslation(
	scanner interface{ Scan(...any) error }, currentContentHash string,
) (model.GameTranslation, error) {
	var item model.GameTranslation
	var rawIssues []byte
	if err := scanner.Scan(
		&item.ID, &item.GameID, &item.CoreID, &item.Engine, &item.SourceDigest, &item.Name, &item.Language,
		&item.StorageKey, &item.SizeBytes, &item.SHA256, &item.TotalEntries, &item.TranslatedEntries,
		&item.AutoFixedEntries, &item.TotalSpeakers, &item.TranslatedSpeakers, &item.WarningCount, &item.IssueCount,
		&rawIssues, &item.Enabled, &item.Version, &item.CreatedByUserID, &item.CreatedAtMs, &item.UpdatedAtMs,
	); err != nil {
		return model.GameTranslation{}, failure("read game translation", err)
	}
	if len(rawIssues) > 0 {
		item.IssuesJSON = append(item.IssuesJSON[:0], rawIssues...)
	} else {
		item.IssuesJSON = []byte("[]")
	}
	if item.TotalEntries > item.TranslatedEntries {
		item.UntranslatedEntries = item.TotalEntries - item.TranslatedEntries
	}
	if currentContentHash != "" {
		item.Stale = item.SourceDigest != currentContentHash
	}
	return item, nil
}
