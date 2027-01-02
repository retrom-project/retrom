package persistence

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"retrom/internal/model"

	"github.com/jackc/pgx/v5"
)

func (r *Repository) InputProfiles(
	ctx context.Context, userID, scope string, includeNSFW bool,
) ([]model.UserInputProfile, error) {
	query := `SELECT p.id,p.scope,p.scope_key,p.bindings_json,p.ext_info,p.version,p.created_at_ms,p.updated_at_ms,
 COALESCE(g.title,'')
 FROM user_input_profile_tab p
 LEFT JOIN game_tab g ON p.scope='game' AND g.id=p.scope_key AND g.status='published'` +
		gameNSFWClause(includeNSFW) + `
 WHERE p.user_id=$1 AND ($2='' OR p.scope=$2)
 ORDER BY CASE p.scope WHEN 'global' THEN 0 WHEN 'core' THEN 1 ELSE 2 END,p.updated_at_ms DESC,p.id`
	rows, err := r.db.Query(ctx, query, userID, scope)
	if err != nil {
		return nil, failure("list user input profiles", err)
	}
	defer rows.Close()
	items := make([]model.UserInputProfile, 0)
	for rows.Next() {
		item, scanErr := scanUserInputProfileWithTitle(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		items = append(items, item)
	}
	return items, failure("iterate user input profiles", rows.Err())
}

func (r *Repository) EffectiveInputProfiles(
	ctx context.Context, userID, coreID, gameID string,
) (model.EffectiveInputProfiles, error) {
	rows, err := r.db.Query(ctx, `SELECT id,scope,scope_key,bindings_json,ext_info,version,created_at_ms,updated_at_ms
 FROM user_input_profile_tab
 WHERE user_id=$1 AND (
  (scope='global' AND scope_key='default') OR
  (scope='core' AND scope_key=$2) OR
  ($3<>'' AND scope='game' AND scope_key=$3)
 )`, userID, coreID, gameID)
	if err != nil {
		return model.EffectiveInputProfiles{}, failure("load effective input profiles", err)
	}
	defer rows.Close()
	var result model.EffectiveInputProfiles
	for rows.Next() {
		item, scanErr := scanUserInputProfile(rows)
		if scanErr != nil {
			return model.EffectiveInputProfiles{}, scanErr
		}
		copyItem := item
		switch item.Scope {
		case model.InputProfileScopeGlobal:
			result.Global = &copyItem
		case model.InputProfileScopeCore:
			result.Core = &copyItem
		case model.InputProfileScopeGame:
			result.Game = &copyItem
		}
	}
	return result, failure("iterate effective input profiles", rows.Err())
}

func (r *Repository) UpsertInputProfile(
	ctx context.Context,
	userID, id, scope, scopeKey string,
	bindingsJSON json.RawMessage,
	expectedVersion *int64,
	now int64,
) (model.UserInputProfile, error) {
	if expectedVersion == nil {
		row := r.db.QueryRow(ctx, `INSERT INTO user_input_profile_tab
 (id,user_id,scope,scope_key,bindings_json,ext_info,version,created_at_ms,updated_at_ms)
 VALUES($1,$2,$3,$4,$5,'{}'::jsonb,1,$6,$6)
 ON CONFLICT (user_id,scope,scope_key) DO UPDATE SET
  bindings_json=EXCLUDED.bindings_json,
  version=user_input_profile_tab.version+1,
  updated_at_ms=EXCLUDED.updated_at_ms
 RETURNING id,scope,scope_key,bindings_json,ext_info,version,created_at_ms,updated_at_ms`,
			id, userID, scope, scopeKey, bindingsJSON, now)
		return scanUserInputProfile(row)
	}
	if *expectedVersion == 0 {
		row := r.db.QueryRow(ctx, `INSERT INTO user_input_profile_tab
 (id,user_id,scope,scope_key,bindings_json,ext_info,version,created_at_ms,updated_at_ms)
 VALUES($1,$2,$3,$4,$5,'{}'::jsonb,1,$6,$6)
 ON CONFLICT (user_id,scope,scope_key) DO NOTHING
 RETURNING id,scope,scope_key,bindings_json,ext_info,version,created_at_ms,updated_at_ms`,
			id, userID, scope, scopeKey, bindingsJSON, now)
		item, err := scanUserInputProfile(row)
		if errors.Is(err, pgx.ErrNoRows) {
			return model.UserInputProfile{}, model.ErrConflict
		}
		return item, err
	}
	row := r.db.QueryRow(ctx, `UPDATE user_input_profile_tab
 SET bindings_json=$4,version=version+1,updated_at_ms=$5
 WHERE user_id=$1 AND scope=$2 AND scope_key=$3 AND version=$6
 RETURNING id,scope,scope_key,bindings_json,ext_info,version,created_at_ms,updated_at_ms`,
		userID, scope, scopeKey, bindingsJSON, now, *expectedVersion)
	item, err := scanUserInputProfile(row)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.UserInputProfile{}, model.ErrConflict
	}
	return item, err
}

func (r *Repository) PatchInputProfileExtInfo(
	ctx context.Context,
	userID, id, scope, scopeKey string,
	patch model.PatchInputProfileExtInfoInput,
	now int64,
) (model.UserInputProfile, error) {
	var updated model.UserInputProfile
	err := r.Transaction(ctx, func(tx *Repository) error {
		if err := tx.Execute(ctx, `INSERT INTO user_input_profile_tab
 (id,user_id,scope,scope_key,bindings_json,ext_info,version,created_at_ms,updated_at_ms)
 VALUES($1,$2,$3,$4,'{"ports":{}}'::jsonb,'{}'::jsonb,0,$5,$5)
 ON CONFLICT (user_id,scope,scope_key) DO NOTHING`,
			id, userID, scope, scopeKey, now); err != nil {
			return err
		}
		var rawExt []byte
		if err := tx.db.QueryRow(ctx, `SELECT ext_info FROM user_input_profile_tab
 WHERE user_id=$1 AND scope=$2 AND scope_key=$3 FOR UPDATE`,
			userID, scope, scopeKey).Scan(&rawExt); err != nil {
			return failure("lock user input profile ext_info", err)
		}
		var current model.InputProfileExtInfo
		if len(rawExt) > 0 {
			if err := json.Unmarshal(rawExt, &current); err != nil {
				return failure("decode user input profile ext_info", err)
			}
		}
		_, encoded, err := model.MergeInputProfileExtInfo(current, patch)
		if err != nil {
			return fmt.Errorf("merge user input profile ext_info: %w", err)
		}
		row := tx.db.QueryRow(ctx, `UPDATE user_input_profile_tab
 SET ext_info=$4,version=version+1,updated_at_ms=$5
 WHERE user_id=$1 AND scope=$2 AND scope_key=$3
 RETURNING id,scope,scope_key,bindings_json,ext_info,version,created_at_ms,updated_at_ms`,
			userID, scope, scopeKey, encoded, now)
		item, err := scanUserInputProfile(row)
		if err != nil {
			return err
		}
		updated = item
		return nil
	})
	return updated, err
}

func (r *Repository) DeleteInputProfile(
	ctx context.Context, userID, scope, scopeKey, part string, now int64,
) error {
	if part == "" || part == model.InputProfilePartAll {
		return r.Execute(ctx, `DELETE FROM user_input_profile_tab
 WHERE user_id=$1 AND scope=$2 AND scope_key=$3`, userID, scope, scopeKey)
	}
	return r.Transaction(ctx, func(tx *Repository) error {
		var rawBindings, rawExt []byte
		err := tx.db.QueryRow(ctx, `SELECT bindings_json,ext_info FROM user_input_profile_tab
 WHERE user_id=$1 AND scope=$2 AND scope_key=$3 FOR UPDATE`,
			userID, scope, scopeKey).Scan(&rawBindings, &rawExt)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return failure("lock user input profile for delete", err)
		}
		var bindings model.InputProfileBindings
		var ext model.InputProfileExtInfo
		if err = json.Unmarshal(rawBindings, &bindings); err != nil {
			return failure("decode user input profile bindings", err)
		}
		if len(rawExt) > 0 {
			if err = json.Unmarshal(rawExt, &ext); err != nil {
				return failure("decode user input profile ext_info", err)
			}
		}
		switch part {
		case model.InputProfilePartBindings:
			if model.IsEmptyInputProfileExtInfo(ext) {
				return tx.Execute(ctx, `DELETE FROM user_input_profile_tab
 WHERE user_id=$1 AND scope=$2 AND scope_key=$3`, userID, scope, scopeKey)
			}
			return tx.Execute(ctx, `UPDATE user_input_profile_tab
 SET bindings_json='{"ports":{}}'::jsonb,version=version+1,updated_at_ms=$4
 WHERE user_id=$1 AND scope=$2 AND scope_key=$3`, userID, scope, scopeKey, now)
		case model.InputProfilePartExtInfo:
			if model.IsEmptyInputProfileBindings(bindings) {
				return tx.Execute(ctx, `DELETE FROM user_input_profile_tab
 WHERE user_id=$1 AND scope=$2 AND scope_key=$3`, userID, scope, scopeKey)
			}
			return tx.Execute(ctx, `UPDATE user_input_profile_tab
 SET ext_info='{}'::jsonb,version=version+1,updated_at_ms=$4
 WHERE user_id=$1 AND scope=$2 AND scope_key=$3`, userID, scope, scopeKey, now)
		default:
			return model.Invalid("part")
		}
	})
}

func (r *Repository) InputProfileGameTitle(
	ctx context.Context, gameID string, includeNSFW, includePending bool,
) (string, bool, error) {
	statusClause := "g.status='published'"
	if includePending {
		statusClause = "g.status IN ('published','pending_review')"
	}
	var title string
	err := r.db.QueryRow(ctx, `SELECT g.title FROM game_tab g WHERE g.id=$1 AND `+statusClause+
		gameNSFWClause(includeNSFW), gameID).Scan(&title)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, failure("read game for input profile", err)
	}
	return title, true, nil
}

func scanUserInputProfile(scanner interface{ Scan(...any) error }) (model.UserInputProfile, error) {
	var item model.UserInputProfile
	var rawBindings, rawExt []byte
	if err := scanner.Scan(
		&item.ID, &item.Scope, &item.ScopeKey, &rawBindings, &rawExt,
		&item.Version, &item.CreatedAtMs, &item.UpdatedAtMs,
	); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return model.UserInputProfile{}, pgx.ErrNoRows
		}
		return model.UserInputProfile{}, failure("read user input profile", err)
	}
	if err := decodeInputProfilePayloads(&item, rawBindings, rawExt); err != nil {
		return model.UserInputProfile{}, err
	}
	return item, nil
}

func scanUserInputProfileWithTitle(scanner interface{ Scan(...any) error }) (model.UserInputProfile, error) {
	var item model.UserInputProfile
	var rawBindings, rawExt []byte
	if err := scanner.Scan(
		&item.ID, &item.Scope, &item.ScopeKey, &rawBindings, &rawExt,
		&item.Version, &item.CreatedAtMs, &item.UpdatedAtMs, &item.GameTitle,
	); err != nil {
		return model.UserInputProfile{}, failure("read user input profile", err)
	}
	if err := decodeInputProfilePayloads(&item, rawBindings, rawExt); err != nil {
		return model.UserInputProfile{}, err
	}
	return item, nil
}

func decodeInputProfilePayloads(item *model.UserInputProfile, rawBindings, rawExt []byte) error {
	if err := json.Unmarshal(rawBindings, &item.Bindings); err != nil {
		return failure("decode user input profile bindings", err)
	}
	if item.Bindings.Ports == nil {
		item.Bindings.Ports = map[string]model.PortInputBindings{}
	}
	if len(rawExt) > 0 {
		if err := json.Unmarshal(rawExt, &item.ExtInfo); err != nil {
			return failure("decode user input profile ext_info", err)
		}
	}
	return nil
}
