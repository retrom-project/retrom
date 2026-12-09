package persistence

import (
	"context"
	"reflect"

	"retrom/internal/model"
)

type OriginSnapshot struct {
	ID      string
	Status  string
	Version int64
	Files   []model.GameFile
}

func (r *Repository) OriginPruneCandidates(ctx context.Context, after string, limit int) ([]string, error) {
	if limit < 1 || limit > 1000 {
		return nil, model.ErrInvalid
	}
	return listJSON[string](ctx, r, `SELECT to_jsonb(g.id) FROM game_tab g
 WHERE g.status IN ('pending_review','published')
 AND g.id>$1
 AND EXISTS (
  SELECT 1 FROM game_file_tab f
  WHERE f.game_id=g.id AND f.status='active'
  AND jsonb_typeof(f.ext_info #> '{conversion_info,origin_info}')='object'
 )
 ORDER BY g.id LIMIT $2`, after, limit)
}

func (r *Repository) OriginGameSnapshot(ctx context.Context, id string) (OriginSnapshot, error) {
	s := OriginSnapshot{ID: id}
	err := r.db.QueryRow(ctx, `SELECT status,version FROM game_tab
 WHERE id=$1 AND status IN ('pending_review','published')`, id).Scan(&s.Status, &s.Version)
	if err != nil {
		return s, failure("read origin snapshot", err)
	}
	s.Files, err = r.GameFiles(ctx, id)
	return s, err
}

// ClearOriginMetadata removes private offline origin references from active game files
// under the game's row lock while keeping game version, identity and runtime files intact.
func (r *Repository) ClearOriginMetadata(ctx context.Context, snapshot OriginSnapshot, targets []model.GameFile,
	now int64,
) error {
	status, version, err := r.LockGame(ctx, snapshot.ID)
	if err != nil {
		return err
	}
	if status != snapshot.Status || version != snapshot.Version {
		return model.ErrConflict
	}
	files, err := r.GameFiles(ctx, snapshot.ID)
	if err != nil {
		return err
	}
	if !reflect.DeepEqual(files, snapshot.Files) {
		return model.ErrConflict
	}
	for _, target := range targets {
		updated := clearFileOrigin(target)
		if err = model.ValidateGameFileExtInfo(snapshot.ID, updated); err != nil {
			return failure("validate cleared origin metadata", err)
		}
		tag, execErr := r.db.Exec(ctx, `UPDATE game_file_tab SET ext_info=$3,updated_at_ms=$4
 WHERE id=$1 AND game_id=$2 AND status='active'`, updated.ID, snapshot.ID, updated.ExtInfo, now)
		if execErr != nil {
			return failure("clear origin metadata", execErr)
		}
		if tag.RowsAffected() != 1 {
			return model.ErrConflict
		}
	}
	return nil
}

func (r *Repository) OriginsOwned(ctx context.Context, gameID string, fileIDs []string) (bool, error) {
	var owned bool
	err := r.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM game_file_tab
 WHERE game_id=$1 AND id=ANY($2::text[]) AND status IN ('active','deleted')
 AND jsonb_typeof(ext_info #> '{conversion_info,origin_info}')='object')`,
		gameID, fileIDs).Scan(&owned)
	return owned, failure("check remaining origin ownership", err)
}

func clearFileOrigin(file model.GameFile) model.GameFile {
	conversion := file.ExtInfo.ConversionInfo
	if conversion == nil {
		return file
	}
	if conversion.Fingerprint == "" {
		file.ExtInfo.ConversionInfo = nil
		return file
	}
	file.ExtInfo.ConversionInfo = &model.GameFileConversionInfo{Fingerprint: conversion.Fingerprint}
	return file
}
