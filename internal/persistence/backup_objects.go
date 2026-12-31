package persistence

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"

	"retrom/internal/model"
)

// ActiveLibraryBackupReferences returns one bounded page of active library-only durable files
// (excluding saves, KRKR legacy origins, and deleted/purged games).
func (r *Repository) ActiveLibraryBackupReferences(ctx context.Context, table, after string, limit int,
) ([]model.BackupFileRef, string, error) {
	if limit < 1 || limit > 1000 {
		return nil, "", model.ErrInvalid
	}
	var query, kind string
	switch table {
	case "game_file_tab":
		kind = "payload"
		query = `SELECT f.id,f.game_id,g.title||' / '||f.logical_key,f.storage_key,f.size_bytes,f.sha256
 FROM game_file_tab f JOIN game_tab g ON g.id=f.game_id
 WHERE f.status='active' AND g.status IN ('pending_review','published') AND f.id>$1
 ORDER BY f.id LIMIT $2`
	case "game_media_tab":
		kind = "media"
		query = `SELECT m.id,m.game_id,g.title||' / '||m.kind,m.storage_key,m.size_bytes,m.sha256
 FROM game_media_tab m JOIN game_tab g ON g.id=m.game_id
 WHERE m.status='active' AND g.status IN ('pending_review','published') AND m.id>$1
 ORDER BY m.id LIMIT $2`
	case "bios_file_tab":
		kind = "bios"
		query = `SELECT id,id,requirement_key||' / '||original_filename,storage_key,size_bytes,sha256
 FROM bios_file_tab WHERE status='active' AND id>$1 ORDER BY id LIMIT $2`
	case "game_translation_tab":
		kind = "translation"
		query = `SELECT t.id,t.game_id,g.title||' / '||t.name,t.storage_key,t.size_bytes,t.sha256
 FROM game_translation_tab t JOIN game_tab g ON g.id=t.game_id
 WHERE t.status='active' AND g.status IN ('pending_review','published') AND t.id>$1
 ORDER BY t.id LIMIT $2`
	default:
		return nil, "", model.ErrInvalid
	}
	return r.scanLibraryRefs(ctx, table, kind, query, after, limit)
}

func (r *Repository) scanLibraryRefs(ctx context.Context, table, kind, query, after string, limit int,
) ([]model.BackupFileRef, string, error) {
	rows, err := r.db.Query(ctx, query, after, limit)
	if err != nil {
		return nil, "", failure("list active library backup refs "+table, err)
	}
	defer rows.Close()
	refs := make([]model.BackupFileRef, 0)
	var lastID string
	count := 0
	for rows.Next() {
		var rowID, ownerID, displayName, key, digest string
		var size int64
		if err = rows.Scan(&rowID, &ownerID, &displayName, &key, &size, &digest); err != nil {
			return nil, "", failure("scan library backup ref "+table, err)
		}
		lastID = rowID
		count++
		refs = append(refs, model.BackupFileRef{
			Table:       table,
			RowID:       rowID,
			OwnerID:     ownerID,
			DisplayName: displayName,
			Kind:        kind,
			StorageKey:  key,
			SizeBytes:   size,
			SHA256:      digest,
		})
	}
	if err = rows.Err(); err != nil {
		return nil, "", failure("iterate library backup refs "+table, err)
	}
	if count < limit {
		lastID = ""
	}
	return refs, lastID, nil
}

// LibraryOwnsActiveFile reports whether storageKey is currently referenced by an active row in any
// of the four library tables belonging to a non-deleted game (or active BIOS).
func (r *Repository) LibraryOwnsActiveFile(ctx context.Context, key string) (bool, error) {
	var owned bool
	err := r.db.QueryRow(ctx, `SELECT EXISTS(
 SELECT 1 FROM game_file_tab f JOIN game_tab g ON g.id=f.game_id
  WHERE f.storage_key=$1 AND f.status='active' AND g.status IN ('pending_review','published')
 UNION ALL
 SELECT 1 FROM game_media_tab m JOIN game_tab g ON g.id=m.game_id
  WHERE m.storage_key=$1 AND m.status='active' AND g.status IN ('pending_review','published')
 UNION ALL
 SELECT 1 FROM bios_file_tab WHERE storage_key=$1 AND status='active'
 UNION ALL
 SELECT 1 FROM game_translation_tab t JOIN game_tab g ON g.id=t.game_id
  WHERE t.storage_key=$1 AND t.status='active' AND g.status IN ('pending_review','published')
)`, key).Scan(&owned)
	return owned, failure("check active library file ownership", err)
}

// EnsureBackupObject inserts a pending backup record if missing, or revives a previously deleted row.
func (r *Repository) EnsureBackupObject(ctx context.Context, obj model.BackupObject) (bool, error) {
	tag, err := r.db.Exec(ctx, `INSERT INTO backup_object_tab (
 storage_key,source_table,owner_id,display_name,plain_size_bytes,plain_sha256,
 chunk_size_bytes,chunk_count,uploaded_chunks,encryption_scheme,key_id,wrapped_dek,
 remote_prefix,status,attempt_count,next_retry_at_ms,last_error,synced_at_ms,deleted_at_ms,
 created_at_ms,updated_at_ms
) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,0,$9,$10,$11,$12,$13,0,$14,'',NULL,NULL,$14,$14)
ON CONFLICT (storage_key) DO UPDATE SET
 display_name=EXCLUDED.display_name,
 status=CASE
  WHEN backup_object_tab.status='deleted' AND backup_object_tab.uploaded_chunks=backup_object_tab.chunk_count
   AND backup_object_tab.synced_at_ms IS NOT NULL THEN 'synced'
  WHEN backup_object_tab.status='deleted' THEN 'pending'
  ELSE backup_object_tab.status
 END,
 deleted_at_ms=CASE WHEN backup_object_tab.status='deleted' THEN NULL ELSE backup_object_tab.deleted_at_ms END,
 updated_at_ms=CASE WHEN backup_object_tab.status='deleted' THEN EXCLUDED.updated_at_ms
  ELSE backup_object_tab.updated_at_ms END`,
		obj.StorageKey, obj.SourceTable, obj.OwnerID, obj.DisplayName,
		obj.PlainSizeBytes, obj.PlainSHA256, obj.ChunkSizeBytes, obj.ChunkCount,
		obj.EncryptionScheme, obj.KeyID, obj.WrappedDEK, obj.RemotePrefix,
		model.BackupStatusPending, obj.CreatedAtMs)
	if err != nil {
		return false, failure("ensure backup object", err)
	}
	return tag.RowsAffected() > 0, nil
}

func (r *Repository) ListNonDeletedBackupObjectKeys(ctx context.Context, after string, limit int,
) ([]string, string, error) {
	if limit < 1 || limit > 1000 {
		return nil, "", model.ErrInvalid
	}
	rows, err := r.db.Query(ctx, `SELECT storage_key FROM backup_object_tab
 WHERE status<>'deleted' AND storage_key>$1 ORDER BY storage_key LIMIT $2`, after, limit)
	if err != nil {
		return nil, "", failure("list active backup object keys", err)
	}
	defer rows.Close()
	keys := make([]string, 0)
	var last string
	for rows.Next() {
		var key string
		if err = rows.Scan(&key); err != nil {
			return nil, "", failure("scan backup object key", err)
		}
		last = key
		keys = append(keys, key)
	}
	if err = rows.Err(); err != nil {
		return nil, "", failure("iterate backup object keys", err)
	}
	if len(keys) < limit {
		last = ""
	}
	return keys, last, nil
}

func (r *Repository) MarkBackupObjectDeleted(ctx context.Context, storageKey string, now int64) error {
	return r.Execute(ctx, `UPDATE backup_object_tab
 SET status='deleted',deleted_at_ms=COALESCE(deleted_at_ms,$2),updated_at_ms=$2
 WHERE storage_key=$1 AND status<>'deleted'`, storageKey, now)
}

func (r *Repository) ListRunnableBackupObjects(ctx context.Context, now int64, limit int,
) ([]model.BackupObject, error) {
	if limit < 1 || limit > 200 {
		return nil, model.ErrInvalid
	}
	rows, err := r.db.Query(ctx, `SELECT `+backupObjectColumns+` FROM backup_object_tab
 WHERE status IN ('pending','uploading','failed') AND next_retry_at_ms<=$1
 ORDER BY next_retry_at_ms,updated_at_ms,storage_key LIMIT $2`, now, limit)
	if err != nil {
		return nil, failure("list runnable backup objects", err)
	}
	defer rows.Close()
	return scanBackupObjects(rows)
}

func (r *Repository) GetBackupObject(ctx context.Context, storageKey string) (model.BackupObject, error) {
	row := r.db.QueryRow(ctx, `SELECT `+backupObjectColumns+` FROM backup_object_tab WHERE storage_key=$1`, storageKey)
	return scanBackupObject(row)
}

func (r *Repository) GetBackupObjectsByKeys(ctx context.Context, keys []string,
) (map[string]model.BackupObject, error) {
	result := make(map[string]model.BackupObject, len(keys))
	if len(keys) == 0 {
		return result, nil
	}
	rows, err := r.db.Query(ctx, `SELECT `+backupObjectColumns+` FROM backup_object_tab
 WHERE storage_key = ANY($1::text[])`, keys)
	if err != nil {
		return nil, failure("load backup objects by keys", err)
	}
	defer rows.Close()
	items, err := scanBackupObjects(rows)
	if err != nil {
		return nil, err
	}
	for _, item := range items {
		result[item.StorageKey] = item
	}
	return result, nil
}

func (r *Repository) UpdateBackupObjectUploading(ctx context.Context, storageKey string, now int64) error {
	return r.Execute(ctx, `UPDATE backup_object_tab SET status='uploading',updated_at_ms=$2
 WHERE storage_key=$1`, storageKey, now)
}

func (r *Repository) ResetUploadingBackupObject(ctx context.Context, storageKey string, now int64) error {
	return r.Execute(ctx, `UPDATE backup_object_tab SET status='pending',updated_at_ms=$2
 WHERE storage_key=$1 AND status='uploading'`, storageKey, now)
}

func (r *Repository) ResetUploadingBackupObjects(ctx context.Context, now int64) (int64, error) {
	tag, err := r.db.Exec(ctx, `UPDATE backup_object_tab SET status='pending',updated_at_ms=$1
 WHERE status='uploading'`, now)
	if err != nil {
		return 0, failure("reset uploading backup objects", err)
	}
	return tag.RowsAffected(), nil
}

func (r *Repository) HasBackupObjectsWithDifferentKeyID(ctx context.Context, keyID string) (bool, error) {
	var exists bool
	err := r.db.QueryRow(ctx, `SELECT EXISTS(
 SELECT 1 FROM backup_object_tab WHERE status<>'deleted' AND key_id<>$1
)`, keyID).Scan(&exists)
	return exists, failure("check backup key id conflict", err)
}

func (r *Repository) ClearAllBackupSyncIndex(ctx context.Context) error {
	return r.Transaction(ctx, func(tx *Repository) error {
		if err := tx.Execute(ctx, `DELETE FROM backup_object_chunk_tab`); err != nil {
			return err
		}
		return tx.Execute(ctx, `DELETE FROM backup_object_tab`)
	})
}

func (r *Repository) UpsertBackupObjectChunk(ctx context.Context, chunk model.BackupObjectChunk) error {
	return r.Transaction(ctx, func(tx *Repository) error {
		if err := tx.Execute(ctx, `INSERT INTO backup_object_chunk_tab (
 storage_key,chunk_index,plain_offset,plain_size_bytes,plain_sha256,
 cipher_size_bytes,cipher_sha256,remote_key,remote_etag,created_at_ms
) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
ON CONFLICT (storage_key,chunk_index) DO UPDATE SET
 plain_offset=EXCLUDED.plain_offset,plain_size_bytes=EXCLUDED.plain_size_bytes,
 plain_sha256=EXCLUDED.plain_sha256,cipher_size_bytes=EXCLUDED.cipher_size_bytes,
 cipher_sha256=EXCLUDED.cipher_sha256,remote_key=EXCLUDED.remote_key,
 remote_etag=EXCLUDED.remote_etag,created_at_ms=EXCLUDED.created_at_ms`,
			chunk.StorageKey, chunk.ChunkIndex, chunk.PlainOffset, chunk.PlainSizeBytes,
			chunk.PlainSHA256, chunk.CipherSizeBytes, chunk.CipherSHA256,
			chunk.RemoteKey, chunk.RemoteETag, chunk.CreatedAtMs); err != nil {
			return err
		}
		return tx.Execute(ctx, `UPDATE backup_object_tab SET
 uploaded_chunks=(SELECT count(*) FROM backup_object_chunk_tab WHERE storage_key=$1),
 updated_at_ms=$2 WHERE storage_key=$1`, chunk.StorageKey, chunk.CreatedAtMs)
	})
}

func (r *Repository) MarkBackupObjectSynced(ctx context.Context, storageKey string, uploadedChunks, now int64) error {
	return r.Execute(ctx, `UPDATE backup_object_tab
 SET status='synced',uploaded_chunks=$2,last_error='',synced_at_ms=$3,updated_at_ms=$3
 WHERE storage_key=$1`, storageKey, uploadedChunks, now)
}

func (r *Repository) MarkBackupObjectFailed(ctx context.Context, storageKey, errMsg string,
	nextRetryAtMs, now int64,
) error {
	if len(errMsg) > 512 {
		errMsg = errMsg[:512]
	}
	return r.Execute(ctx, `UPDATE backup_object_tab
 SET status='failed',attempt_count=attempt_count+1,next_retry_at_ms=$2,last_error=$3,updated_at_ms=$4
 WHERE storage_key=$1`, storageKey, nextRetryAtMs, errMsg, now)
}

func (r *Repository) ResetFailedBackupObjects(ctx context.Context, now int64) (int64, error) {
	tag, err := r.db.Exec(ctx, `UPDATE backup_object_tab
 SET status='pending',next_retry_at_ms=$1,updated_at_ms=$1 WHERE status='failed'`, now)
	if err != nil {
		return 0, failure("reset failed backup objects", err)
	}
	return tag.RowsAffected(), nil
}

func (r *Repository) ListBackupObjectChunks(ctx context.Context, storageKey string,
) ([]model.BackupObjectChunk, error) {
	rows, err := r.db.Query(ctx, `SELECT storage_key,chunk_index,plain_offset,plain_size_bytes,plain_sha256,
 cipher_size_bytes,cipher_sha256,remote_key,remote_etag,created_at_ms
 FROM backup_object_chunk_tab WHERE storage_key=$1 ORDER BY chunk_index`, storageKey)
	if err != nil {
		return nil, failure("list backup object chunks", err)
	}
	defer rows.Close()
	return scanBackupChunks(rows)
}

func (r *Repository) ListBackupObjectChunksByKeys(ctx context.Context, keys []string,
) (map[string][]model.BackupObjectChunk, error) {
	result := make(map[string][]model.BackupObjectChunk, len(keys))
	if len(keys) == 0 {
		return result, nil
	}
	rows, err := r.db.Query(ctx, `SELECT storage_key,chunk_index,plain_offset,plain_size_bytes,plain_sha256,
 cipher_size_bytes,cipher_sha256,remote_key,remote_etag,created_at_ms
 FROM backup_object_chunk_tab WHERE storage_key = ANY($1::text[])
 ORDER BY storage_key,chunk_index`, keys)
	if err != nil {
		return nil, failure("list backup chunks by keys", err)
	}
	defer rows.Close()
	items, err := scanBackupChunks(rows)
	if err != nil {
		return nil, err
	}
	for _, item := range items {
		result[item.StorageKey] = append(result[item.StorageKey], item)
	}
	return result, nil
}

func (r *Repository) BackupStatusSummary(ctx context.Context) (model.BackupStatusSummary, error) {
	summary, _, err := r.BackupStatusSummaryWithRemaining(ctx)
	return summary, err
}

func (r *Repository) BackupStatusSummaryWithRemaining(ctx context.Context,
) (model.BackupStatusSummary, int64, error) {
	rows, err := r.db.Query(ctx, `SELECT status,count(*),COALESCE(sum(plain_size_bytes),0),
 COALESCE(sum(GREATEST(0, plain_size_bytes - LEAST(plain_size_bytes, uploaded_chunks * chunk_size_bytes))),0)
 FROM backup_object_tab GROUP BY status`)
	if err != nil {
		return model.BackupStatusSummary{}, 0, failure("summarize backup objects", err)
	}
	defer rows.Close()
	var summary model.BackupStatusSummary
	var remainingBytes int64
	for rows.Next() {
		var status string
		var count, totalBytes, remBytes int64
		if err = rows.Scan(&status, &count, &totalBytes, &remBytes); err != nil {
			return summary, 0, failure("scan backup summary", err)
		}
		bucket := model.BackupStatusBucket{Count: count, Bytes: totalBytes}
		switch status {
		case model.BackupStatusPending:
			summary.Pending = bucket
			remainingBytes += remBytes
		case model.BackupStatusUploading:
			summary.Uploading = bucket
			remainingBytes += remBytes
		case model.BackupStatusSynced:
			summary.Synced = bucket
		case model.BackupStatusFailed:
			summary.Failed = bucket
			remainingBytes += remBytes
		case model.BackupStatusDeleted:
			summary.Deleted = bucket
		}
	}
	return summary, remainingBytes, failure("iterate backup summary", rows.Err())
}

func (r *Repository) ListBackupObjects(ctx context.Context, q model.BackupObjectQuery,
) (model.BackupObjectPage, error) {
	page := model.BackupObjectPage{Offset: q.Offset, Limit: q.Limit, Items: []model.BackupObject{}}
	if q.Offset < 0 || q.Offset >= model.MaxBackupObjectsWindow || q.Limit < 1 {
		return page, model.ErrInvalid
	}
	whereSQL, args := buildBackupObjectsWhere(q)
	// Bounded count stops at MaxBackupObjectsWindow+1 rows so 100k+ tables never full-count.
	countSQL := fmt.Sprintf("SELECT count(*) FROM (SELECT 1 FROM backup_object_tab%s LIMIT %d) bounded",
		whereSQL, model.MaxBackupObjectsWindow+1)
	boundedCount, err := r.Count(ctx, countSQL, args...)
	if err != nil {
		return page, err
	}
	if boundedCount > model.MaxBackupObjectsWindow {
		page.Total = model.MaxBackupObjectsWindow
		page.Truncated = true
	} else {
		page.Total = boundedCount
	}
	effectiveLimit := min(q.Limit, model.MaxBackupObjectsWindow-q.Offset)
	limitIdx := len(args) + 1
	offsetIdx := len(args) + 2
	query := fmt.Sprintf("SELECT %s FROM backup_object_tab%s ORDER BY updated_at_ms DESC,storage_key LIMIT $%d OFFSET $%d",
		backupObjectColumns, whereSQL, limitIdx, offsetIdx)
	rows, err := r.db.Query(ctx, query, append(args, effectiveLimit, q.Offset)...)
	if err != nil {
		return page, failure("list backup objects", err)
	}
	defer rows.Close()
	items, err := scanBackupObjects(rows)
	if err != nil {
		return page, err
	}
	page.Items = items
	return page, nil
}

func buildBackupObjectsWhere(q model.BackupObjectQuery) (string, []any) {
	clauses := make([]string, 0, 3)
	args := make([]any, 0, 3)
	if q.Status != "" {
		args = append(args, q.Status)
		clauses = append(clauses, fmt.Sprintf("status=$%d", len(args)))
	}
	if q.SourceTable != "" {
		args = append(args, q.SourceTable)
		clauses = append(clauses, fmt.Sprintf("source_table=$%d", len(args)))
	}
	if search := escapeLike(strings.TrimSpace(q.Search)); search != "" {
		args = append(args, "%"+search+"%")
		idx := len(args)
		clauses = append(clauses, fmt.Sprintf(
			"(display_name ILIKE $%d ESCAPE '\\' OR storage_key ILIKE $%d ESCAPE '\\')", idx, idx))
	}
	if len(clauses) == 0 {
		return "", args
	}
	return " WHERE " + strings.Join(clauses, " AND "), args
}

func (r *Repository) ListGCCandidateBackupObjects(ctx context.Context, deletedBeforeMs int64,
	after string, limit int,
) ([]model.BackupObject, string, error) {
	if limit < 1 || limit > 1000 {
		return nil, "", model.ErrInvalid
	}
	rows, err := r.db.Query(ctx, `SELECT `+backupObjectColumns+` FROM backup_object_tab
 WHERE status='deleted' AND deleted_at_ms<=$1 AND storage_key>$2
 ORDER BY storage_key LIMIT $3`, deletedBeforeMs, after, limit)
	if err != nil {
		return nil, "", failure("list GC candidate backup objects", err)
	}
	defer rows.Close()
	items, err := scanBackupObjects(rows)
	if err != nil {
		return nil, "", err
	}
	next := ""
	if len(items) == limit {
		next = items[len(items)-1].StorageKey
	}
	return items, next, nil
}

// DeleteBackupObjectAndChunks removes a GC-eligible deleted backup object and its chunks atomically.
// It returns false without touching chunks if the row was concurrently revived, replaced, or removed.
func (r *Repository) DeleteBackupObjectAndChunks(ctx context.Context,
	storageKey, remotePrefix string, deletedBeforeMs int64,
) (bool, error) {
	var deleted bool
	err := r.Transaction(ctx, func(tx *Repository) error {
		tag, execErr := tx.db.Exec(ctx, `DELETE FROM backup_object_tab
 WHERE storage_key=$1 AND status='deleted' AND remote_prefix=$2 AND deleted_at_ms<=$3`,
			storageKey, remotePrefix, deletedBeforeMs)
		if execErr != nil {
			return failure("delete GC backup object", execErr)
		}
		if tag.RowsAffected() == 0 {
			return nil
		}
		if err := tx.Execute(ctx, `DELETE FROM backup_object_chunk_tab WHERE storage_key=$1`, storageKey); err != nil {
			return err
		}
		deleted = true
		return nil
	})
	return deleted, err
}

func (r *Repository) SaveSyncedBackupObjectWithChunks(ctx context.Context,
	obj model.BackupObject, chunks []model.BackupObjectChunk,
) error {
	if err := r.Execute(ctx, `INSERT INTO backup_object_tab (
 storage_key,source_table,owner_id,display_name,plain_size_bytes,plain_sha256,
 chunk_size_bytes,chunk_count,uploaded_chunks,encryption_scheme,key_id,wrapped_dek,
 remote_prefix,status,attempt_count,next_retry_at_ms,last_error,synced_at_ms,deleted_at_ms,
 created_at_ms,updated_at_ms
) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'synced',0,$14,'',$14,NULL,$14,$14)
ON CONFLICT (storage_key) DO UPDATE SET
 source_table=EXCLUDED.source_table,owner_id=EXCLUDED.owner_id,display_name=EXCLUDED.display_name,
 plain_size_bytes=EXCLUDED.plain_size_bytes,plain_sha256=EXCLUDED.plain_sha256,
 chunk_size_bytes=EXCLUDED.chunk_size_bytes,chunk_count=EXCLUDED.chunk_count,
 uploaded_chunks=EXCLUDED.uploaded_chunks,encryption_scheme=EXCLUDED.encryption_scheme,
 key_id=EXCLUDED.key_id,wrapped_dek=EXCLUDED.wrapped_dek,remote_prefix=EXCLUDED.remote_prefix,
 status='synced',last_error='',synced_at_ms=EXCLUDED.synced_at_ms,deleted_at_ms=NULL,
 updated_at_ms=EXCLUDED.updated_at_ms`,
		obj.StorageKey, obj.SourceTable, obj.OwnerID, obj.DisplayName,
		obj.PlainSizeBytes, obj.PlainSHA256, obj.ChunkSizeBytes, obj.ChunkCount,
		int64(len(chunks)), obj.EncryptionScheme, obj.KeyID, obj.WrappedDEK,
		obj.RemotePrefix, obj.UpdatedAtMs); err != nil {
		return err
	}
	if err := r.Execute(ctx, `DELETE FROM backup_object_chunk_tab WHERE storage_key=$1`, obj.StorageKey); err != nil {
		return err
	}
	for _, chunk := range chunks {
		if err := r.Execute(ctx, `INSERT INTO backup_object_chunk_tab (
 storage_key,chunk_index,plain_offset,plain_size_bytes,plain_sha256,
 cipher_size_bytes,cipher_sha256,remote_key,remote_etag,created_at_ms
) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
			obj.StorageKey, chunk.ChunkIndex, chunk.PlainOffset, chunk.PlainSizeBytes,
			chunk.PlainSHA256, chunk.CipherSizeBytes, chunk.CipherSHA256,
			chunk.RemoteKey, chunk.RemoteETag, obj.UpdatedAtMs); err != nil {
			return err
		}
	}
	return nil
}

const backupObjectColumns = `storage_key,source_table,owner_id,display_name,plain_size_bytes,plain_sha256,
 chunk_size_bytes,chunk_count,uploaded_chunks,encryption_scheme,key_id,wrapped_dek,
 remote_prefix,status,attempt_count,next_retry_at_ms,last_error,synced_at_ms,deleted_at_ms,
 created_at_ms,updated_at_ms`

func scanBackupObject(scanner interface{ Scan(...any) error }) (model.BackupObject, error) {
	var item model.BackupObject
	err := scanner.Scan(
		&item.StorageKey, &item.SourceTable, &item.OwnerID, &item.DisplayName,
		&item.PlainSizeBytes, &item.PlainSHA256, &item.ChunkSizeBytes, &item.ChunkCount,
		&item.UploadedChunks, &item.EncryptionScheme, &item.KeyID, &item.WrappedDEK,
		&item.RemotePrefix, &item.Status, &item.AttemptCount, &item.NextRetryAtMs,
		&item.LastError, &item.SyncedAtMs, &item.DeletedAtMs,
		&item.CreatedAtMs, &item.UpdatedAtMs,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.BackupObject{}, model.ErrNotFound
	}
	if err != nil {
		return model.BackupObject{}, fmt.Errorf("scan backup object: %w", err)
	}
	return item, nil
}

func scanBackupObjects(rows pgx.Rows) ([]model.BackupObject, error) {
	items := make([]model.BackupObject, 0)
	for rows.Next() {
		item, err := scanBackupObject(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, failure("iterate backup objects", rows.Err())
}

func scanBackupChunks(rows pgx.Rows) ([]model.BackupObjectChunk, error) {
	items := make([]model.BackupObjectChunk, 0)
	for rows.Next() {
		var c model.BackupObjectChunk
		if err := rows.Scan(
			&c.StorageKey, &c.ChunkIndex, &c.PlainOffset, &c.PlainSizeBytes, &c.PlainSHA256,
			&c.CipherSizeBytes, &c.CipherSHA256, &c.RemoteKey, &c.RemoteETag, &c.CreatedAtMs,
		); err != nil {
			return nil, failure("scan backup chunk", err)
		}
		items = append(items, c)
	}
	return items, failure("iterate backup chunks", rows.Err())
}
