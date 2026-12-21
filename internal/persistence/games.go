package persistence

import (
	"context"
	"fmt"

	"retrom/internal/model"
)

const gameExcludeNSFW = ` AND NOT (g.id = ANY(SELECT gt_nsfw.game_id FROM tag_tab t_nsfw
 JOIN game_tag_tab gt_nsfw ON gt_nsfw.tag_id=t_nsfw.id WHERE t_nsfw.status='active' AND t_nsfw.nsfw))`

const gameExcludeNSFWExists = ` AND NOT EXISTS(SELECT 1 FROM game_tag_tab gt_nsfw
 JOIN tag_tab t_nsfw ON t_nsfw.id=gt_nsfw.tag_id
 WHERE gt_nsfw.game_id=g.id AND t_nsfw.status='active' AND t_nsfw.nsfw)`

func gameNSFWClause(includeNSFW bool) string {
	if includeNSFW {
		return ""
	}
	return gameExcludeNSFW
}

const gameJSON = `jsonb_build_object('id',g.id,'platformInstanceId',g.platform_instance_id,'platformId',d.platform_id,
 'directoryName',d.name,'title',g.title,'titleLetter',g.title_initial,'sortName',g.title_sort_name,
 'description',g.description,'developer',g.developer,'publisher',g.publisher,
 'genre',
g.genre,
'players',
nullif(g.players,
''),
'releaseYear',
g.release_year,
'status',
g.status,
'source',
g.source,
'version',
g.version,

 'contentHash',g.content_hash,'createdAtMs',g.created_at_ms,'updatedAtMs',g.updated_at_ms,
 'favorite',EXISTS(SELECT 1 FROM favorite_tab f WHERE f.user_id=$1 AND f.game_id=g.id),
 'lastPlayedAtMs',(SELECT rg.last_played_at_ms FROM recent_game_tab rg WHERE rg.user_id=$1 AND rg.game_id=g.id),
 'tags',COALESCE((SELECT jsonb_agg(jsonb_build_object(
  'id',t.id,'name',t.name,'nsfw',t.nsfw,'version',t.version,'gameCount',0)
 ORDER BY t.name_key,t.id) FROM game_tag_tab gt JOIN tag_tab t ON t.id=gt.tag_id
 WHERE gt.game_id=g.id AND t.status='active'),'[]'::jsonb),
 'media',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',m.id,'kind',m.kind,'ordinal',m.ordinal,
 'mediaType',m.media_type,'url','/api/v1/games/'||g.id||'/media/'||m.id) ORDER BY m.kind,m.ordinal)
 FROM game_media_tab m WHERE m.game_id=g.id AND m.status='active'),'[]'::jsonb))`

const gameRelations = ` FROM game_tab g JOIN platform_instance_tab d ON d.id=g.platform_instance_id`

const gameFilter = ` WHERE g.status=$2 AND ($2<>'published' OR d.enabled)
 AND ($3='' OR g.title ILIKE '%'||$3||'%') AND ($4='' OR d.id=$4) AND ($5='' OR d.platform_id=$5)
 AND ($6='' OR EXISTS(SELECT 1 FROM game_tag_tab gt JOIN tag_tab t ON t.id=gt.tag_id
 WHERE gt.game_id=g.id AND t.id=$6 AND t.status='active'))
 AND (NOT $7 OR EXISTS(SELECT 1 FROM favorite_tab f WHERE f.game_id=g.id AND f.user_id=$1))
 AND ($8='' OR EXISTS(SELECT 1 FROM favorite_folder_game_tab ff WHERE ff.user_id=$1 AND ff.folder_id=$8
 AND ff.game_id=g.id))
 AND (NOT $9 OR NOT EXISTS(SELECT 1 FROM favorite_folder_game_tab ff WHERE ff.user_id=$1 AND ff.game_id=g.id))`

func gameFilterSQL(includeNSFW bool) string {
	return gameFilter + gameNSFWClause(includeNSFW)
}

func (r *Repository) Games(ctx context.Context, userID, status string, q model.Query) (model.Page[model.Game], error) {
	page := model.Page[model.Game]{Offset: q.Offset, Limit: q.Limit}
	if q.TagID != "" {
		if _, err := r.Tag(ctx, q.TagID); err != nil {
			return page, err
		}
	}
	args := []any{
		userID, status, q.Search, q.DirectoryID, q.PlatformID, q.TagID, q.Favorite, q.FolderID, q.Unclassified,
	}
	order, projection, relations := "g.title_sort_key,g.title,g.id", "g.id,g.title_sort_key,g.title", gameRelations
	outerOrder := "p.title_sort_key,p.title,p.id"
	switch q.Sort {
	case "recent":
		relations += " LEFT JOIN recent_game_tab rg ON rg.game_id=g.id AND rg.user_id=$1"
		projection += ",rg.last_played_at_ms"
		order = "rg.last_played_at_ms DESC NULLS LAST,g.title_sort_key,g.title,g.id"
		outerOrder = "p.last_played_at_ms DESC NULLS LAST,p.title_sort_key,p.title,p.id"
	case "random":
		projection += ",random() AS random_order"
		order, outerOrder = "random_order,g.id", "p.random_order,p.id"
	}
	filter := gameFilterSQL(q.IncludeNSFW)
	query := `WITH selected AS MATERIALIZED (SELECT ` + projection + relations + filter +
		` ORDER BY ` + order + ` LIMIT $10 OFFSET $11)
 SELECT ` + gameJSON + ` FROM selected p JOIN game_tab g ON g.id=p.id
 JOIN platform_instance_tab d ON d.id=g.platform_instance_id ORDER BY ` + outerOrder
	items, err := listJSON[model.Game](ctx, r, query, append(args, q.Limit, q.Offset)...)
	if err != nil {
		return page, err
	}
	count, err := r.Count(ctx, "SELECT count(*)"+gameRelations+filter, args...)
	page.Items = items
	page.Total = count
	return page, err
}

func (r *Repository) Game(ctx context.Context, userID, id, status string) (model.Game, error) {
	return readJSON[model.Game](ctx, r, "SELECT "+gameJSON+` FROM game_tab g
 JOIN platform_instance_tab d ON d.id=g.platform_instance_id WHERE g.id=$2 AND g.status=$3
 AND ($3<>'published' OR d.enabled)`,
		userID,
		id,
		status)
}

func (r *Repository) GameAccessible(ctx context.Context, id, status string) error {
	count, err := r.Count(ctx, `SELECT count(*) FROM game_tab g JOIN platform_instance_tab d ON d.id=g.platform_instance_id
 WHERE g.id=$1 AND g.status=$2 AND ($2<>'published' OR d.enabled)`, id, status)
	if err != nil {
		return err
	}
	if count != 1 {
		return model.ErrNotFound
	}
	return nil
}

func (r *Repository) GameDetail(ctx context.Context, userID, id, status string) (model.GameDetail, error) {
	result := model.GameDetail{Saves: []model.Save{}, Files: []model.GameFile{}, FavoriteFolderIDs: []string{}}
	game, err := r.Game(ctx, userID, id, status)
	if err != nil {
		return result, err
	}
	result.Game = game
	directory, err := r.Directory(ctx, game.PlatformInstanceID)
	if err != nil {
		return result, err
	}
	result.CoreIDs = directory.CoreIDs
	result.DefaultCoreID = directory.DefaultCoreID
	if err = r.db.QueryRow(ctx,
		"SELECT runtime_config_json FROM game_tab WHERE id=$1",
		id).Scan(&result.RuntimeConfig); err != nil {
		return result, failure("read runtime configuration", err)
	}
	files, err := r.GameFiles(ctx, id)
	result.Files = files
	if err != nil {
		return result, err
	}
	return result, nil
}

func (r *Repository) GameRuntimeDetail(ctx context.Context, userID, id, status string) (model.GameDetail, error) {
	detail, err := r.GameDetail(ctx, userID, id, status)
	if err != nil {
		return detail, err
	}
	detail.ContentFiles, err = r.ContentFiles(ctx, detail.Files)
	return detail, err
}

func (r *Repository) GameFiles(ctx context.Context, id string) ([]model.GameFile, error) {
	rows, err := r.db.Query(ctx, `SELECT id,logical_key,role,size_bytes,sha256,storage_key,ext_info
 FROM game_file_tab WHERE game_id=$1 AND status='active' ORDER BY logical_key`, id)
	if err != nil {
		return nil, failure("list game files", err)
	}
	defer rows.Close()
	files := make([]model.GameFile, 0)
	for rows.Next() {
		var file model.GameFile
		if err = rows.Scan(&file.ID,
			&file.LogicalKey,
			&file.Role,
			&file.SizeBytes,
			&file.SHA256,
			&file.StorageKey, &file.ExtInfo); err != nil {
			return nil, fmt.Errorf("read game file: %w", err)
		}
		if err = model.ValidateGameFileExtInfo(id, file); err != nil {
			return nil, fmt.Errorf("read game file extensions: %w", err)
		}
		files = append(files, file)
	}
	if err = rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate game files: %w", err)
	}
	return files, nil
}

func (r *Repository) MediaRef(ctx context.Context, gameID, mediaID string) (model.MediaRef, error) {
	var ref model.MediaRef
	err := r.db.QueryRow(ctx,
		"SELECT storage_key,sha256,kind,media_type FROM game_media_tab WHERE id=$1 AND game_id=$2 AND status='active'",
		mediaID, gameID).Scan(&ref.StorageKey, &ref.SHA256, &ref.Kind, &ref.MediaType)
	if err != nil {
		return model.MediaRef{}, failure("read media", err)
	}
	return ref, nil
}

func (r *Repository) LockGame(ctx context.Context, id string) (string, int64, error) {
	var status string
	var version int64
	err := r.db.QueryRow(ctx, "SELECT status,version FROM game_tab WHERE id=$1 FOR UPDATE", id).Scan(&status, &version)
	if err != nil {
		return "", 0, failure("lock game", err)
	}
	return status, version, nil
}

func (r *Repository) PublishedGameCount(ctx context.Context, includeNSFW bool) (int64, error) {
	return r.Count(ctx, `SELECT count(*) FROM game_tab g JOIN platform_instance_tab d ON d.id=g.platform_instance_id
 WHERE g.status='published' AND d.enabled`+gameNSFWClause(includeNSFW))
}
