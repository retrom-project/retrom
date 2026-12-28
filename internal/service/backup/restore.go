package backup

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"slices"

	"github.com/google/uuid"

	"retrom/internal/format/backupcrypto"
	"retrom/internal/model"
	"retrom/internal/persistence"
)

const restoreFreeSpaceBufferBytes int64 = 1024 * 1024 * 1024 // 1 GiB

// PreviewRestoreFromS3 inspects an S3 snapshot without modifying DB or managed files.
func (m *Manager) PreviewRestoreFromS3(ctx context.Context, snapshotID string,
) (model.BackupRestorePreview, error) {
	if !m.Enabled() {
		return model.BackupRestorePreview{}, fmt.Errorf("preview S3 restore: %w", ErrBackupDisabled)
	}
	meta, err := m.resolveSnapshotMeta(ctx, snapshotID)
	if err != nil {
		return model.BackupRestorePreview{}, err
	}
	rc, _, err := m.Remote.GetObject(ctx, meta.ObjectKey)
	if err != nil {
		return model.BackupRestorePreview{}, fmt.Errorf("open S3 snapshot %s: %w", meta.ObjectKey, err)
	}
	defer closeFile(rc)
	preview, err := m.inspectSnapshotStream(ctx, rc, "s3", meta.SnapshotID, "")
	if err != nil {
		return model.BackupRestorePreview{}, err
	}
	return preview, nil
}

// PreviewRestoreFromUpload stores an uploaded .retrom-snap in work/temporary/, validates it,
// and returns a preview with an uploadToken that StartRestore can consume.
func (m *Manager) PreviewRestoreFromUpload(ctx context.Context, body io.Reader,
) (model.BackupRestorePreview, error) {
	if !m.Enabled() {
		return model.BackupRestorePreview{}, fmt.Errorf("preview uploaded restore: %w", ErrBackupDisabled)
	}
	m.cleanupStaleUploadedPreviews()
	tempKey, tempAbs, err := m.Storage.TemporaryPath()
	if err != nil {
		return model.BackupRestorePreview{}, fmt.Errorf("allocate snapshot upload path: %w", err)
	}
	if err = saveBoundedSnapshotUpload(ctx, tempAbs, body); err != nil {
		_ = m.Storage.Remove(tempKey)
		return model.BackupRestorePreview{}, err
	}
	file, err := os.Open(tempAbs)
	if err != nil {
		_ = m.Storage.Remove(tempKey)
		return model.BackupRestorePreview{}, fmt.Errorf("open uploaded snapshot: %w", err)
	}
	defer closeFile(file)

	token := uuid.NewString()
	preview, err := m.inspectSnapshotStream(ctx, file, "upload", "", token)
	if err != nil {
		_ = m.Storage.Remove(tempKey)
		return model.BackupRestorePreview{}, err
	}
	if !preview.KeyMatches {
		_ = m.Storage.Remove(tempKey)
		preview.UploadToken = ""
		return preview, nil
	}
	m.mu.Lock()
	m.uploadedPreviews[token] = uploadedPreviewEntry{tempKey: tempKey, createdAt: m.Now()}
	m.mu.Unlock()
	return preview, nil
}

func saveBoundedSnapshotUpload(ctx context.Context, targetAbs string, body io.Reader) error {
	out, err := os.OpenFile(targetAbs, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return fmt.Errorf("create uploaded snapshot temp file: %w", err)
	}
	defer closeFile(out)
	limited := io.LimitReader(&ctxReader{ctx: ctx, r: body}, model.MaxBackupSnapshotUploadBytes+1)
	copied, err := io.Copy(out, limited)
	if err != nil {
		return fmt.Errorf("write uploaded snapshot: %w", err)
	}
	if copied == 0 || copied > model.MaxBackupSnapshotUploadBytes {
		return fmt.Errorf("snapshot upload size %d out of bounds: %w", copied, model.ErrInvalid)
	}
	if err = out.Sync(); err != nil {
		return fmt.Errorf("sync uploaded snapshot: %w", err)
	}
	return nil
}

type ctxReader struct {
	ctx context.Context
	r   io.Reader
}

func (c *ctxReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, fmt.Errorf("read cancelled: %w", err)
	}
	n, err := c.r.Read(p)
	if errors.Is(err, io.EOF) {
		return n, io.EOF
	}
	if err != nil {
		return n, fmt.Errorf("read backup stream: %w", err)
	}
	return n, nil
}

func (m *Manager) inspectSnapshotStream(ctx context.Context, src io.Reader,
	source, snapshotID, uploadToken string,
) (model.BackupRestorePreview, error) {
	// Check key match before full decrypt so mismatched keys still return structured feedback.
	headerKeyID, wrapped, err := backupcrypto.InspectSnapshotEnvelope(src)
	if err != nil {
		return model.BackupRestorePreview{}, fmt.Errorf("inspect snapshot envelope: %w", err)
	}
	if headerKeyID != m.Config.KeyID {
		return model.BackupRestorePreview{
			Source:      source,
			SnapshotID:  snapshotID,
			UploadToken: uploadToken,
			KeyID:       headerKeyID,
			KeyMatches:  false,
		}, nil
	}
	dek, err := backupcrypto.UnwrapDEK(m.Config.MasterKey, wrapped)
	if err != nil {
		return model.BackupRestorePreview{}, fmt.Errorf("unwrap snapshot DEK: %w", err)
	}
	reader, err := openSnapshotReaderFromBody(src, headerKeyID, dek)
	if err != nil {
		return model.BackupRestorePreview{}, err
	}
	defer closeFile(reader)

	var dirIDs, tagIDs, biosIDs, gameIDs []string
	var maxFileBytes int64
	for {
		if err = ctx.Err(); err != nil {
			return model.BackupRestorePreview{}, fmt.Errorf("preview cancelled: %w", err)
		}
		kind, raw, nextErr := reader.Next()
		if errors.Is(nextErr, io.EOF) {
			break
		}
		if nextErr != nil {
			return model.BackupRestorePreview{}, fmt.Errorf("read snapshot during preview: %w", nextErr)
		}
		if err = collectPreviewIDs(kind, raw, &dirIDs, &tagIDs, &biosIDs, &gameIDs, &maxFileBytes); err != nil {
			return model.BackupRestorePreview{}, err
		}
	}
	exDirs, exTags, exBIOS, exGames, err := m.Repository.SnapshotExistingCounts(ctx, dirIDs, tagIDs, biosIDs, gameIDs)
	if err != nil {
		return model.BackupRestorePreview{}, fmt.Errorf("check existing snapshot records: %w", err)
	}
	freeBytes, err := m.Storage.FreeBytes()
	if err != nil {
		return model.BackupRestorePreview{}, fmt.Errorf("check local free bytes: %w", err)
	}
	required := reader.Header.Counts.TotalBytes + maxFileBytes + restoreFreeSpaceBufferBytes
	resolvedID := snapshotID
	if resolvedID == "" {
		resolvedID = reader.Header.SnapshotID
	}
	return model.BackupRestorePreview{
		Source:              source,
		SnapshotID:          resolvedID,
		UploadToken:         uploadToken,
		CreatedAtMs:         reader.Header.CreatedAtMs,
		KeyID:               headerKeyID,
		KeyMatches:          true,
		Counts:              reader.Header.Counts,
		ExistingDirectories: exDirs,
		ExistingTags:        exTags,
		ExistingBIOS:        exBIOS,
		ExistingGames:       exGames,
		RequiredBytes:       required,
		AvailableBytes:      freeBytes,
		SufficientDiskSpace: freeBytes >= required,
	}, nil
}

func collectPreviewIDs(kind string, raw []byte,
	dirIDs, tagIDs, biosIDs, gameIDs *[]string, maxFileBytes *int64,
) error {
	switch kind {
	case "directory":
		var rec model.SnapshotDirectoryRecord
		if err := json.Unmarshal(raw, &rec); err != nil {
			return fmt.Errorf("decode preview directory: %w", err)
		}
		*dirIDs = append(*dirIDs, rec.Directory.ID)
	case "tag":
		var rec model.SnapshotTagRecord
		if err := json.Unmarshal(raw, &rec); err != nil {
			return fmt.Errorf("decode preview tag: %w", err)
		}
		*tagIDs = append(*tagIDs, rec.Tag.ID)
	case "bios":
		var rec model.SnapshotBIOSRecord
		if err := json.Unmarshal(raw, &rec); err != nil {
			return fmt.Errorf("decode preview bios: %w", err)
		}
		*biosIDs = append(*biosIDs, rec.BIOS.ID)
		*maxFileBytes = max(*maxFileBytes, rec.BIOS.SizeBytes)
	case "game":
		var rec model.SnapshotGameRecord
		if err := json.Unmarshal(raw, &rec); err != nil {
			return fmt.Errorf("decode preview game: %w", err)
		}
		*gameIDs = append(*gameIDs, rec.Game.ID)
		for _, f := range rec.Files {
			*maxFileBytes = max(*maxFileBytes, f.SizeBytes)
		}
		for _, med := range rec.Media {
			*maxFileBytes = max(*maxFileBytes, med.SizeBytes)
		}
	}
	return nil
}

// StartRestore launches an asynchronous restore job from an S3 snapshot or a previewed uploadToken.
func (m *Manager) StartRestore(ctx context.Context, adminUserID, snapshotID, uploadToken string,
	skipMissingAttachments bool,
) error {
	if !m.Enabled() {
		return fmt.Errorf("start restore: %w", ErrBackupDisabled)
	}
	if !model.UUID(adminUserID) || (snapshotID == "" && uploadToken == "") ||
		(snapshotID != "" && uploadToken != "") {
		return model.ErrInvalid
	}
	tempSnapKey, cleanupTemp, err := m.prepareSnapshotFileForRestore(ctx, snapshotID, uploadToken)
	if err != nil {
		return err
	}
	runCtx, cancel := m.detachedTaskContext(ctx)
	if err = m.beginTask(model.BackupTaskKindRestore, cancel); err != nil {
		cancel()
		cleanupTemp()
		return err
	}
	m.backgroundWg.Add(1)
	go func() {
		defer m.backgroundWg.Done()
		defer cancel()
		defer cleanupTemp()
		err := m.executeRestoreFromTempFile(runCtx, adminUserID, tempSnapKey, skipMissingAttachments)
		m.finishTask(runCtx, err)
	}()
	return nil
}

// RunRestoreSync executes a full restore synchronously (primarily for deterministic integration tests).
func (m *Manager) RunRestoreSync(ctx context.Context, adminUserID, snapshotID string,
	skipMissingAttachments bool,
) (model.BackupTaskState, error) {
	if !m.Enabled() {
		return model.BackupTaskState{}, fmt.Errorf("sync restore: %w", ErrBackupDisabled)
	}
	tempSnapKey, cleanupTemp, err := m.prepareSnapshotFileForRestore(ctx, snapshotID, "")
	if err != nil {
		return model.BackupTaskState{}, err
	}
	defer cleanupTemp()
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	if err = m.beginTask(model.BackupTaskKindRestore, cancel); err != nil {
		return model.BackupTaskState{}, err
	}
	execErr := m.executeRestoreFromTempFile(runCtx, adminUserID, tempSnapKey, skipMissingAttachments)
	m.finishTask(runCtx, execErr)
	m.mu.Lock()
	state := cloneTaskState(m.task)
	m.mu.Unlock()
	return state, execErr
}

func (m *Manager) prepareSnapshotFileForRestore(ctx context.Context, snapshotID, uploadToken string,
) (string, func(), error) {
	if uploadToken != "" {
		m.mu.Lock()
		entry, ok := m.uploadedPreviews[uploadToken]
		if ok {
			delete(m.uploadedPreviews, uploadToken)
		}
		m.mu.Unlock()
		if !ok {
			return "", func() {}, model.ErrNotFound
		}
		return entry.tempKey, func() { _ = m.Storage.Remove(entry.tempKey) }, nil
	}
	meta, err := m.resolveSnapshotMeta(ctx, snapshotID)
	if err != nil {
		return "", func() {}, err
	}
	tempKey, tempAbs, err := m.Storage.TemporaryPath()
	if err != nil {
		return "", func() {}, fmt.Errorf("allocate snapshot download path: %w", err)
	}
	cleanup := func() { _ = m.Storage.Remove(tempKey) }
	rc, _, err := m.Remote.GetObject(ctx, meta.ObjectKey)
	if err != nil {
		cleanup()
		return "", func() {}, fmt.Errorf("download snapshot %s: %w", meta.ObjectKey, err)
	}
	defer closeFile(rc)
	if err = copyToNewFile(ctx, tempAbs, rc); err != nil {
		cleanup()
		return "", func() {}, err
	}
	return tempKey, cleanup, nil
}

func copyToNewFile(ctx context.Context, absPath string, src io.Reader) error {
	out, err := os.OpenFile(absPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return fmt.Errorf("create temp snapshot file: %w", err)
	}
	defer closeFile(out)
	if _, err = io.Copy(out, &ctxReader{ctx: ctx, r: src}); err != nil {
		return fmt.Errorf("copy snapshot to temp file: %w", err)
	}
	if err = out.Sync(); err != nil {
		return fmt.Errorf("sync temp snapshot file: %w", err)
	}
	return nil
}

type pendingGameBundle struct {
	record        model.SnapshotGameRecord
	membersByFile map[string][]model.SnapshotGameMember
}

func (m *Manager) executeRestoreFromTempFile(ctx context.Context, adminUserID, tempSnapKey string,
	skipMissingAttachments bool,
) error {
	absPath, err := m.Storage.Absolute(tempSnapKey)
	if err != nil {
		return fmt.Errorf("resolve temp snapshot path: %w", err)
	}
	file, err := os.Open(absPath)
	if err != nil {
		return fmt.Errorf("open temp snapshot file: %w", err)
	}
	defer closeFile(file)

	reader, err := backupcrypto.OpenSnapshotReader(file, m.Config.MasterKey)
	if err != nil {
		return fmt.Errorf("open snapshot for restore: %w", err)
	}
	defer closeFile(reader)

	counts := reader.Header.Counts
	m.updateTask(func(s *model.BackupTaskState) {
		s.TotalItems = counts.Directories + counts.Tags + counts.BIOS + counts.Games
		s.TotalBytes = counts.TotalBytes
	})

	tagMap := make(map[string]string)
	var pendingGame *pendingGameBundle

	flushPendingGame := func() error {
		if pendingGame == nil {
			return nil
		}
		bundle := pendingGame
		pendingGame = nil
		return m.restoreOneGame(ctx, adminUserID, bundle, tagMap, skipMissingAttachments)
	}

	for {
		if err = ctx.Err(); err != nil {
			return fmt.Errorf("restore cancelled: %w", err)
		}
		kind, raw, nextErr := reader.Next()
		if errors.Is(nextErr, io.EOF) {
			if err = flushPendingGame(); err != nil {
				return err
			}
			break
		}
		if nextErr != nil {
			return fmt.Errorf("read snapshot stream during restore: %w", nextErr)
		}
		if kind == "game_members" {
			if err = appendGameMembers(pendingGame, raw); err != nil {
				return err
			}
			continue
		}
		if err = flushPendingGame(); err != nil {
			return err
		}
		if err = m.dispatchRestoreRecord(ctx, adminUserID, kind, raw, tagMap, &pendingGame); err != nil {
			return err
		}
	}
	if _, err = m.Repository.RefreshTitleOrder(ctx); err != nil {
		slog.Warn("refresh title order after restore", "error", err)
	}
	return nil
}

func appendGameMembers(pending *pendingGameBundle, raw []byte) error {
	if pending == nil {
		return fmt.Errorf("orphan game_members record: %w", ErrSnapshotCorrupt)
	}
	var rec model.SnapshotGameMembersRecord
	if err := json.Unmarshal(raw, &rec); err != nil {
		return fmt.Errorf("decode game_members record: %w", err)
	}
	if rec.GameID != pending.record.Game.ID {
		return fmt.Errorf("game_members gameId mismatch: %w", ErrSnapshotCorrupt)
	}
	pending.membersByFile[rec.GameFileID] = append(pending.membersByFile[rec.GameFileID], rec.Members...)
	return nil
}

func (m *Manager) dispatchRestoreRecord(ctx context.Context, adminUserID, kind string,
	raw []byte, tagMap map[string]string, pendingGame **pendingGameBundle,
) error {
	switch kind {
	case "directory":
		return m.restoreDirectoryRecord(ctx, raw)
	case "tag":
		return m.restoreTagRecord(ctx, adminUserID, raw, tagMap)
	case "bios":
		return m.restoreBIOSRecord(ctx, raw)
	case "game":
		var rec model.SnapshotGameRecord
		if err := json.Unmarshal(raw, &rec); err != nil {
			return fmt.Errorf("decode game record: %w", err)
		}
		*pendingGame = &pendingGameBundle{
			record:        rec,
			membersByFile: make(map[string][]model.SnapshotGameMember),
		}
		return nil
	default:
		return nil
	}
}

func (m *Manager) restoreDirectoryRecord(ctx context.Context, raw []byte) error {
	var rec model.SnapshotDirectoryRecord
	if err := json.Unmarshal(raw, &rec); err != nil {
		return fmt.Errorf("decode directory record: %w", err)
	}
	m.updateTask(func(s *model.BackupTaskState) { s.CurrentItem = "目录: " + rec.Directory.Name; s.CurrentFile = "" })
	m.applyRestoreDirectory(ctx, rec.Directory)
	return nil
}

func (m *Manager) applyRestoreDirectory(ctx context.Context, dir model.SnapshotDirectory) {
	skipped, err := m.Repository.RestoreDirectory(ctx, dir)
	if err != nil {
		m.appendTaskFailure(model.BackupTaskIssue{
			Category: "directory", ItemID: dir.ID, DisplayName: dir.Name,
			Reason: "db_conflict", Detail: err.Error(),
		})
		return
	}
	m.updateTask(func(s *model.BackupTaskState) {
		if skipped {
			s.SkippedItems++
		} else {
			s.CompletedItems++
		}
	})
}

func (m *Manager) restoreTagRecord(ctx context.Context, adminUserID string, raw []byte,
	tagMap map[string]string,
) error {
	var rec model.SnapshotTagRecord
	if err := json.Unmarshal(raw, &rec); err != nil {
		return fmt.Errorf("decode tag record: %w", err)
	}
	m.applyRestoreTag(ctx, adminUserID, rec.Tag, tagMap)
	return nil
}

func (m *Manager) applyRestoreTag(ctx context.Context, adminUserID string,
	tag model.SnapshotTag, tagMap map[string]string,
) {
	mappedID, skipped, err := m.Repository.RestoreTag(ctx, tag, adminUserID)
	if err != nil {
		m.appendTaskFailure(model.BackupTaskIssue{
			Category: "tag", ItemID: tag.ID, DisplayName: tag.Name,
			Reason: "db_conflict", Detail: err.Error(),
		})
		return
	}
	tagMap[tag.ID] = mappedID
	m.updateTask(func(s *model.BackupTaskState) {
		if skipped {
			s.SkippedItems++
		} else {
			s.CompletedItems++
		}
	})
}

func (m *Manager) restoreBIOSRecord(ctx context.Context, raw []byte) error {
	var rec model.SnapshotBIOSRecord
	if err := json.Unmarshal(raw, &rec); err != nil {
		return fmt.Errorf("decode bios record: %w", err)
	}
	label := rec.BIOS.RequirementKey + " / " + rec.BIOS.OriginalFilename
	m.updateTask(func(s *model.BackupTaskState) { s.CurrentItem = "BIOS: " + label; s.CurrentFile = rec.BIOS.StorageKey })
	exists, _, err := m.Repository.BIOSExistsActive(ctx, rec.BIOS.ID, rec.BIOS.RequirementKey)
	if err != nil {
		return fmt.Errorf("check bios existence %s: %w", rec.BIOS.ID, err)
	}
	if exists {
		m.updateTask(func(s *model.BackupTaskState) {
			s.SkippedItems++
			s.ProcessedBytes += rec.BIOS.SizeBytes
		})
		return nil
	}
	tempKey, dlErr := m.downloadBackupRefToTemp(ctx, rec.Backup)
	if dlErr != nil {
		if ctx.Err() != nil {
			return dlErr
		}
		m.appendTaskFailure(model.BackupTaskIssue{
			Category: "bios", ItemID: rec.BIOS.ID, DisplayName: label,
			StorageKey: rec.BIOS.StorageKey, SourceTable: "bios_file_tab", RowID: rec.BIOS.ID,
			Reason: "download_failed", Detail: dlErr.Error(),
		})
		return nil
	}
	backupObj, chunks, convErr := m.snapshotRefToModel(rec.Backup)
	if convErr != nil {
		_ = m.Storage.Remove(tempKey)
		return convErr
	}
	m.publishAndCommitBIOS(ctx, rec.BIOS, label, tempKey, backupObj, chunks)
	return nil
}

func (m *Manager) publishAndCommitBIOS(ctx context.Context, bios model.SnapshotBIOS, label, tempKey string,
	backupObj model.BackupObject, chunks []model.BackupObjectChunk,
) {
	if pubErr := m.Storage.PublishAtKey(tempKey, bios.StorageKey); pubErr != nil {
		_ = m.Storage.Remove(tempKey)
		m.appendTaskFailure(model.BackupTaskIssue{
			Category: "bios", ItemID: bios.ID, DisplayName: label,
			StorageKey: bios.StorageKey, SourceTable: "bios_file_tab", RowID: bios.ID,
			Reason: "publish_failed", Detail: pubErr.Error(),
		})
		return
	}
	if dbErr := m.Repository.RestoreBIOS(ctx, bios, backupObj, chunks); dbErr != nil {
		_ = m.Storage.Remove(bios.StorageKey)
		m.appendTaskFailure(model.BackupTaskIssue{
			Category: "bios", ItemID: bios.ID, DisplayName: label,
			StorageKey: bios.StorageKey, SourceTable: "bios_file_tab", RowID: bios.ID,
			Reason: "db_write_failed", Detail: dbErr.Error(),
		})
		return
	}
	m.updateTask(func(s *model.BackupTaskState) { s.CompletedItems++ })
}

type stagedFile struct {
	tempKey    string
	storageKey string
	ref        model.SnapshotBackupRef
}

func (m *Manager) restoreOneGame(ctx context.Context, adminUserID string, bundle *pendingGameBundle,
	tagMap map[string]string, skipMissingAttachments bool,
) error {
	g := bundle.record.Game
	m.updateTask(func(s *model.BackupTaskState) { s.CurrentItem = "游戏: " + g.Title; s.CurrentFile = "" })
	exists, err := m.Repository.GameExistsActive(ctx, g.ID)
	if err != nil {
		return fmt.Errorf("check game existence %s: %w", g.ID, err)
	}
	if exists {
		m.updateTask(func(s *model.BackupTaskState) {
			s.SkippedItems++
			s.ProcessedBytes += gameRecordTotalBytes(bundle.record)
		})
		return nil
	}
	backupByKey := make(map[string]model.SnapshotBackupRef, len(bundle.record.Backups))
	for _, b := range bundle.record.Backups {
		backupByKey[b.StorageKey] = b
	}

	var staged []stagedFile
	cleanupStaged := func() {
		for _, sf := range staged {
			_ = m.Storage.Remove(sf.tempKey)
		}
	}

	// 1. Download all primary game files (required).
	for _, f := range bundle.record.Files {
		sf, dlErr := m.stageGameAsset(ctx, backupByKey, f.StorageKey)
		if dlErr != nil {
			cleanupStaged()
			if ctx.Err() != nil {
				return dlErr
			}
			m.appendTaskFailure(model.BackupTaskIssue{
				Category: "game", ItemID: g.ID, DisplayName: g.Title + " / " + f.LogicalKey,
				StorageKey: f.StorageKey, SourceTable: "game_file_tab", RowID: f.ID,
				Reason: "download_failed", Detail: dlErr.Error(),
			})
			return nil
		}
		staged = append(staged, sf)
	}

	// 2. Download media & translations (optionally skippable).
	keptMedia, okMedia, err := stageOptionalAssets(ctx, m, bundle.record.Media,
		backupByKey, skipMissingAttachments, &staged,
		func(item model.SnapshotGameMedia) (string, model.BackupTaskIssue) {
			return item.StorageKey, model.BackupTaskIssue{
				Category: "media", ItemID: g.ID, DisplayName: g.Title + " / " + item.Kind,
				StorageKey: item.StorageKey, SourceTable: "game_media_tab", RowID: item.ID,
				Reason: "attachment_missing",
			}
		})
	if err != nil {
		cleanupStaged()
		return err
	}
	if !okMedia {
		cleanupStaged()
		return nil
	}
	keptTrans, okTrans, err := stageOptionalAssets(ctx, m, bundle.record.Translations,
		backupByKey, skipMissingAttachments, &staged,
		func(item model.SnapshotGameTranslation) (string, model.BackupTaskIssue) {
			return item.StorageKey, model.BackupTaskIssue{
				Category: "translation", ItemID: g.ID, DisplayName: g.Title + " / " + item.Name,
				StorageKey: item.StorageKey, SourceTable: "game_translation_tab", RowID: item.ID,
				Reason: "attachment_missing",
			}
		})
	if err != nil {
		cleanupStaged()
		return err
	}
	if !okTrans {
		cleanupStaged()
		return nil
	}

	return m.publishAndCommitRestoredGame(ctx, adminUserID, bundle, tagMap, staged, keptMedia, keptTrans)
}

func (m *Manager) stageGameAsset(ctx context.Context, backupByKey map[string]model.SnapshotBackupRef,
	storageKey string,
) (stagedFile, error) {
	ref, ok := backupByKey[storageKey]
	if !ok {
		return stagedFile{}, fmt.Errorf("missing backup metadata for %s: %w", storageKey, ErrSnapshotCorrupt)
	}
	m.updateTask(func(s *model.BackupTaskState) { s.CurrentFile = storageKey })
	tempKey, err := m.downloadBackupRefToTemp(ctx, ref)
	if err != nil {
		return stagedFile{}, err
	}
	return stagedFile{tempKey: tempKey, storageKey: storageKey, ref: ref}, nil
}

func stageOptionalAssets[T any](ctx context.Context, m *Manager, items []T,
	backupByKey map[string]model.SnapshotBackupRef, skipMissing bool, staged *[]stagedFile,
	describe func(T) (string, model.BackupTaskIssue),
) ([]T, bool, error) {
	kept := make([]T, 0, len(items))
	for _, item := range items {
		storageKey, issue := describe(item)
		sf, err := m.stageGameAsset(ctx, backupByKey, storageKey)
		if err != nil {
			if ctx.Err() != nil {
				return nil, false, err
			}
			issue.Detail = err.Error()
			if skipMissing {
				m.appendTaskWarning(issue)
				continue
			}
			m.appendTaskFailure(issue)
			return nil, false, nil
		}
		*staged = append(*staged, sf)
		kept = append(kept, item)
	}
	return kept, true, nil
}

func (m *Manager) publishAndCommitRestoredGame(ctx context.Context, adminUserID string,
	bundle *pendingGameBundle, tagMap map[string]string, staged []stagedFile,
	keptMedia []model.SnapshotGameMedia, keptTrans []model.SnapshotGameTranslation,
) error {
	backups := make([]model.BackupObject, 0, len(staged))
	chunksByKey := make(map[string][]model.BackupObjectChunk, len(staged))
	for _, sf := range staged {
		obj, chunks, err := m.snapshotRefToModel(sf.ref)
		if err != nil {
			for _, s := range staged {
				_ = m.Storage.Remove(s.tempKey)
			}
			return err
		}
		backups = append(backups, obj)
		chunksByKey[obj.StorageKey] = chunks
	}
	m.applyPublishAndCommitGame(ctx, adminUserID, bundle, tagMap, staged, keptMedia, keptTrans, backups, chunksByKey)
	return nil
}

func (m *Manager) applyPublishAndCommitGame(ctx context.Context, adminUserID string,
	bundle *pendingGameBundle, tagMap map[string]string, staged []stagedFile,
	keptMedia []model.SnapshotGameMedia, keptTrans []model.SnapshotGameTranslation,
	backups []model.BackupObject, chunksByKey map[string][]model.BackupObjectChunk,
) {
	g := bundle.record.Game
	published := make([]string, 0, len(staged))
	rollbackFiles := func() {
		for _, sf := range staged {
			_ = m.Storage.Remove(sf.tempKey)
		}
		for _, key := range published {
			_ = m.Storage.Remove(key)
		}
	}
	for _, sf := range staged {
		if pubErr := m.Storage.PublishAtKey(sf.tempKey, sf.storageKey); pubErr != nil {
			rollbackFiles()
			m.appendTaskFailure(model.BackupTaskIssue{
				Category: "game", ItemID: g.ID, DisplayName: g.Title,
				StorageKey: sf.storageKey, Reason: "publish_failed", Detail: pubErr.Error(),
			})
			return
		}
		published = append(published, sf.storageKey)
	}
	mappedTags := make([]string, 0, len(bundle.record.TagIDs))
	for _, tid := range bundle.record.TagIDs {
		if mapped, ok := tagMap[tid]; ok {
			mappedTags = append(mappedTags, mapped)
		} else {
			mappedTags = append(mappedTags, tid)
		}
	}
	dbErr := m.Repository.RestoreGameBundle(ctx, persistence.RestoreGameBundleInput{
		Game:          g,
		TagIDs:        mappedTags,
		Files:         bundle.record.Files,
		MembersByFile: bundle.membersByFile,
		Media:         keptMedia,
		Translations:  keptTrans,
		Backups:       backups,
		ChunksByKey:   chunksByKey,
		AdminUserID:   adminUserID,
		NowMs:         m.Now().UnixMilli(),
	})
	if dbErr != nil {
		rollbackFiles()
		m.appendTaskFailure(model.BackupTaskIssue{
			Category: "game", ItemID: g.ID, DisplayName: g.Title,
			Reason: "db_write_failed", Detail: dbErr.Error(),
		})
		return
	}
	m.updateTask(func(s *model.BackupTaskState) { s.CompletedItems++ })
}

func (m *Manager) prepareDownloadRef(ref model.SnapshotBackupRef) ([]byte, []model.BackupObjectChunk, error) {
	if ref.KeyID != m.Config.KeyID {
		return nil, nil, fmt.Errorf("backup key %s != configured %s: %w",
			ref.KeyID, m.Config.KeyID, backupcrypto.ErrKeyMismatch)
	}
	wrapped, err := base64.StdEncoding.DecodeString(ref.WrappedDEK)
	if err != nil {
		return nil, nil, fmt.Errorf("decode wrapped DEK: %w", err)
	}
	dek, err := backupcrypto.UnwrapDEK(m.Config.MasterKey, wrapped)
	if err != nil {
		return nil, nil, fmt.Errorf("unwrap DEK for %s: %w", ref.StorageKey, err)
	}
	chunks := append([]model.BackupObjectChunk{}, ref.Chunks...)
	slices.SortFunc(chunks, func(a, b model.BackupObjectChunk) int {
		if a.ChunkIndex < b.ChunkIndex {
			return -1
		}
		if a.ChunkIndex > b.ChunkIndex {
			return 1
		}
		return 0
	})
	if int64(len(chunks)) != ref.ChunkCount {
		return nil, nil, fmt.Errorf("chunk count %d != %d for %s: %w",
			len(chunks), ref.ChunkCount, ref.StorageKey, ErrSnapshotCorrupt)
	}
	for idx, chunk := range chunks {
		if chunk.ChunkIndex != int64(idx) {
			return nil, nil, fmt.Errorf("non-contiguous chunk index %d for %s: %w",
				chunk.ChunkIndex, ref.StorageKey, ErrSnapshotCorrupt)
		}
	}
	return dek, chunks, nil
}

// downloadBackupRefToTemp fetches all encrypted chunks from S3, verifies every AEAD frame,
// per-chunk SHA-256, and full-file SHA-256 + byte length, and fsyncs the result in work/temporary/.
func (m *Manager) downloadBackupRefToTemp(ctx context.Context, ref model.SnapshotBackupRef) (string, error) {
	dek, chunks, err := m.prepareDownloadRef(ref)
	if err != nil {
		return "", err
	}
	tempKey, tempAbs, err := m.Storage.TemporaryPath()
	if err != nil {
		return "", fmt.Errorf("allocate temp restore file: %w", err)
	}
	out, err := os.OpenFile(tempAbs, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		_ = m.Storage.Remove(tempKey)
		return "", fmt.Errorf("create temp restore file: %w", err)
	}
	if err = m.streamChunksToFile(ctx, out, ref, dek, chunks); err != nil {
		closeFile(out)
		_ = m.Storage.Remove(tempKey)
		return "", err
	}
	if err = out.Close(); err != nil {
		_ = m.Storage.Remove(tempKey)
		return "", fmt.Errorf("close temp restore file: %w", err)
	}
	return tempKey, nil
}

func (m *Manager) streamChunksToFile(ctx context.Context, out *os.File, ref model.SnapshotBackupRef,
	dek []byte, chunks []model.BackupObjectChunk,
) error {
	wholeHash := sha256.New()
	var totalPlain int64
	for _, chunk := range chunks {
		m.updateTask(func(s *model.BackupTaskState) {
			s.CurrentChunk = chunk.ChunkIndex + 1
			s.TotalChunks = ref.ChunkCount
		})
		written, chunkErr := m.downloadOneChunk(ctx, out, wholeHash, dek, chunk)
		if chunkErr != nil {
			return chunkErr
		}
		totalPlain += written
		m.recordTaskProcessedBytes(written)
	}
	if totalPlain != ref.PlainSizeBytes {
		return fmt.Errorf("restored size %d != expected %d for %s: %w",
			totalPlain, ref.PlainSizeBytes, ref.StorageKey, ErrSnapshotCorrupt)
	}
	if ref.PlainSHA256 != "" && hex.EncodeToString(wholeHash.Sum(nil)) != ref.PlainSHA256 {
		return fmt.Errorf("restored sha256 mismatch for %s: %w", ref.StorageKey, ErrSnapshotCorrupt)
	}
	if err := out.Sync(); err != nil {
		return fmt.Errorf("sync temp restore file: %w", err)
	}
	return nil
}

func (m *Manager) downloadOneChunk(ctx context.Context, out io.Writer, wholeHash io.Writer,
	dek []byte, chunk model.BackupObjectChunk,
) (int64, error) {
	rc, _, err := m.Remote.GetObject(ctx, chunk.RemoteKey)
	if err != nil {
		return 0, fmt.Errorf("fetch chunk %s: %w", chunk.RemoteKey, err)
	}
	defer closeFile(rc)
	written, plainSHA, err := backupcrypto.DecryptChunk(io.MultiWriter(out, wholeHash),
		&ctxReader{ctx: ctx, r: rc}, dek, uint64(chunk.ChunkIndex))
	if err != nil {
		return 0, fmt.Errorf("decrypt chunk %s: %w", chunk.RemoteKey, err)
	}
	if written != chunk.PlainSizeBytes {
		return 0, fmt.Errorf("chunk %s plain size %d != %d: %w",
			chunk.RemoteKey, written, chunk.PlainSizeBytes, ErrSnapshotCorrupt)
	}
	if chunk.PlainSHA256 != "" && plainSHA != chunk.PlainSHA256 {
		return 0, fmt.Errorf("chunk %s plain sha256 mismatch: %w", chunk.RemoteKey, ErrSnapshotCorrupt)
	}
	return written, nil
}

func (m *Manager) recordTaskProcessedBytes(delta int64) {
	m.updateTask(func(s *model.BackupTaskState) {
		s.ProcessedBytes += delta
		if s.StartedAtMs != nil {
			elapsed := m.Now().UnixMilli() - *s.StartedAtMs
			if elapsed > 0 {
				s.BytesPerSecond = (s.ProcessedBytes * 1000) / elapsed
			}
		}
	})
}

func (m *Manager) snapshotRefToModel(ref model.SnapshotBackupRef,
) (model.BackupObject, []model.BackupObjectChunk, error) {
	wrapped, err := base64.StdEncoding.DecodeString(ref.WrappedDEK)
	if err != nil {
		return model.BackupObject{}, nil, fmt.Errorf("decode backup ref wrapped DEK: %w", err)
	}
	now := m.Now().UnixMilli()
	obj := model.BackupObject{
		StorageKey:       ref.StorageKey,
		SourceTable:      ref.SourceTable,
		OwnerID:          ref.OwnerID,
		DisplayName:      ref.DisplayName,
		PlainSizeBytes:   ref.PlainSizeBytes,
		PlainSHA256:      ref.PlainSHA256,
		ChunkSizeBytes:   ref.ChunkSizeBytes,
		ChunkCount:       ref.ChunkCount,
		UploadedChunks:   int64(len(ref.Chunks)),
		EncryptionScheme: ref.EncryptionScheme,
		KeyID:            ref.KeyID,
		WrappedDEK:       wrapped,
		RemotePrefix:     ref.RemotePrefix,
		Status:           model.BackupStatusSynced,
		SyncedAtMs:       &now,
		CreatedAtMs:      now,
		UpdatedAtMs:      now,
	}
	return obj, ref.Chunks, nil
}

func gameRecordTotalBytes(rec model.SnapshotGameRecord) int64 {
	var total int64
	for _, f := range rec.Files {
		total += f.SizeBytes
	}
	for _, m := range rec.Media {
		total += m.SizeBytes
	}
	for _, t := range rec.Translations {
		total += t.SizeBytes
	}
	return total
}

// openSnapshotReaderFromBody constructs a SnapshotReader after InspectSnapshotEnvelope has
// already consumed the 77-byte RTMSNP01 header from src.
func openSnapshotReaderFromBody(src io.Reader, keyID string, dek []byte) (*backupcrypto.SnapshotReader, error) {
	reader, err := backupcrypto.OpenSnapshotReaderAfterHeader(src, keyID, dek)
	if err != nil {
		return nil, fmt.Errorf("open snapshot body: %w", err)
	}
	return reader, nil
}
