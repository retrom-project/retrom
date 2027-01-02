package persistence

import (
	"context"
	"fmt"
	"strings"

	"retrom/internal/model"
)

// SearchCatalogRow holds the published game projection and optional ready embedding vector
// loaded from PostgreSQL to construct or patch an in-memory CatalogSnapshot.
type SearchCatalogRow struct {
	GameID             string
	PlatformInstanceID string
	PlatformID         string
	DirectoryName      string
	Title              string
	TitleInitial       string
	TitleSortName      string
	TitleSortKey       string
	Description        string
	Developer          string
	Publisher          string
	Genre              string
	Players            string
	ReleaseYear        *int64
	TagIDs             []string
	TagNames           []string
	IsNSFW             bool
	IsHack             bool
	EmbeddingModel     string
	EmbeddingDims      int
	EmbeddingEncoding  string
	EmbeddingHash      string
	EmbeddingVector    []byte
	EmbeddingStatus    string
}

// EmbeddingRowMeta holds lightweight status/hash metadata for one game_embedding_tab row
// without reading the binary vector payload.
type EmbeddingRowMeta struct {
	GameID        string
	Model         string
	Dimensions    int
	Encoding      string
	SourceHash    string
	Status        string
	AttemptCount  int64
	NextRetryAtMs int64
	UpdatedAtMs   int64
}

// LoadSearchCatalog loads all published games inside enabled directories along with active tags
// and matching ready embedding vectors ordered deterministically by title_sort_key, title, id.
func (r *Repository) LoadSearchCatalog(
	ctx context.Context,
	modelName string,
	dimensions int,
) ([]SearchCatalogRow, error) {
	rows, byID, err := r.loadCatalogBaseGames(ctx, nil)
	if err != nil || len(rows) == 0 {
		return rows, err
	}
	if err = r.attachCatalogTags(ctx, rows, byID, nil); err != nil {
		return nil, err
	}
	if strings.TrimSpace(modelName) != "" {
		if err = r.attachCatalogEmbeddings(ctx, rows, byID, nil, modelName, dimensions); err != nil {
			return nil, err
		}
	}
	return rows, nil
}

// LoadSearchCatalogByGameIDs loads the published catalog projection for a specific set of game IDs.
// Games that are no longer published or belong to disabled directories are absent from the result.
func (r *Repository) LoadSearchCatalogByGameIDs(
	ctx context.Context,
	gameIDs []string,
	modelName string,
	dimensions int,
) ([]SearchCatalogRow, error) {
	unique := dedupStrings(gameIDs)
	if len(unique) == 0 {
		return []SearchCatalogRow{}, nil
	}
	rows, byID, err := r.loadCatalogBaseGames(ctx, unique)
	if err != nil || len(rows) == 0 {
		return rows, err
	}
	if err = r.attachCatalogTags(ctx, rows, byID, unique); err != nil {
		return nil, err
	}
	if strings.TrimSpace(modelName) != "" {
		if err = r.attachCatalogEmbeddings(ctx, rows, byID, unique, modelName, dimensions); err != nil {
			return nil, err
		}
	}
	return rows, nil
}

func (r *Repository) loadCatalogBaseGames(
	ctx context.Context,
	gameIDs []string,
) ([]SearchCatalogRow, map[string]int, error) {
	query := `SELECT g.id,g.platform_instance_id,d.platform_id,d.name,g.title,g.title_initial,
 g.title_sort_name,g.title_sort_key,g.description,g.developer,g.publisher,g.genre,g.players,g.release_year
 FROM game_tab g JOIN platform_instance_tab d ON d.id=g.platform_instance_id
 WHERE g.status='published' AND d.enabled`
	var args []any
	if len(gameIDs) > 0 {
		query += ` AND g.id=ANY($1)`
		args = append(args, gameIDs)
	}
	query += ` ORDER BY g.title_sort_key,g.title,g.id`

	pgRows, err := r.db.Query(ctx, query, args...)
	if err != nil {
		return nil, nil, failure("load search catalog games", err)
	}
	defer pgRows.Close()

	capHint := 64
	if len(gameIDs) > 0 {
		capHint = len(gameIDs)
	}
	result := make([]SearchCatalogRow, 0, capHint)
	byID := make(map[string]int, capHint)
	for pgRows.Next() {
		var row SearchCatalogRow
		if err = pgRows.Scan(
			&row.GameID, &row.PlatformInstanceID, &row.PlatformID, &row.DirectoryName,
			&row.Title, &row.TitleInitial, &row.TitleSortName, &row.TitleSortKey,
			&row.Description, &row.Developer, &row.Publisher, &row.Genre, &row.Players, &row.ReleaseYear,
		); err != nil {
			return nil, nil, fmt.Errorf("scan search catalog game: %w", err)
		}
		byID[row.GameID] = len(result)
		result = append(result, row)
	}
	if err = pgRows.Err(); err != nil {
		return nil, nil, fmt.Errorf("iterate search catalog games: %w", err)
	}
	return result, byID, nil
}

func (r *Repository) attachCatalogTags(
	ctx context.Context,
	rows []SearchCatalogRow,
	byID map[string]int,
	gameIDs []string,
) error {
	query := `SELECT gt.game_id,t.id,t.name,t.nsfw
 FROM game_tag_tab gt
 JOIN tag_tab t ON t.id=gt.tag_id
 JOIN game_tab g ON g.id=gt.game_id
 JOIN platform_instance_tab d ON d.id=g.platform_instance_id
 WHERE g.status='published' AND d.enabled AND t.status='active'`
	var args []any
	if len(gameIDs) > 0 {
		query += ` AND gt.game_id=ANY($1)`
		args = append(args, gameIDs)
	}
	query += ` ORDER BY gt.game_id,t.name_key,t.id`

	pgRows, err := r.db.Query(ctx, query, args...)
	if err != nil {
		return failure("load search catalog tags", err)
	}
	defer pgRows.Close()

	for pgRows.Next() {
		var gameID, tagID, tagName string
		var nsfw bool
		if err = pgRows.Scan(&gameID, &tagID, &tagName, &nsfw); err != nil {
			return fmt.Errorf("scan search catalog tag: %w", err)
		}
		idx, ok := byID[gameID]
		if !ok {
			continue
		}
		rows[idx].TagIDs = append(rows[idx].TagIDs, tagID)
		rows[idx].TagNames = append(rows[idx].TagNames, tagName)
		if nsfw {
			rows[idx].IsNSFW = true
		}
		if strings.EqualFold(strings.TrimSpace(tagName), "hack") {
			rows[idx].IsHack = true
		}
	}
	if err = pgRows.Err(); err != nil {
		return fmt.Errorf("iterate search catalog tags: %w", err)
	}
	return nil
}

func (r *Repository) attachCatalogEmbeddings(
	ctx context.Context,
	rows []SearchCatalogRow,
	byID map[string]int,
	gameIDs []string,
	modelName string,
	dimensions int,
) error {
	query := `SELECT e.game_id,e.model,e.dimensions,e.encoding,e.source_hash,e.vector,e.status
 FROM game_embedding_tab e
 JOIN game_tab g ON g.id=e.game_id
 JOIN platform_instance_tab d ON d.id=g.platform_instance_id
 WHERE g.status='published' AND d.enabled
 AND e.status=$1 AND e.model=$2 AND ($3=0 OR e.dimensions=$3)`
	args := []any{model.EmbeddingStatusReady, modelName, dimensions}
	if len(gameIDs) > 0 {
		query += ` AND e.game_id=ANY($4)`
		args = append(args, gameIDs)
	}

	pgRows, err := r.db.Query(ctx, query, args...)
	if err != nil {
		return failure("load search catalog embeddings", err)
	}
	defer pgRows.Close()

	for pgRows.Next() {
		var gameID, embModel, enc, hash, status string
		var dims int
		var vec []byte
		if err = pgRows.Scan(&gameID, &embModel, &dims, &enc, &hash, &vec, &status); err != nil {
			return fmt.Errorf("scan search catalog embedding: %w", err)
		}
		idx, ok := byID[gameID]
		if !ok {
			continue
		}
		rows[idx].EmbeddingModel = embModel
		rows[idx].EmbeddingDims = dims
		rows[idx].EmbeddingEncoding = enc
		rows[idx].EmbeddingHash = hash
		rows[idx].EmbeddingVector = vec
		rows[idx].EmbeddingStatus = status
	}
	if err = pgRows.Err(); err != nil {
		return fmt.Errorf("iterate search catalog embeddings: %w", err)
	}
	return nil
}

// LoadEmbeddingStates loads lightweight status and hash metadata for all game_embedding_tab rows.
func (r *Repository) LoadEmbeddingStates(ctx context.Context) (map[string]EmbeddingRowMeta, error) {
	pgRows, err := r.db.Query(ctx, `SELECT game_id,model,dimensions,encoding,source_hash,
 status,attempt_count,next_retry_at_ms,updated_at_ms FROM game_embedding_tab`)
	if err != nil {
		return nil, failure("load embedding states", err)
	}
	defer pgRows.Close()

	result := make(map[string]EmbeddingRowMeta)
	for pgRows.Next() {
		var meta EmbeddingRowMeta
		if err = pgRows.Scan(
			&meta.GameID, &meta.Model, &meta.Dimensions, &meta.Encoding, &meta.SourceHash,
			&meta.Status, &meta.AttemptCount, &meta.NextRetryAtMs, &meta.UpdatedAtMs,
		); err != nil {
			return nil, fmt.Errorf("scan embedding state: %w", err)
		}
		result[meta.GameID] = meta
	}
	if err = pgRows.Err(); err != nil {
		return nil, fmt.Errorf("iterate embedding states: %w", err)
	}
	return result, nil
}

// UpsertGameEmbeddings writes a batch of ready game embeddings in a single SQL statement.
func (r *Repository) UpsertGameEmbeddings(ctx context.Context, rows []model.GameEmbedding) error {
	if len(rows) == 0 {
		return nil
	}
	n := len(rows)
	gameIDs := make([]string, n)
	models := make([]string, n)
	dims := make([]int32, n)
	encodings := make([]string, n)
	hashes := make([]string, n)
	vectors := make([][]byte, n)
	statuses := make([]string, n)
	attempts := make([]int64, n)
	nextRetries := make([]int64, n)
	lastErrors := make([]string, n)
	createdAt := make([]int64, n)
	updatedAt := make([]int64, n)
	for i, row := range rows {
		gameIDs[i] = row.GameID
		models[i] = row.Model
		dims[i] = int32(row.Dimensions)
		encodings[i] = row.Encoding
		hashes[i] = row.SourceHash
		vectors[i] = row.Vector
		statuses[i] = row.Status
		attempts[i] = row.AttemptCount
		nextRetries[i] = row.NextRetryAtMs
		lastErrors[i] = row.LastError
		createdAt[i] = row.CreatedAtMs
		updatedAt[i] = row.UpdatedAtMs
	}
	return r.Execute(ctx, `INSERT INTO game_embedding_tab (
 game_id,model,dimensions,encoding,source_hash,vector,status,
 attempt_count,next_retry_at_ms,last_error,created_at_ms,updated_at_ms
)
SELECT * FROM unnest(
 $1::text[],$2::text[],$3::integer[],$4::text[],$5::text[],$6::bytea[],$7::text[],
 $8::bigint[],$9::bigint[],$10::text[],$11::bigint[],$12::bigint[]
)
ON CONFLICT (game_id) DO UPDATE SET
 model=EXCLUDED.model,
 dimensions=EXCLUDED.dimensions,
 encoding=EXCLUDED.encoding,
 source_hash=EXCLUDED.source_hash,
 vector=EXCLUDED.vector,
 status=EXCLUDED.status,
 attempt_count=EXCLUDED.attempt_count,
 next_retry_at_ms=EXCLUDED.next_retry_at_ms,
 last_error=EXCLUDED.last_error,
 updated_at_ms=EXCLUDED.updated_at_ms`,
		gameIDs, models, dims, encodings, hashes, vectors, statuses,
		attempts, nextRetries, lastErrors, createdAt, updatedAt)
}

// MarkGameEmbeddingFailed records a failed embedding attempt with backoff timestamp.
func (r *Repository) MarkGameEmbeddingFailed(
	ctx context.Context,
	gameID, modelName string,
	dimensions int,
	sourceHash, lastError string,
	nextRetryAtMs, nowMs int64,
) error {
	return r.Execute(ctx, `INSERT INTO game_embedding_tab (
 game_id,model,dimensions,encoding,source_hash,vector,status,
 attempt_count,next_retry_at_ms,last_error,created_at_ms,updated_at_ms
) VALUES ($1,$2,$3,$4,$5,''::bytea,$6,1,$7,$8,$9,$9)
ON CONFLICT (game_id) DO UPDATE SET
 model=EXCLUDED.model,
 dimensions=EXCLUDED.dimensions,
 encoding=EXCLUDED.encoding,
 source_hash=EXCLUDED.source_hash,
 status=EXCLUDED.status,
 attempt_count=CASE
  WHEN game_embedding_tab.status=$6 AND game_embedding_tab.model=EXCLUDED.model
  THEN game_embedding_tab.attempt_count+1
  ELSE 1
 END,
 next_retry_at_ms=EXCLUDED.next_retry_at_ms,
 last_error=EXCLUDED.last_error,
 updated_at_ms=EXCLUDED.updated_at_ms`,
		gameID, modelName, dimensions, model.EmbeddingEncodingF16LE, sourceHash,
		model.EmbeddingStatusFailed, nextRetryAtMs, lastError, nowMs)
}

// RecentEmbeddingFailures returns up to limit recently failed published game embeddings.
func (r *Repository) RecentEmbeddingFailures(ctx context.Context, limit int) ([]model.EmbeddingFailureItem, error) {
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	pgRows, err := r.db.Query(ctx, `SELECT e.game_id,g.title,e.attempt_count,e.last_error,
 e.updated_at_ms,e.next_retry_at_ms
 FROM game_embedding_tab e
 JOIN game_tab g ON g.id=e.game_id
 JOIN platform_instance_tab d ON d.id=g.platform_instance_id
 WHERE e.status=$1 AND g.status='published' AND d.enabled
 ORDER BY e.updated_at_ms DESC,e.game_id ASC
 LIMIT $2`, model.EmbeddingStatusFailed, limit)
	if err != nil {
		return nil, failure("list recent embedding failures", err)
	}
	defer pgRows.Close()

	items := make([]model.EmbeddingFailureItem, 0, limit)
	for pgRows.Next() {
		var item model.EmbeddingFailureItem
		if err = pgRows.Scan(
			&item.GameID, &item.Title, &item.AttemptCount, &item.LastError,
			&item.UpdatedAtMs, &item.NextRetryAtMs,
		); err != nil {
			return nil, fmt.Errorf("scan embedding failure: %w", err)
		}
		items = append(items, item)
	}
	if err = pgRows.Err(); err != nil {
		return nil, fmt.Errorf("iterate embedding failures: %w", err)
	}
	return items, nil
}

// DeleteOrphanEmbeddings deletes embedding rows whose game is no longer published in an enabled directory.
func (r *Repository) DeleteOrphanEmbeddings(ctx context.Context) (int64, error) {
	tag, err := r.db.Exec(ctx, `DELETE FROM game_embedding_tab e
 WHERE NOT EXISTS (
  SELECT 1 FROM game_tab g JOIN platform_instance_tab d ON d.id=g.platform_instance_id
  WHERE g.id=e.game_id AND g.status='published' AND d.enabled
 )`)
	if err != nil {
		return 0, failure("delete orphan embeddings", err)
	}
	return tag.RowsAffected(), nil
}

// DeleteGameEmbeddings removes embedding rows for specific games.
func (r *Repository) DeleteGameEmbeddings(ctx context.Context, gameIDs []string) error {
	unique := dedupStrings(gameIDs)
	if len(unique) == 0 {
		return nil
	}
	return r.Execute(ctx, `DELETE FROM game_embedding_tab WHERE game_id=ANY($1)`, unique)
}

// PurgeAllEmbeddings deletes all rows from game_embedding_tab.
func (r *Repository) PurgeAllEmbeddings(ctx context.Context) error {
	return r.Execute(ctx, `DELETE FROM game_embedding_tab`)
}

// ResetFailedEmbeddings clears retry backoff on failed rows so the worker retries immediately.
func (r *Repository) ResetFailedEmbeddings(ctx context.Context) error {
	return r.Execute(ctx, `UPDATE game_embedding_tab SET next_retry_at_ms=0 WHERE status=$1`,
		model.EmbeddingStatusFailed)
}

// ResetEmbeddingsForForceReindex invalidates stored source hashes so every published game
// becomes stale and is re-embedded by the worker without spiking failed counts.
func (r *Repository) ResetEmbeddingsForForceReindex(ctx context.Context) error {
	return r.Execute(ctx, `UPDATE game_embedding_tab
 SET source_hash='',attempt_count=0,next_retry_at_ms=0,last_error=''`)
}
