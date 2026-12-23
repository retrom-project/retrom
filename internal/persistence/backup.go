package persistence

import (
	"context"
	"encoding/json"

	"retrom/internal/model"
)

// ActiveBackupReferences returns one bounded page of active durable file references ordered by row ID.
// The returned cursor is empty when fewer than limit rows matched (the last page).
func (r *Repository) ActiveBackupReferences(ctx context.Context, table, after string, limit int,
) ([]model.BackupFileRef, string, error) {
	if limit < 1 || limit > 1000 {
		return nil, "", model.ErrInvalid
	}
	switch table {
	case "game_file_tab":
		return r.activeGameFileRefs(ctx, after, limit)
	case "game_media_tab":
		return r.activeSimpleRefs(ctx, table, "media", after, limit)
	case "bios_file_tab":
		return r.activeSimpleRefs(ctx, table, "bios", after, limit)
	case "save_tab":
		return r.activeSaveRefs(ctx, after, limit)
	case "game_translation_tab":
		return r.activeSimpleRefs(ctx, table, "translation", after, limit)
	case "game_translation_source_tab":
		return r.activeSimpleRefs(ctx, table, "translation-source", after, limit)
	default:
		return nil, "", model.ErrInvalid
	}
}

func (r *Repository) activeGameFileRefs(ctx context.Context, after string, limit int,
) ([]model.BackupFileRef, string, error) {
	rows, err := r.db.Query(ctx, `SELECT id,storage_key,size_bytes,sha256,ext_info FROM game_file_tab
 WHERE status='active' AND id>$1 ORDER BY id LIMIT $2`, after, limit)
	if err != nil {
		return nil, "", failure("list active game files", err)
	}
	defer rows.Close()
	refs := make([]model.BackupFileRef, 0)
	var lastID string
	count := 0
	for rows.Next() {
		var id, key, digest string
		var size int64
		var rawExt []byte
		if err = rows.Scan(&id, &key, &size, &digest, &rawExt); err != nil {
			return nil, "", failure("read active game file", err)
		}
		lastID = id
		count++
		refs = append(refs, model.BackupFileRef{
			Table: "game_file_tab", RowID: id, Kind: "payload",
			StorageKey: key, SizeBytes: size, SHA256: digest,
		})
		if origin, ok, decErr := decodeOriginRef(id, rawExt); decErr != nil {
			return nil, "", decErr
		} else if ok {
			refs = append(refs, origin)
		}
	}
	if err = rows.Err(); err != nil {
		return nil, "", failure("iterate active game files", err)
	}
	if count < limit {
		lastID = ""
	}
	return refs, lastID, nil
}

func decodeOriginRef(rowID string, rawExt []byte) (model.BackupFileRef, bool, error) {
	if len(rawExt) == 0 {
		return model.BackupFileRef{}, false, nil
	}
	var ext model.GameFileTabExtInfo
	if err := json.Unmarshal(rawExt, &ext); err != nil {
		return model.BackupFileRef{}, false, failure("decode game file ext_info", err)
	}
	if ext.ConversionInfo == nil || ext.ConversionInfo.OriginInfo == nil {
		return model.BackupFileRef{}, false, nil
	}
	origin := ext.ConversionInfo.OriginInfo
	return model.BackupFileRef{
		Table: "game_file_tab", RowID: rowID, Kind: "origin",
		StorageKey: origin.StorageKey, SizeBytes: origin.SizeBytes, SHA256: origin.SHA256,
	}, true, nil
}

func (r *Repository) activeSimpleRefs(ctx context.Context, table, kind, after string, limit int,
) ([]model.BackupFileRef, string, error) {
	query := `SELECT id,storage_key,size_bytes,sha256 FROM ` + table +
		` WHERE status='active' AND id>$1 ORDER BY id LIMIT $2`
	rows, err := r.db.Query(ctx, query, after, limit)
	if err != nil {
		return nil, "", failure("list active "+kind+" files", err)
	}
	defer rows.Close()
	refs := make([]model.BackupFileRef, 0)
	var lastID string
	count := 0
	for rows.Next() {
		var id, key, digest string
		var size int64
		if err = rows.Scan(&id, &key, &size, &digest); err != nil {
			return nil, "", failure("read active "+kind+" file", err)
		}
		lastID = id
		count++
		refs = append(refs, model.BackupFileRef{
			Table: table, RowID: id, Kind: kind,
			StorageKey: key, SizeBytes: size, SHA256: digest,
		})
	}
	if err = rows.Err(); err != nil {
		return nil, "", failure("iterate active "+kind+" files", err)
	}
	if count < limit {
		lastID = ""
	}
	return refs, lastID, nil
}

func (r *Repository) activeSaveRefs(ctx context.Context, after string, limit int,
) ([]model.BackupFileRef, string, error) {
	rows, err := r.db.Query(ctx, `SELECT id,storage_key,payload_size_bytes,payload_hash,COALESCE(screenshot_key,'')
 FROM save_tab WHERE status='active' AND id>$1 ORDER BY id LIMIT $2`, after, limit)
	if err != nil {
		return nil, "", failure("list active saves", err)
	}
	defer rows.Close()
	refs := make([]model.BackupFileRef, 0)
	var lastID string
	count := 0
	for rows.Next() {
		var id, key, digest, screenshot string
		var size int64
		if err = rows.Scan(&id, &key, &size, &digest, &screenshot); err != nil {
			return nil, "", failure("read active save", err)
		}
		lastID = id
		count++
		refs = append(refs, model.BackupFileRef{
			Table: "save_tab", RowID: id, Kind: "save",
			StorageKey: key, SizeBytes: size, SHA256: digest,
		})
		if screenshot != "" {
			refs = append(refs, model.BackupFileRef{
				Table: "save_tab", RowID: id, Kind: "screenshot",
				StorageKey: screenshot, SizeBytes: -1,
			})
		}
	}
	if err = rows.Err(); err != nil {
		return nil, "", failure("iterate active saves", err)
	}
	if count < limit {
		lastID = ""
	}
	return refs, lastID, nil
}
