package persistence

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	"retrom/internal/model"
)

// LibraryStateFingerprint computes a deterministic order-independent digest and counts across
// the 10 public game-library tables for auto-snapshot change detection.
func (r *Repository) LibraryStateFingerprint(ctx context.Context) (string, model.SnapshotCounts, error) {
	var counts model.SnapshotCounts
	var dHash, dcHash, tHash, gtHash, bHash, gHash, gfHash, gmHash, gtrHash int64
	var gfCount, gmCount, gtrCount, gfBytes, gmBytes, gtrBytes, bBytes int64
	err := r.db.QueryRow(ctx, `SELECT
 (SELECT count(*) FROM platform_instance_tab),
 (SELECT COALESCE(bit_xor(hashtextextended(id||':'||version||':'||updated_at_ms,0)),0) FROM platform_instance_tab),
 (SELECT COALESCE(bit_xor(hashtextextended(platform_instance_id||':'||core_id||':'||sort_order,0)),0)
  FROM platform_instance_core_tab),
 (SELECT count(*) FROM tag_tab WHERE status='active'),
 (SELECT COALESCE(bit_xor(hashtextextended(id||':'||version||':'||updated_at_ms||':'||nsfw::text,0)),0)
  FROM tag_tab WHERE status='active'),
 (SELECT COALESCE(bit_xor(hashtextextended(gt.game_id||':'||gt.tag_id,0)),0)
  FROM game_tag_tab gt JOIN game_tab g ON g.id=gt.game_id JOIN tag_tab t ON t.id=gt.tag_id
  WHERE g.status IN ('pending_review','published') AND t.status='active'),
 (SELECT count(*) FROM bios_file_tab WHERE status='active'),
 (SELECT COALESCE(sum(size_bytes),0) FROM bios_file_tab WHERE status='active'),
 (SELECT COALESCE(bit_xor(hashtextextended(id||':'||storage_key||':'||updated_at_ms,0)),0)
  FROM bios_file_tab WHERE status='active'),
 (SELECT count(*) FROM game_tab WHERE status IN ('pending_review','published')),
 (SELECT COALESCE(bit_xor(hashtextextended(id||':'||status||':'||version||':'||updated_at_ms,0)),0)
  FROM game_tab WHERE status IN ('pending_review','published')),
 (SELECT count(*) FROM game_file_tab f JOIN game_tab g ON g.id=f.game_id
  WHERE f.status='active' AND g.status IN ('pending_review','published')),
 (SELECT COALESCE(sum(f.size_bytes),0) FROM game_file_tab f JOIN game_tab g ON g.id=f.game_id
  WHERE f.status='active' AND g.status IN ('pending_review','published')),
 (SELECT COALESCE(bit_xor(hashtextextended(f.id||':'||f.storage_key||':'||f.updated_at_ms,0)),0)
  FROM game_file_tab f JOIN game_tab g ON g.id=f.game_id
  WHERE f.status='active' AND g.status IN ('pending_review','published')),
 (SELECT count(*) FROM game_media_tab m JOIN game_tab g ON g.id=m.game_id
  WHERE m.status='active' AND g.status IN ('pending_review','published')),
 (SELECT COALESCE(sum(m.size_bytes),0) FROM game_media_tab m JOIN game_tab g ON g.id=m.game_id
  WHERE m.status='active' AND g.status IN ('pending_review','published')),
 (SELECT COALESCE(bit_xor(hashtextextended(m.id||':'||m.storage_key||':'||m.updated_at_ms,0)),0)
  FROM game_media_tab m JOIN game_tab g ON g.id=m.game_id
  WHERE m.status='active' AND g.status IN ('pending_review','published')),
 (SELECT count(*) FROM game_translation_tab tr JOIN game_tab g ON g.id=tr.game_id
  WHERE tr.status='active' AND g.status IN ('pending_review','published')),
 (SELECT COALESCE(sum(tr.size_bytes),0) FROM game_translation_tab tr JOIN game_tab g ON g.id=tr.game_id
  WHERE tr.status='active' AND g.status IN ('pending_review','published')),
 (SELECT COALESCE(bit_xor(hashtextextended(tr.id||':'||tr.version||':'||COALESCE(tr.enabled_slot,0),0)),0)
  FROM game_translation_tab tr JOIN game_tab g ON g.id=tr.game_id
  WHERE tr.status='active' AND g.status IN ('pending_review','published'))`).Scan(
		&counts.Directories, &dHash, &dcHash,
		&counts.Tags, &tHash, &gtHash,
		&counts.BIOS, &bBytes, &bHash,
		&counts.Games, &gHash,
		&gfCount, &gfBytes, &gfHash,
		&gmCount, &gmBytes, &gmHash,
		&gtrCount, &gtrBytes, &gtrHash,
	)
	if err != nil {
		return "", counts, failure("compute library fingerprint", err)
	}
	counts.Files = counts.BIOS + gfCount + gmCount + gtrCount
	counts.TotalBytes = bBytes + gfBytes + gmBytes + gtrBytes
	raw := fmt.Sprintf("v1|%d:%d:%d|%d:%d:%d|%d:%d|%d:%d|%d:%d|%d:%d|%d:%d",
		counts.Directories, dHash, dcHash,
		counts.Tags, tHash, gtHash,
		counts.BIOS, bHash,
		counts.Games, gHash,
		gfCount, gfHash,
		gmCount, gmHash,
		gtrCount, gtrHash)
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:]), counts, nil
}

func (r *Repository) SnapshotDirectories(ctx context.Context) ([]model.SnapshotDirectory, error) {
	rows, err := r.db.Query(ctx, `SELECT id,platform_id,name,slug,description,default_core_id,
 enabled,version,created_at_ms,updated_at_ms FROM platform_instance_tab ORDER BY id`)
	if err != nil {
		return nil, failure("snapshot directories", err)
	}
	defer rows.Close()
	dirs := make([]model.SnapshotDirectory, 0)
	byID := make(map[string]int)
	for rows.Next() {
		var d model.SnapshotDirectory
		if err = rows.Scan(&d.ID, &d.PlatformID, &d.Name, &d.Slug, &d.Description,
			&d.DefaultCoreID, &d.Enabled, &d.Version, &d.CreatedAtMs, &d.UpdatedAtMs); err != nil {
			return nil, failure("scan snapshot directory", err)
		}
		d.Cores = []string{}
		byID[d.ID] = len(dirs)
		dirs = append(dirs, d)
	}
	if err = rows.Err(); err != nil {
		return nil, failure("iterate snapshot directories", err)
	}
	coreRows, err := r.db.Query(ctx, `SELECT platform_instance_id,core_id
 FROM platform_instance_core_tab ORDER BY platform_instance_id,sort_order,core_id`)
	if err != nil {
		return nil, failure("snapshot directory cores", err)
	}
	defer coreRows.Close()
	for coreRows.Next() {
		var dirID, coreID string
		if err = coreRows.Scan(&dirID, &coreID); err != nil {
			return nil, failure("scan snapshot directory core", err)
		}
		if idx, ok := byID[dirID]; ok {
			dirs[idx].Cores = append(dirs[idx].Cores, coreID)
		}
	}
	return dirs, failure("iterate snapshot directory cores", coreRows.Err())
}

func (r *Repository) SnapshotTags(ctx context.Context) ([]model.SnapshotTag, error) {
	rows, err := r.db.Query(ctx, `SELECT id,name,name_key,nsfw,version,created_at_ms,updated_at_ms
 FROM tag_tab WHERE status='active' ORDER BY id`)
	if err != nil {
		return nil, failure("snapshot tags", err)
	}
	defer rows.Close()
	tags := make([]model.SnapshotTag, 0)
	for rows.Next() {
		var t model.SnapshotTag
		if err = rows.Scan(&t.ID, &t.Name, &t.NameKey, &t.NSFW, &t.Version, &t.CreatedAtMs, &t.UpdatedAtMs); err != nil {
			return nil, failure("scan snapshot tag", err)
		}
		tags = append(tags, t)
	}
	return tags, failure("iterate snapshot tags", rows.Err())
}

func (r *Repository) SnapshotBIOSPage(ctx context.Context, after string, limit int,
) ([]model.SnapshotBIOS, string, error) {
	if limit < 1 || limit > 1000 {
		return nil, "", model.ErrInvalid
	}
	rows, err := r.db.Query(ctx, `SELECT id,requirement_key,original_filename,storage_key,
 size_bytes,sha256,created_at_ms,updated_at_ms
 FROM bios_file_tab WHERE status='active' AND id>$1 ORDER BY id LIMIT $2`, after, limit)
	if err != nil {
		return nil, "", failure("snapshot bios page", err)
	}
	defer rows.Close()
	items := make([]model.SnapshotBIOS, 0)
	for rows.Next() {
		var b model.SnapshotBIOS
		if err = rows.Scan(&b.ID, &b.RequirementKey, &b.OriginalFilename, &b.StorageKey,
			&b.SizeBytes, &b.SHA256, &b.CreatedAtMs, &b.UpdatedAtMs); err != nil {
			return nil, "", failure("scan snapshot bios", err)
		}
		items = append(items, b)
	}
	if err = rows.Err(); err != nil {
		return nil, "", failure("iterate snapshot bios", err)
	}
	next := ""
	if len(items) == limit {
		next = items[len(items)-1].ID
	}
	return items, next, nil
}

func (r *Repository) SnapshotGamesPage(ctx context.Context, after string, limit int,
) ([]model.SnapshotGame, string, error) {
	if limit < 1 || limit > 500 {
		return nil, "", model.ErrInvalid
	}
	rows, err := r.db.Query(ctx, `SELECT id,platform_instance_id,title,title_initial,description,
 developer,publisher,genre,players,release_year,content_hash,runtime_config_json,
 source,status,version,created_at_ms,updated_at_ms,title_sort_name,title_sort_key,title_order_version
 FROM game_tab WHERE status IN ('pending_review','published') AND id>$1 ORDER BY id LIMIT $2`, after, limit)
	if err != nil {
		return nil, "", failure("snapshot games page", err)
	}
	defer rows.Close()
	items := make([]model.SnapshotGame, 0)
	for rows.Next() {
		var g model.SnapshotGame
		if err = rows.Scan(&g.ID, &g.PlatformInstanceID, &g.Title, &g.TitleInitial, &g.Description,
			&g.Developer, &g.Publisher, &g.Genre, &g.Players, &g.ReleaseYear, &g.ContentHash,
			&g.RuntimeConfigJSON, &g.Source, &g.Status, &g.Version, &g.CreatedAtMs, &g.UpdatedAtMs,
			&g.TitleSortName, &g.TitleSortKey, &g.TitleOrderVersion); err != nil {
			return nil, "", failure("scan snapshot game", err)
		}
		items = append(items, g)
	}
	if err = rows.Err(); err != nil {
		return nil, "", failure("iterate snapshot games", err)
	}
	next := ""
	if len(items) == limit {
		next = items[len(items)-1].ID
	}
	return items, next, nil
}

// SnapshotGameAssets returns active tag IDs, files (with legacy KRKR origin_info stripped), media,
// and translations belonging to one active game.
func (r *Repository) SnapshotGameAssets(ctx context.Context, gameID string,
) ([]string, []model.SnapshotGameFile, []model.SnapshotGameMedia, []model.SnapshotGameTranslation, error) {
	tagIDs, err := r.snapshotGameTagIDs(ctx, gameID)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	files, err := r.snapshotGameFiles(ctx, gameID)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	media, err := r.snapshotGameMedia(ctx, gameID)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	translations, err := r.snapshotGameTranslations(ctx, gameID)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	return tagIDs, files, media, translations, nil
}

func (r *Repository) snapshotGameTagIDs(ctx context.Context, gameID string) ([]string, error) {
	rows, err := r.db.Query(ctx, `SELECT gt.tag_id FROM game_tag_tab gt
 JOIN tag_tab t ON t.id=gt.tag_id WHERE gt.game_id=$1 AND t.status='active' ORDER BY gt.tag_id`, gameID)
	if err != nil {
		return nil, failure("snapshot game tags", err)
	}
	defer rows.Close()
	ids := make([]string, 0)
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, failure("scan snapshot game tag", err)
		}
		ids = append(ids, id)
	}
	return ids, failure("iterate snapshot game tags", rows.Err())
}

func (r *Repository) snapshotGameFiles(ctx context.Context, gameID string) ([]model.SnapshotGameFile, error) {
	rows, err := r.db.Query(ctx, `SELECT id,game_id,logical_key,role,storage_key,size_bytes,sha256,
 ext_info,created_at_ms,updated_at_ms FROM game_file_tab
 WHERE game_id=$1 AND status='active' ORDER BY logical_key,id`, gameID)
	if err != nil {
		return nil, failure("snapshot game files", err)
	}
	defer rows.Close()
	items := make([]model.SnapshotGameFile, 0)
	for rows.Next() {
		var f model.SnapshotGameFile
		var rawExt []byte
		if err = rows.Scan(&f.ID, &f.GameID, &f.LogicalKey, &f.Role, &f.StorageKey,
			&f.SizeBytes, &f.SHA256, &rawExt, &f.CreatedAtMs, &f.UpdatedAtMs); err != nil {
			return nil, failure("scan snapshot game file", err)
		}
		cleaned, cleanErr := stripLegacyOriginInfo(rawExt)
		if cleanErr != nil {
			return nil, cleanErr
		}
		f.ExtInfo = cleaned
		items = append(items, f)
	}
	return items, failure("iterate snapshot game files", rows.Err())
}

func stripLegacyOriginInfo(raw []byte) (json.RawMessage, error) {
	if len(raw) == 0 {
		return json.RawMessage(`{}`), nil
	}
	var ext model.GameFileTabExtInfo
	if err := json.Unmarshal(raw, &ext); err != nil {
		return nil, failure("decode game file ext_info", err)
	}
	if ext.ConversionInfo != nil {
		ext.ConversionInfo.OriginInfo = nil
		if ext.ConversionInfo.Fingerprint == "" {
			ext.ConversionInfo = nil
		}
	}
	encoded, err := json.Marshal(ext)
	if err != nil {
		return nil, failure("encode cleaned ext_info", err)
	}
	return encoded, nil
}

func (r *Repository) snapshotGameMedia(ctx context.Context, gameID string) ([]model.SnapshotGameMedia, error) {
	rows, err := r.db.Query(ctx, `SELECT id,game_id,kind,ordinal,storage_key,media_type,
 width_px,height_px,size_bytes,sha256,created_at_ms,updated_at_ms
 FROM game_media_tab WHERE game_id=$1 AND status='active' ORDER BY kind,ordinal,id`, gameID)
	if err != nil {
		return nil, failure("snapshot game media", err)
	}
	defer rows.Close()
	items := make([]model.SnapshotGameMedia, 0)
	for rows.Next() {
		var m model.SnapshotGameMedia
		if err = rows.Scan(&m.ID, &m.GameID, &m.Kind, &m.Ordinal, &m.StorageKey, &m.MediaType,
			&m.WidthPx, &m.HeightPx, &m.SizeBytes, &m.SHA256, &m.CreatedAtMs, &m.UpdatedAtMs); err != nil {
			return nil, failure("scan snapshot game media", err)
		}
		items = append(items, m)
	}
	return items, failure("iterate snapshot game media", rows.Err())
}

func (r *Repository) snapshotGameTranslations(ctx context.Context, gameID string,
) ([]model.SnapshotGameTranslation, error) {
	rows, err := r.db.Query(ctx, `SELECT id,game_id,core_id,engine,name,language,storage_key,
 size_bytes,sha256,total_entries,translated_entries,total_speakers,translated_speakers,
 warning_count,enabled_slot IS NOT NULL,version,created_at_ms,updated_at_ms
 FROM game_translation_tab WHERE game_id=$1 AND status='active' ORDER BY id`, gameID)
	if err != nil {
		return nil, failure("snapshot game translations", err)
	}
	defer rows.Close()
	items := make([]model.SnapshotGameTranslation, 0)
	for rows.Next() {
		var tr model.SnapshotGameTranslation
		if err = rows.Scan(&tr.ID, &tr.GameID, &tr.CoreID, &tr.Engine, &tr.Name, &tr.Language,
			&tr.StorageKey, &tr.SizeBytes, &tr.SHA256, &tr.TotalEntries, &tr.TranslatedEntries,
			&tr.TotalSpeakers, &tr.TranslatedSpeakers, &tr.WarningCount, &tr.Enabled,
			&tr.Version, &tr.CreatedAtMs, &tr.UpdatedAtMs); err != nil {
			return nil, failure("scan snapshot game translation", err)
		}
		items = append(items, tr)
	}
	return items, failure("iterate snapshot game translations", rows.Err())
}

// SnapshotExistingAssets identifies which snapshot directories, tags, BIOS files, and games
// already exist in this database so restore previews calculate remaining disk space accurately.
type SnapshotExistingAssets struct {
	Directories int64
	Tags        int64
	BIOSIDs     map[string]struct{}
	BIOSReqKeys map[string]struct{}
	GameIDs     map[string]struct{}
}

func (r *Repository) SnapshotExistingAssetSets(ctx context.Context,
	dirIDs, tagIDs, biosIDs, biosReqKeys, gameIDs []string,
) (SnapshotExistingAssets, error) {
	res := SnapshotExistingAssets{
		BIOSIDs:     make(map[string]struct{}),
		BIOSReqKeys: make(map[string]struct{}),
		GameIDs:     make(map[string]struct{}),
	}
	var err error
	if len(dirIDs) > 0 {
		res.Directories, err = r.Count(ctx, `SELECT count(*) FROM platform_instance_tab WHERE id=ANY($1::text[])`, dirIDs)
		if err != nil {
			return res, err
		}
	}
	if len(tagIDs) > 0 {
		res.Tags, err = r.Count(ctx, `SELECT count(*) FROM tag_tab WHERE id=ANY($1::text[]) AND status='active'`, tagIDs)
		if err != nil {
			return res, err
		}
	}
	if err = r.loadExistingBIOSSets(ctx, biosIDs, biosReqKeys, &res); err != nil {
		return res, err
	}
	if err = r.loadExistingGameSet(ctx, gameIDs, &res); err != nil {
		return res, err
	}
	return res, nil
}

func (r *Repository) loadExistingBIOSSets(ctx context.Context,
	biosIDs, biosReqKeys []string, res *SnapshotExistingAssets,
) error {
	if len(biosIDs) == 0 && len(biosReqKeys) == 0 {
		return nil
	}
	rows, err := r.db.Query(ctx, `SELECT id,requirement_key FROM bios_file_tab
 WHERE status='active' AND (id=ANY($1::text[]) OR requirement_key=ANY($2::text[]))`, biosIDs, biosReqKeys)
	if err != nil {
		return failure("query existing bios for preview", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id, reqKey string
		if err = rows.Scan(&id, &reqKey); err != nil {
			return failure("scan existing bios for preview", err)
		}
		res.BIOSIDs[id] = struct{}{}
		res.BIOSReqKeys[reqKey] = struct{}{}
	}
	return failure("iterate existing bios for preview", rows.Err())
}

func (r *Repository) loadExistingGameSet(ctx context.Context,
	gameIDs []string, res *SnapshotExistingAssets,
) error {
	if len(gameIDs) == 0 {
		return nil
	}
	rows, err := r.db.Query(ctx, `SELECT id FROM game_tab
 WHERE id=ANY($1::text[]) AND status IN ('pending_review','published')`, gameIDs)
	if err != nil {
		return failure("query existing games for preview", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return failure("scan existing game for preview", err)
		}
		res.GameIDs[id] = struct{}{}
	}
	return failure("iterate existing games for preview", rows.Err())
}

// RestoreDirectory inserts a directory and its core list idempotently.
func (r *Repository) RestoreDirectory(ctx context.Context, dir model.SnapshotDirectory) (bool, error) {
	var skipped bool
	err := r.Transaction(ctx, func(tx *Repository) error {
		exists, err := tx.Count(ctx, `SELECT count(*) FROM platform_instance_tab WHERE id=$1`, dir.ID)
		if err != nil {
			return err
		}
		if exists > 0 {
			skipped = true
			return nil
		}
		if err = tx.Execute(ctx, `INSERT INTO platform_instance_tab (
 id,platform_id,name,slug,description,default_core_id,enabled,version,created_at_ms,updated_at_ms
) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
			dir.ID, dir.PlatformID, dir.Name, dir.Slug, dir.Description,
			dir.DefaultCoreID, dir.Enabled, dir.Version, dir.CreatedAtMs, dir.UpdatedAtMs); err != nil {
			return err
		}
		for idx, coreID := range dir.Cores {
			if err = tx.Execute(ctx, `INSERT INTO platform_instance_core_tab
 (platform_instance_id,core_id,sort_order) VALUES ($1,$2,$3)`,
				dir.ID, coreID, int64(idx)); err != nil {
				return err
			}
		}
		return nil
	})
	return skipped, err
}

// RestoreTag inserts a tag idempotently, returning the effective active tag ID (reusing an existing
// active tag when the same name_key already exists).
func (r *Repository) RestoreTag(ctx context.Context, tag model.SnapshotTag, adminUserID string,
) (string, bool, error) {
	var mappedID string
	var skipped bool
	err := r.Transaction(ctx, func(tx *Repository) error {
		var existingID string
		qErr := tx.db.QueryRow(ctx, `SELECT id FROM tag_tab WHERE id=$1 AND status='active'`, tag.ID).Scan(&existingID)
		if qErr == nil {
			mappedID = existingID
			skipped = true
			return nil
		}
		if !errors.Is(qErr, pgx.ErrNoRows) {
			return failure("check tag by id", qErr)
		}
		qErr = tx.db.QueryRow(ctx, `SELECT id FROM tag_tab WHERE name_key=$1 AND status='active'`,
			tag.NameKey).Scan(&existingID)
		if qErr == nil {
			mappedID = existingID
			skipped = true
			return nil
		}
		if !errors.Is(qErr, pgx.ErrNoRows) {
			return failure("check tag by name_key", qErr)
		}
		if err := tx.Execute(ctx, `INSERT INTO tag_tab (
 id,name,name_key,nsfw,status,version,created_by_user_id,updated_by_user_id,
 created_at_ms,updated_at_ms,active_slot
) VALUES ($1,$2,$3,$4,'active',$5,$6,$6,$7,$8,1)`,
			tag.ID, tag.Name, tag.NameKey, tag.NSFW, tag.Version, adminUserID,
			tag.CreatedAtMs, tag.UpdatedAtMs); err != nil {
			return err
		}
		mappedID = tag.ID
		return nil
	})
	return mappedID, skipped, err
}

// BIOSExistsActive checks if a BIOS row with the same ID or requirementKey is already active.
func (r *Repository) BIOSExistsActive(ctx context.Context, biosID, requirementKey string) (bool, string, error) {
	var storageKey string
	err := r.db.QueryRow(ctx, `SELECT storage_key FROM bios_file_tab
 WHERE status='active' AND (id=$1 OR requirement_key=$2) LIMIT 1`, biosID, requirementKey).Scan(&storageKey)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, "", nil
	}
	if err != nil {
		return false, "", failure("check active bios", err)
	}
	return true, storageKey, nil
}

// RestoreBIOS atomically inserts one active BIOS row along with its synced backup metadata.
func (r *Repository) RestoreBIOS(ctx context.Context, bios model.SnapshotBIOS,
	backupObj model.BackupObject, chunks []model.BackupObjectChunk,
) error {
	return r.Transaction(ctx, func(tx *Repository) error {
		if err := tx.Execute(ctx, `INSERT INTO bios_file_tab (
 id,requirement_key,original_filename,storage_key,size_bytes,sha256,
 status,created_at_ms,updated_at_ms,active_slot
) VALUES ($1,$2,$3,$4,$5,$6,'active',$7,$8,1)`,
			bios.ID, bios.RequirementKey, bios.OriginalFilename, bios.StorageKey,
			bios.SizeBytes, bios.SHA256, bios.CreatedAtMs, bios.UpdatedAtMs); err != nil {
			return err
		}
		return tx.SaveSyncedBackupObjectWithChunks(ctx, backupObj, chunks)
	})
}

// GameExistsActive reports whether gameID is already present as pending_review or published.
func (r *Repository) GameExistsActive(ctx context.Context, gameID string) (bool, error) {
	count, err := r.Count(ctx, `SELECT count(*) FROM game_tab
 WHERE id=$1 AND status IN ('pending_review','published')`, gameID)
	return count > 0, err
}

// RestoreGameBundle commits one complete game (metadata, files, package members, media, tags,
// translations, and synced backup mappings) in one short transaction.
type RestoreGameBundleInput struct {
	Game          model.SnapshotGame
	TagIDs        []string
	Files         []model.SnapshotGameFile
	MembersByFile map[string][]model.SnapshotGameMember
	Media         []model.SnapshotGameMedia
	Translations  []model.SnapshotGameTranslation
	Backups       []model.BackupObject
	ChunksByKey   map[string][]model.BackupObjectChunk
	AdminUserID   string
	NowMs         int64
}

func (r *Repository) RestoreGameBundle(ctx context.Context, in RestoreGameBundleInput) error {
	return r.Transaction(ctx, func(tx *Repository) error {
		if err := tx.insertRestoredGame(ctx, in.Game); err != nil {
			return err
		}
		if err := tx.insertRestoredGameFiles(ctx, in.Files, in.MembersByFile); err != nil {
			return err
		}
		if err := tx.insertRestoredGameMedia(ctx, in.Media); err != nil {
			return err
		}
		if err := tx.insertRestoredGameTags(ctx, in.Game.ID, in.TagIDs, in.AdminUserID, in.NowMs); err != nil {
			return err
		}
		if err := tx.insertRestoredTranslations(ctx, in.Translations, in.AdminUserID); err != nil {
			return err
		}
		for _, obj := range in.Backups {
			if err := tx.SaveSyncedBackupObjectWithChunks(ctx, obj, in.ChunksByKey[obj.StorageKey]); err != nil {
				return err
			}
		}
		return nil
	})
}

func (r *Repository) insertRestoredGame(ctx context.Context, g model.SnapshotGame) error {
	return r.Execute(ctx, `INSERT INTO game_tab (
 id,platform_instance_id,title,title_initial,description,developer,publisher,genre,players,
 release_year,content_hash,runtime_config_json,source,status,version,created_at_ms,updated_at_ms,
 deleted_at_ms,title_sort_name,title_sort_key,title_order_version
) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,NULL,$18,$19,$20)`,
		g.ID, g.PlatformInstanceID, g.Title, g.TitleInitial, g.Description,
		g.Developer, g.Publisher, g.Genre, g.Players, g.ReleaseYear, g.ContentHash,
		g.RuntimeConfigJSON, g.Source, g.Status, g.Version, g.CreatedAtMs, g.UpdatedAtMs,
		g.TitleSortName, g.TitleSortKey, g.TitleOrderVersion)
}

func (r *Repository) insertRestoredGameFiles(ctx context.Context, files []model.SnapshotGameFile,
	membersByFile map[string][]model.SnapshotGameMember,
) error {
	for _, f := range files {
		var packageSlot any
		if f.Role == "project_package" {
			packageSlot = int16(1)
		}
		ext := f.ExtInfo
		if len(ext) == 0 {
			ext = json.RawMessage(`{}`)
		}
		if err := r.Execute(ctx, `INSERT INTO game_file_tab (
 id,game_id,logical_key,role,storage_key,size_bytes,sha256,status,
 created_at_ms,updated_at_ms,active_slot,package_slot,ext_info
) VALUES ($1,$2,$3,$4,$5,$6,$7,'active',$8,$9,1,$10,$11)`,
			f.ID, f.GameID, f.LogicalKey, f.Role, f.StorageKey, f.SizeBytes, f.SHA256,
			f.CreatedAtMs, f.UpdatedAtMs, packageSlot, ext); err != nil {
			return err
		}
		if f.Role == "project_package" {
			if err := r.insertSnapshotMembers(ctx, f.ID, membersByFile[f.ID]); err != nil {
				return err
			}
		}
	}
	return nil
}

func (r *Repository) insertSnapshotMembers(ctx context.Context, fileID string,
	members []model.SnapshotGameMember,
) error {
	for start := 0; start < len(members); start += 1000 {
		end := min(start+1000, len(members))
		batch := members[start:end]
		paths := make([]string, len(batch))
		offsets := make([]int64, len(batch))
		sizes := make([]int64, len(batch))
		hashes := make([]string, len(batch))
		types := make([]string, len(batch))
		for i, m := range batch {
			paths[i] = m.LogicalPath
			offsets[i] = m.DataOffset
			sizes[i] = m.SizeBytes
			hashes[i] = m.SHA256
			types[i] = m.MediaType
		}
		if err := r.Execute(ctx, `INSERT INTO game_file_member_tab
 (game_file_id,logical_path,data_offset,size_bytes,sha256,media_type)
 SELECT $1,m.* FROM unnest($2::text[],$3::bigint[],$4::bigint[],$5::text[],$6::text[]) m`,
			fileID, paths, offsets, sizes, hashes, types); err != nil {
			return err
		}
	}
	return nil
}

func (r *Repository) insertRestoredGameMedia(ctx context.Context, media []model.SnapshotGameMedia) error {
	for _, m := range media {
		if err := r.Execute(ctx, `INSERT INTO game_media_tab (
 id,game_id,kind,ordinal,storage_key,media_type,width_px,height_px,
 size_bytes,sha256,status,created_at_ms,updated_at_ms,active_slot
) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'active',$11,$12,1)`,
			m.ID, m.GameID, m.Kind, m.Ordinal, m.StorageKey, m.MediaType,
			m.WidthPx, m.HeightPx, m.SizeBytes, m.SHA256, m.CreatedAtMs, m.UpdatedAtMs); err != nil {
			return err
		}
	}
	return nil
}

func (r *Repository) insertRestoredGameTags(ctx context.Context, gameID string, tagIDs []string,
	adminUserID string, nowMs int64,
) error {
	seen := make(map[string]struct{}, len(tagIDs))
	for _, tagID := range tagIDs {
		if _, dup := seen[tagID]; dup {
			continue
		}
		seen[tagID] = struct{}{}
		if err := r.Execute(ctx, `INSERT INTO game_tag_tab (game_id,tag_id,assigned_by_user_id,created_at_ms)
 VALUES ($1,$2,$3,$4) ON CONFLICT (game_id,tag_id) DO NOTHING`,
			gameID, tagID, adminUserID, nowMs); err != nil {
			return err
		}
	}
	return nil
}

func (r *Repository) insertRestoredTranslations(ctx context.Context,
	translations []model.SnapshotGameTranslation, adminUserID string,
) error {
	for _, tr := range translations {
		var enabledSlot any
		if tr.Enabled {
			enabledSlot = int16(1)
		}
		if err := r.Execute(ctx, `INSERT INTO game_translation_tab (
 id,game_id,core_id,engine,name,language,storage_key,size_bytes,sha256,
 total_entries,translated_entries,total_speakers,translated_speakers,warning_count,
 status,enabled_slot,version,created_by_user_id,created_at_ms,updated_at_ms
) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'active',$15,$16,$17,$18,$19)`,
			tr.ID, tr.GameID, tr.CoreID, tr.Engine, tr.Name, tr.Language,
			tr.StorageKey, tr.SizeBytes, tr.SHA256, tr.TotalEntries, tr.TranslatedEntries,
			tr.TotalSpeakers, tr.TranslatedSpeakers, tr.WarningCount, enabledSlot,
			tr.Version, adminUserID, tr.CreatedAtMs, tr.UpdatedAtMs); err != nil {
			return err
		}
	}
	return nil
}
