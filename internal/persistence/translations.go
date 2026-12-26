package persistence

import (
	"context"
	"errors"

	"retrom/internal/model"

	"github.com/jackc/pgx/v5"
)

func (r *Repository) GameTranslations(ctx context.Context, gameID string) ([]model.GameTranslation, error) {
	rows, err := r.db.Query(ctx, `SELECT id,game_id,core_id,engine,name,language,
 storage_key,size_bytes,sha256,total_entries,translated_entries,total_speakers,translated_speakers,
 warning_count,enabled_slot IS NOT NULL,version,created_by_user_id,created_at_ms,updated_at_ms
 FROM game_translation_tab
 WHERE game_id=$1 AND status='active'
 ORDER BY enabled_slot ASC NULLS LAST,updated_at_ms DESC,id`, gameID)
	if err != nil {
		return nil, failure("list game translations", err)
	}
	defer rows.Close()
	items := make([]model.GameTranslation, 0)
	for rows.Next() {
		item, scanErr := scanGameTranslation(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		items = append(items, item)
	}
	return items, failure("iterate game translations", rows.Err())
}

func (r *Repository) GameTranslation(ctx context.Context, gameID, translationID string) (model.GameTranslation, error) {
	row := r.db.QueryRow(ctx, `SELECT id,game_id,core_id,engine,name,language,
 storage_key,size_bytes,sha256,total_entries,translated_entries,total_speakers,translated_speakers,
 warning_count,enabled_slot IS NOT NULL,version,created_by_user_id,created_at_ms,updated_at_ms
 FROM game_translation_tab
 WHERE game_id=$1 AND id=$2 AND status='active'`, gameID, translationID)
	item, err := scanGameTranslation(row)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.GameTranslation{}, model.ErrNotFound
	}
	return item, err
}

func (r *Repository) ActiveGameTranslation(ctx context.Context, gameID string) (model.GameTranslation, error) {
	row := r.db.QueryRow(ctx, `SELECT id,game_id,core_id,engine,name,language,
 storage_key,size_bytes,sha256,total_entries,translated_entries,total_speakers,translated_speakers,
 warning_count,enabled_slot IS NOT NULL,version,created_by_user_id,created_at_ms,updated_at_ms
 FROM game_translation_tab
 WHERE game_id=$1 AND status='active' AND enabled_slot=1`, gameID)
	item, err := scanGameTranslation(row)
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
	return r.Execute(ctx, `INSERT INTO game_translation_tab
 (id,game_id,core_id,engine,name,language,storage_key,size_bytes,sha256,
 total_entries,translated_entries,total_speakers,translated_speakers,warning_count,
 status,enabled_slot,version,created_by_user_id,created_at_ms,updated_at_ms)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'active',$15,1,$16,$17,$17)`,
		item.ID, item.GameID, item.CoreID, item.Engine, item.Name, item.Language,
		item.StorageKey, item.SizeBytes, item.SHA256, item.TotalEntries, item.TranslatedEntries,
		item.TotalSpeakers, item.TranslatedSpeakers, item.WarningCount, enabledSlot, item.CreatedByUserID, now)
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

func scanGameTranslation(scanner interface{ Scan(...any) error }) (model.GameTranslation, error) {
	var item model.GameTranslation
	if err := scanner.Scan(
		&item.ID, &item.GameID, &item.CoreID, &item.Engine, &item.Name, &item.Language,
		&item.StorageKey, &item.SizeBytes, &item.SHA256, &item.TotalEntries, &item.TranslatedEntries,
		&item.TotalSpeakers, &item.TranslatedSpeakers, &item.WarningCount, &item.Enabled, &item.Version,
		&item.CreatedByUserID, &item.CreatedAtMs, &item.UpdatedAtMs,
	); err != nil {
		return model.GameTranslation{}, failure("read game translation", err)
	}
	return item, nil
}
