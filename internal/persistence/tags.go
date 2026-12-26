package persistence

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5/pgconn"

	"retrom/internal/model"
)

const tagSingleJSON = `jsonb_build_object('id',t.id,'name',t.name,'nsfw',t.nsfw,'version',t.version,'gameCount',
 (SELECT count(*) FROM game_tag_tab gt JOIN game_tab g ON g.id=gt.game_id
 WHERE gt.tag_id=t.id AND g.status='published'))`

func (r *Repository) Tags(ctx context.Context, q model.Query) (model.Page[model.Tag], error) {
	page := model.Page[model.Tag]{Offset: q.Offset, Limit: q.Limit}
	where := " WHERE t.status='active'"
	var args []any
	if !q.IncludeNSFW {
		where += " AND NOT t.nsfw"
	}
	if q.Search != "" {
		args = append(args, escapeLike(q.Search))
		where += fmt.Sprintf(` AND t.name ILIKE '%%'||$%d||'%%' ESCAPE '\'`, len(args))
	}
	limitArg := fmt.Sprintf("$%d", len(args)+1)
	offsetArg := fmt.Sprintf("$%d", len(args)+2)
	query := `WITH page_tags AS MATERIALIZED (
 SELECT t.id,t.name,t.name_key,t.nsfw,t.version FROM tag_tab t` + where + `
 ORDER BY t.name_key,t.id LIMIT ` + limitArg + ` OFFSET ` + offsetArg + `
), counts AS MATERIALIZED (
 SELECT gt.tag_id,count(*) AS cnt FROM page_tags pt
 JOIN game_tag_tab gt ON gt.tag_id=pt.id JOIN game_tab g ON g.id=gt.game_id
 WHERE g.status='published'` + gameNSFWClause(q.IncludeNSFW) + `
 GROUP BY gt.tag_id
)
SELECT jsonb_build_object('id',pt.id,'name',pt.name,'nsfw',pt.nsfw,'version',pt.version,'gameCount',COALESCE(c.cnt,0))
FROM page_tags pt LEFT JOIN counts c ON c.tag_id=pt.id ORDER BY pt.name_key,pt.id`
	listArgs := append(append([]any{}, args...), q.Limit, q.Offset)
	items, err := listJSON[model.Tag](ctx, r, query, listArgs...)
	if err != nil {
		return page, err
	}
	count, err := r.Count(ctx, "SELECT count(*) FROM tag_tab t"+where, args...)
	page.Items = items
	page.Total = count
	return page, err
}

func (r *Repository) Tag(ctx context.Context, id string) (model.Tag, error) {
	return readJSON[model.Tag](ctx, r, "SELECT "+tagSingleJSON+" FROM tag_tab t WHERE id=$1 AND status='active'", id)
}

func (r *Repository) WriteTag(ctx context.Context, id, userID, name string, nsfw *bool, version, now int64) error {
	if version == 0 {
		nsfwValue := false
		if nsfw != nil {
			nsfwValue = *nsfw
		}
		_, err := r.db.Exec(ctx, `INSERT INTO tag_tab
 (id,name,name_key,nsfw,status,active_slot,version,created_by_user_id,updated_by_user_id,created_at_ms,updated_at_ms)
 VALUES($1,$2,$3,$4,'active',1,1,$5,$5,$6,$6)`, id, name, model.NameKey(name), nsfwValue, userID, now)
		return tagWriteFailure("create tag", err)
	}
	tag, err := r.db.Exec(ctx, `UPDATE tag_tab SET name=$2,name_key=$3,nsfw=COALESCE($7,nsfw),version=version+1,
 updated_by_user_id=$4,updated_at_ms=$5 WHERE id=$1 AND version=$6 AND status='active'`,
		id, name, model.NameKey(name), userID, now, version, nsfw)
	if err != nil {
		return tagWriteFailure("update tag", err)
	}
	if tag.RowsAffected() != 1 {
		return model.ErrConflict
	}
	return nil
}

func tagWriteFailure(action string, err error) error {
	var pgError *pgconn.PgError
	if errors.As(err, &pgError) && pgError.Code == "23505" && pgError.ConstraintName == "tag_active_name_idx" {
		return fmt.Errorf("%s: %w", action, model.ErrTagNameConflict)
	}
	return failure(action, err)
}

func (r *Repository) DeleteTag(ctx context.Context, id, userID string, version, now int64) error {
	tag, err := r.db.Exec(ctx, `UPDATE tag_tab SET status='deleted',active_slot=NULL,version=version+1,
 updated_by_user_id=$2,updated_at_ms=$3 WHERE id=$1 AND version=$4 AND status='active'`, id, userID, now, version)
	if err != nil {
		return failure("delete tag", err)
	}
	if tag.RowsAffected() != 1 {
		return model.ErrConflict
	}
	return nil
}

func (r *Repository) AssignTags(ctx context.Context, gameID, userID string, ids []string, now int64) error {
	if err := model.ValidateTagIDs(ids); err != nil {
		return failure("validate assigned tags", err)
	}
	for _, id := range ids {
		if _, err := r.Tag(ctx, id); err != nil {
			return err
		}
	}
	if err := r.Execute(ctx, "DELETE FROM game_tag_tab WHERE game_id=$1", gameID); err != nil {
		return err
	}
	for _, id := range ids {
		if err := r.Execute(ctx, `INSERT INTO game_tag_tab(game_id,tag_id,assigned_by_user_id,created_at_ms)
 VALUES($1,$2,$3,$4)`, gameID, id, userID, now); err != nil {
			return err
		}
	}
	return nil
}
