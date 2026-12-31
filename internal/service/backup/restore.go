package backup

import (
	"context"
	"encoding/base64"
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
	cfg, remote := m.runtimeSnapshot()
	if !cfg.Enabled || remote == nil {
		return model.BackupRestorePreview{}, fmt.Errorf("preview S3 restore: %w", ErrBackupDisabled)
	}
	meta, err := m.resolveSnapshotMeta(ctx, snapshotID)
	if err != nil {
		return model.BackupRestorePreview{}, err
	}
	rc, _, err := remote.GetObject(ctx, meta.ObjectKey)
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

type previewBIOSInfo struct {
	id             string
	requirementKey string
	sizeBytes      int64
}

type previewGameInfo struct {
	id           string
	totalBytes   int64
	maxFileBytes int64
}

type previewCollector struct {
	dirIDs      []string
	tagIDs      []string
	biosIDs     []string
	biosReqKeys []string
	gameIDs     []string
	biosItems   []previewBIOSInfo
	gameItems   []previewGameInfo
}

func (m *Manager) inspectSnapshotStream(ctx context.Context, src io.Reader,
	source, snapshotID, uploadToken string,
) (model.BackupRestorePreview, error) {
	cfg, _ := m.runtimeSnapshot()
	// Check key match before full decrypt so mismatched keys still return structured feedback.
	headerKeyID, wrapped, err := backupcrypto.InspectSnapshotEnvelope(src)
	if err != nil {
		return model.BackupRestorePreview{}, fmt.Errorf("inspect snapshot envelope: %w", err)
	}
	if headerKeyID != cfg.KeyID {
		return model.BackupRestorePreview{
			Source:      source,
			SnapshotID:  snapshotID,
			UploadToken: uploadToken,
			KeyID:       headerKeyID,
			KeyMatches:  false,
		}, nil
	}
	dek, err := backupcrypto.UnwrapDEK(cfg.MasterKey, wrapped)
	if err != nil {
		return model.BackupRestorePreview{}, fmt.Errorf("unwrap snapshot DEK: %w", err)
	}
	reader, err := openSnapshotReaderFromBody(src, headerKeyID, dek)
	if err != nil {
		return model.BackupRestorePreview{}, err
	}
	defer closeFile(reader)

	var col previewCollector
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
		if err = col.collect(kind, raw); err != nil {
			return model.BackupRestorePreview{}, err
		}
	}
	existing, err := m.Repository.SnapshotExistingAssetSets(ctx,
		col.dirIDs, col.tagIDs, col.biosIDs, col.biosReqKeys, col.gameIDs)
	if err != nil {
		return model.BackupRestorePreview{}, fmt.Errorf("check existing snapshot records: %w", err)
	}
	freeBytes, err := m.Storage.FreeBytes()
	if err != nil {
		return model.BackupRestorePreview{}, fmt.Errorf("check local free bytes: %w", err)
	}
	exBIOS, exGames, required := computeRemainingSpace(col, existing)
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
		ExistingDirectories: existing.Directories,
		ExistingTags:        existing.Tags,
		ExistingBIOS:        exBIOS,
		ExistingGames:       exGames,
		RequiredBytes:       required,
		AvailableBytes:      freeBytes,
		SufficientDiskSpace: freeBytes >= required,
	}, nil
}

func (c *previewCollector) collect(kind string, raw []byte) error {
	switch kind {
	case "directory":
		var rec model.SnapshotDirectoryRecord
		if err := json.Unmarshal(raw, &rec); err != nil {
			return fmt.Errorf("decode preview directory: %w", err)
		}
		c.dirIDs = append(c.dirIDs, rec.Directory.ID)
	case "tag":
		var rec model.SnapshotTagRecord
		if err := json.Unmarshal(raw, &rec); err != nil {
			return fmt.Errorf("decode preview tag: %w", err)
		}
		c.tagIDs = append(c.tagIDs, rec.Tag.ID)
	case "bios":
		var rec model.SnapshotBIOSRecord
		if err := json.Unmarshal(raw, &rec); err != nil {
			return fmt.Errorf("decode preview bios: %w", err)
		}
		c.biosIDs = append(c.biosIDs, rec.BIOS.ID)
		c.biosReqKeys = append(c.biosReqKeys, rec.BIOS.RequirementKey)
		c.biosItems = append(c.biosItems, previewBIOSInfo{
			id: rec.BIOS.ID, requirementKey: rec.BIOS.RequirementKey, sizeBytes: rec.BIOS.SizeBytes,
		})
	case "game":
		var rec model.SnapshotGameRecord
		if err := json.Unmarshal(raw, &rec); err != nil {
			return fmt.Errorf("decode preview game: %w", err)
		}
		c.gameIDs = append(c.gameIDs, rec.Game.ID)
		var maxFile int64
		for _, f := range rec.Files {
			maxFile = max(maxFile, f.SizeBytes)
		}
		for _, med := range rec.Media {
			maxFile = max(maxFile, med.SizeBytes)
		}
		for _, tr := range rec.Translations {
			maxFile = max(maxFile, tr.SizeBytes)
		}
		c.gameItems = append(c.gameItems, previewGameInfo{
			id: rec.Game.ID, totalBytes: gameRecordTotalBytes(rec), maxFileBytes: maxFile,
		})
	}
	return nil
}

func computeRemainingSpace(col previewCollector, existing persistence.SnapshotExistingAssets,
) (int64, int64, int64) {
	var exBIOS, exGames, remainingBytes, maxRemainingFile int64
	for _, b := range col.biosItems {
		_, byID := existing.BIOSIDs[b.id]
		_, byKey := existing.BIOSReqKeys[b.requirementKey]
		if byID || byKey {
			exBIOS++
			continue
		}
		remainingBytes += b.sizeBytes
		maxRemainingFile = max(maxRemainingFile, b.sizeBytes)
	}
	for _, g := range col.gameItems {
		if _, exists := existing.GameIDs[g.id]; exists {
			exGames++
			continue
		}
		remainingBytes += g.totalBytes
		maxRemainingFile = max(maxRemainingFile, g.maxFileBytes)
	}
	if remainingBytes == 0 {
		return exBIOS, exGames, 0
	}
	return exBIOS, exGames, remainingBytes + maxRemainingFile + restoreFreeSpaceBufferBytes
}

// StartRestore launches an asynchronous, restart-resumable restore job from an S3 snapshot or uploadToken.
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
	runCtx, cancel := m.detachedTaskContext(ctx)
	jobID, snapKey, err := m.acquireAndStartRestore(ctx, adminUserID, snapshotID, uploadToken,
		skipMissingAttachments, cancel)
	if err != nil {
		cancel()
		return err
	}
	m.backgroundWg.Add(1)
	go func() {
		defer m.backgroundWg.Done()
		defer cancel()
		execErr := m.executeRestoreFromPersistedFile(runCtx, jobID, adminUserID, snapKey, skipMissingAttachments)
		m.finishTask(runCtx, execErr)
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
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	jobID, snapKey, err := m.acquireAndStartRestore(ctx, adminUserID, snapshotID, "",
		skipMissingAttachments, cancel)
	if err != nil {
		return model.BackupTaskState{}, err
	}
	execErr := m.executeRestoreFromPersistedFile(runCtx, jobID, adminUserID, snapKey, skipMissingAttachments)
	m.finishTask(runCtx, execErr)
	m.mu.Lock()
	state := cloneTaskState(m.task)
	m.mu.Unlock()
	return state, execErr
}

func (m *Manager) acquireAndStartRestore(ctx context.Context, adminUserID, snapshotID, uploadToken string,
	skipMissingAttachments bool, cancel context.CancelFunc,
) (string, string, error) {
	if !m.beginExclusiveOp(backupOpRestore) {
		return "", "", fmt.Errorf("start restore task: %w", ErrBackupBusy)
	}
	handedOff := false
	defer func() {
		if !handedOff {
			m.endExclusiveOp(backupOpRestore)
		}
	}()
	if !m.Enabled() {
		return "", "", fmt.Errorf("start restore: %w", ErrBackupDisabled)
	}
	jobID := uuid.NewString()
	source, snapKey, err := m.preparePersistedSnapshotForJob(ctx, jobID, snapshotID, uploadToken)
	if err != nil {
		return "", "", err
	}
	rec := model.BackupTaskRecord{
		JobID:                  jobID,
		Source:                 source,
		SnapshotID:             snapshotID,
		SnapshotFileKey:        snapKey,
		AdminUserID:            adminUserID,
		SkipMissingAttachments: skipMissingAttachments,
		State:                  model.BackupTaskState{Kind: model.BackupTaskKindRestore},
	}
	if err = m.beginTaskWithRecord(ctx, rec, cancel); err != nil {
		_ = m.Storage.RemoveBackupRestoreDir(jobID)
		return "", "", err
	}
	handedOff = true
	return jobID, snapKey, nil
}

func (m *Manager) preparePersistedSnapshotForJob(ctx context.Context, jobID, snapshotID, uploadToken string,
) (string, string, error) {
	if uploadToken != "" {
		m.mu.Lock()
		entry, ok := m.uploadedPreviews[uploadToken]
		if ok {
			delete(m.uploadedPreviews, uploadToken)
		}
		m.mu.Unlock()
		if !ok {
			return "", "", model.ErrNotFound
		}
		snapKey, _, err := m.Storage.PromoteTemporaryToBackupRestore(entry.tempKey, jobID, "snapshot.retrom-snap")
		if err != nil {
			_ = m.Storage.Remove(entry.tempKey)
			return "", "", fmt.Errorf("persist uploaded snapshot: %w", err)
		}
		return "upload", snapKey, nil
	}
	snapKey, err := m.downloadS3SnapshotToJobDir(ctx, jobID, snapshotID)
	if err != nil {
		return "", "", err
	}
	return "s3", snapKey, nil
}

func (m *Manager) downloadS3SnapshotToJobDir(ctx context.Context, jobID, snapshotID string) (string, error) {
	_, remote := m.runtimeSnapshot()
	if remote == nil {
		return "", fmt.Errorf("download snapshot: %w", ErrBackupDisabled)
	}
	meta, err := m.resolveSnapshotMeta(ctx, snapshotID)
	if err != nil {
		return "", err
	}
	tempKey, tempAbs, err := m.Storage.TemporaryPath()
	if err != nil {
		return "", fmt.Errorf("allocate snapshot download path: %w", err)
	}
	rc, _, err := remote.GetObject(ctx, meta.ObjectKey)
	if err != nil {
		_ = m.Storage.Remove(tempKey)
		return "", fmt.Errorf("download snapshot %s: %w", meta.ObjectKey, err)
	}
	defer closeFile(rc)
	if err = copyToNewFile(ctx, tempAbs, rc); err != nil {
		_ = m.Storage.Remove(tempKey)
		return "", err
	}
	snapKey, _, err := m.Storage.PromoteTemporaryToBackupRestore(tempKey, jobID, "snapshot.retrom-snap")
	if err != nil {
		_ = m.Storage.Remove(tempKey)
		return "", fmt.Errorf("persist S3 snapshot copy: %w", err)
	}
	return snapKey, nil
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

func (m *Manager) executeRestoreFromPersistedFile(ctx context.Context, jobID, adminUserID, snapKey string,
	skipMissingAttachments bool,
) error {
	absPath, err := m.Storage.BackupRestoreAbsolutePath(snapKey)
	if err != nil {
		return fmt.Errorf("resolve persisted snapshot path: %w", err)
	}
	file, err := os.Open(absPath)
	if err != nil {
		return fmt.Errorf("open persisted snapshot file: %w", err)
	}
	defer closeFile(file)

	cfg, _ := m.runtimeSnapshot()
	reader, err := backupcrypto.OpenSnapshotReader(file, cfg.MasterKey)
	if err != nil {
		return fmt.Errorf("open snapshot for restore: %w", err)
	}
	defer closeFile(reader)

	counts := reader.Header.Counts
	m.updateTaskAndPersist(ctx, func(s *model.BackupTaskState) {
		s.TotalItems = counts.Directories + counts.Tags + counts.BIOS + counts.Games
		s.TotalBytes = counts.TotalBytes
		s.CompletedItems = 0
		s.SkippedItems = 0
		s.ProcessedBytes = 0
	}, true)

	tagMap := make(map[string]string)
	for {
		if err = ctx.Err(); err != nil {
			return fmt.Errorf("restore cancelled: %w", err)
		}
		kind, raw, nextErr := reader.Next()
		if errors.Is(nextErr, io.EOF) {
			break
		}
		if nextErr != nil {
			return fmt.Errorf("read snapshot stream during restore: %w", nextErr)
		}
		if err = m.dispatchRestoreRecord(ctx, jobID, adminUserID, kind, raw, tagMap, skipMissingAttachments); err != nil {
			return err
		}
	}
	if _, err = m.Repository.RefreshTitleOrder(ctx); err != nil {
		slog.Warn("refresh title order after restore", "error", err)
	}
	return nil
}

func (m *Manager) dispatchRestoreRecord(ctx context.Context, jobID, adminUserID, kind string,
	raw []byte, tagMap map[string]string, skipMissingAttachments bool,
) error {
	switch kind {
	case "directory":
		return m.restoreDirectoryRecord(ctx, raw)
	case "tag":
		return m.restoreTagRecord(ctx, adminUserID, raw, tagMap)
	case "bios":
		return m.restoreBIOSRecord(ctx, jobID, raw)
	case "game":
		var rec model.SnapshotGameRecord
		if err := json.Unmarshal(raw, &rec); err != nil {
			return fmt.Errorf("decode game record: %w", err)
		}
		return m.restoreOneGame(ctx, jobID, adminUserID, rec, tagMap, skipMissingAttachments)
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
		m.appendTaskFailure(ctx, model.BackupTaskIssue{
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
		m.appendTaskFailure(ctx, model.BackupTaskIssue{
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

func (m *Manager) restoreBIOSRecord(ctx context.Context, jobID string, raw []byte) error {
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
		m.updateTask(func(s *model.BackupTaskState) { s.SkippedItems++ })
		m.recordTaskSkippedBytes(ctx, rec.BIOS.SizeBytes)
		return nil
	}
	staged, dlErr := m.downloadBackupRefToStage(ctx, jobID, rec.Backup)
	if dlErr != nil {
		if m.isCancelled(ctx, dlErr) {
			return dlErr
		}
		m.appendTaskFailure(ctx, model.BackupTaskIssue{
			Category: "bios", ItemID: rec.BIOS.ID, DisplayName: label,
			StorageKey: rec.BIOS.StorageKey, SourceTable: "bios_file_tab", RowID: rec.BIOS.ID,
			Reason: "download_failed", Detail: dlErr.Error(),
		})
		return nil
	}
	backupObj, chunks, convErr := m.snapshotRefToModel(rec.Backup)
	if convErr != nil {
		_ = os.RemoveAll(staged.stageDir)
		return convErr
	}
	m.publishAndCommitBIOS(ctx, rec.BIOS, label, staged, backupObj, chunks)
	return nil
}

func (m *Manager) publishAndCommitBIOS(ctx context.Context, bios model.SnapshotBIOS, label string,
	staged stagedDownload, backupObj model.BackupObject, chunks []model.BackupObjectChunk,
) {
	if pubErr := m.Storage.PublishAtKey(staged.stageKey, bios.StorageKey); pubErr != nil {
		_ = os.RemoveAll(staged.stageDir)
		m.appendTaskFailure(ctx, model.BackupTaskIssue{
			Category: "bios", ItemID: bios.ID, DisplayName: label,
			StorageKey: bios.StorageKey, SourceTable: "bios_file_tab", RowID: bios.ID,
			Reason: "publish_failed", Detail: pubErr.Error(),
		})
		return
	}
	_ = os.RemoveAll(staged.stageDir)
	if dbErr := m.Repository.RestoreBIOS(ctx, bios, backupObj, chunks); dbErr != nil {
		_ = m.Storage.Remove(bios.StorageKey)
		m.appendTaskFailure(ctx, model.BackupTaskIssue{
			Category: "bios", ItemID: bios.ID, DisplayName: label,
			StorageKey: bios.StorageKey, SourceTable: "bios_file_tab", RowID: bios.ID,
			Reason: "db_write_failed", Detail: dbErr.Error(),
		})
		return
	}
	m.updateTaskAndPersist(ctx, func(s *model.BackupTaskState) { s.CompletedItems++ }, true)
}

type stagedFile struct {
	stageKey   string
	stageDir   string
	storageKey string
	ref        model.SnapshotBackupRef
}

func (m *Manager) restoreOneGame(ctx context.Context, jobID, adminUserID string, rec model.SnapshotGameRecord,
	tagMap map[string]string, skipMissingAttachments bool,
) error {
	g := rec.Game
	m.updateTask(func(s *model.BackupTaskState) { s.CurrentItem = "游戏: " + g.Title; s.CurrentFile = "" })
	exists, err := m.Repository.GameExistsActive(ctx, g.ID)
	if err != nil {
		return fmt.Errorf("check game existence %s: %w", g.ID, err)
	}
	if exists {
		m.updateTask(func(s *model.BackupTaskState) { s.SkippedItems++ })
		m.recordTaskSkippedBytes(ctx, gameRecordTotalBytes(rec))
		return nil
	}
	backupByKey := make(map[string]model.SnapshotBackupRef, len(rec.Backups))
	for _, b := range rec.Backups {
		backupByKey[b.StorageKey] = b
	}

	// 1. Download all primary game files (required) and derive project_package member indexes from disk.
	staged, membersByFile, okFiles, err := m.stageRequiredGameFiles(ctx, jobID, rec, backupByKey)
	if err != nil || !okFiles {
		return err
	}
	cleanupStaged := func() {
		for _, sf := range staged {
			_ = os.RemoveAll(sf.stageDir)
		}
	}

	// 2. Download media & translations (optionally skippable).
	keptMedia, okMedia, err := stageOptionalAssets(ctx, m, jobID, rec.Media,
		backupByKey, skipMissingAttachments, &staged,
		func(item model.SnapshotGameMedia) (string, model.BackupTaskIssue) {
			return item.StorageKey, model.BackupTaskIssue{
				Category: "media", ItemID: g.ID, DisplayName: g.Title + " / " + item.Kind,
				StorageKey: item.StorageKey, SourceTable: "game_media_tab", RowID: item.ID,
				Reason: "attachment_missing",
			}
		})
	if err != nil {
		if !m.isCancelled(ctx, err) {
			cleanupStaged()
		}
		return err
	}
	if !okMedia {
		cleanupStaged()
		return nil
	}
	keptTrans, okTrans, err := stageOptionalAssets(ctx, m, jobID, rec.Translations,
		backupByKey, skipMissingAttachments, &staged,
		func(item model.SnapshotGameTranslation) (string, model.BackupTaskIssue) {
			return item.StorageKey, model.BackupTaskIssue{
				Category: "translation", ItemID: g.ID, DisplayName: g.Title + " / " + item.Name,
				StorageKey: item.StorageKey, SourceTable: "game_translation_tab", RowID: item.ID,
				Reason: "attachment_missing",
			}
		})
	if err != nil {
		if !m.isCancelled(ctx, err) {
			cleanupStaged()
		}
		return err
	}
	if !okTrans {
		cleanupStaged()
		return nil
	}

	return m.publishAndCommitRestoredGame(ctx, adminUserID, rec, membersByFile, tagMap, staged, keptMedia, keptTrans)
}

func (m *Manager) stageRequiredGameFiles(ctx context.Context, jobID string, rec model.SnapshotGameRecord,
	backupByKey map[string]model.SnapshotBackupRef,
) ([]stagedFile, map[string][]model.GameFileMember, bool, error) {
	g := rec.Game
	staged := make([]stagedFile, 0, len(rec.Files))
	membersByFile := make(map[string][]model.GameFileMember)
	cleanupStaged := func() {
		for _, sf := range staged {
			_ = os.RemoveAll(sf.stageDir)
		}
	}
	for _, f := range rec.Files {
		sf, dlErr := m.stageGameAsset(ctx, jobID, backupByKey, f.StorageKey)
		if dlErr != nil {
			if m.isCancelled(ctx, dlErr) {
				return nil, nil, false, dlErr
			}
			cleanupStaged()
			m.appendTaskFailure(ctx, model.BackupTaskIssue{
				Category: "game", ItemID: g.ID, DisplayName: g.Title + " / " + f.LogicalKey,
				StorageKey: f.StorageKey, SourceTable: "game_file_tab", RowID: f.ID,
				Reason: "download_failed", Detail: dlErr.Error(),
			})
			return nil, nil, false, nil
		}
		staged = append(staged, sf)
		if f.Role == "project_package" {
			m.updateTask(func(s *model.BackupTaskState) { s.CurrentFile = f.StorageKey + " (重建包内索引)" })
			members, idxErr := m.Storage.IndexPackage(ctx, sf.stageKey, f.SizeBytes)
			if idxErr != nil {
				if m.isCancelled(ctx, idxErr) {
					return nil, nil, false, fmt.Errorf("index restored package %s: %w", f.StorageKey, idxErr)
				}
				cleanupStaged()
				m.appendTaskFailure(ctx, model.BackupTaskIssue{
					Category: "game", ItemID: g.ID, DisplayName: g.Title + " / " + f.LogicalKey,
					StorageKey: f.StorageKey, SourceTable: "game_file_tab", RowID: f.ID,
					Reason: "package_index_failed", Detail: idxErr.Error(),
				})
				return nil, nil, false, nil
			}
			membersByFile[f.ID] = members
		}
	}
	return staged, membersByFile, true, nil
}

func (m *Manager) stageGameAsset(ctx context.Context, jobID string,
	backupByKey map[string]model.SnapshotBackupRef, storageKey string,
) (stagedFile, error) {
	ref, ok := backupByKey[storageKey]
	if !ok {
		return stagedFile{}, fmt.Errorf("missing backup metadata for %s: %w", storageKey, ErrSnapshotCorrupt)
	}
	m.updateTask(func(s *model.BackupTaskState) { s.CurrentFile = storageKey })
	staged, err := m.downloadBackupRefToStage(ctx, jobID, ref)
	if err != nil {
		return stagedFile{}, err
	}
	return stagedFile{stageKey: staged.stageKey, stageDir: staged.stageDir, storageKey: storageKey, ref: ref}, nil
}

func stageOptionalAssets[T any](ctx context.Context, m *Manager, jobID string, items []T,
	backupByKey map[string]model.SnapshotBackupRef, skipMissing bool, staged *[]stagedFile,
	describe func(T) (string, model.BackupTaskIssue),
) ([]T, bool, error) {
	kept := make([]T, 0, len(items))
	for _, item := range items {
		storageKey, issue := describe(item)
		sf, err := m.stageGameAsset(ctx, jobID, backupByKey, storageKey)
		if err != nil {
			if m.isCancelled(ctx, err) {
				return nil, false, err
			}
			issue.Detail = err.Error()
			if skipMissing {
				m.appendTaskWarning(ctx, issue)
				continue
			}
			m.appendTaskFailure(ctx, issue)
			return nil, false, nil
		}
		*staged = append(*staged, sf)
		kept = append(kept, item)
	}
	return kept, true, nil
}

func (m *Manager) publishAndCommitRestoredGame(ctx context.Context, adminUserID string,
	rec model.SnapshotGameRecord, membersByFile map[string][]model.GameFileMember,
	tagMap map[string]string, staged []stagedFile,
	keptMedia []model.SnapshotGameMedia, keptTrans []model.SnapshotGameTranslation,
) error {
	backups := make([]model.BackupObject, 0, len(staged))
	chunksByKey := make(map[string][]model.BackupObjectChunk, len(staged))
	for _, sf := range staged {
		obj, chunks, err := m.snapshotRefToModel(sf.ref)
		if err != nil {
			for _, s := range staged {
				_ = os.RemoveAll(s.stageDir)
			}
			return err
		}
		backups = append(backups, obj)
		chunksByKey[obj.StorageKey] = chunks
	}
	m.applyPublishAndCommitGame(ctx, adminUserID, rec, membersByFile, tagMap, staged, keptMedia, keptTrans,
		backups, chunksByKey)
	return nil
}

func (m *Manager) applyPublishAndCommitGame(ctx context.Context, adminUserID string,
	rec model.SnapshotGameRecord, membersByFile map[string][]model.GameFileMember,
	tagMap map[string]string, staged []stagedFile,
	keptMedia []model.SnapshotGameMedia, keptTrans []model.SnapshotGameTranslation,
	backups []model.BackupObject, chunksByKey map[string][]model.BackupObjectChunk,
) {
	g := rec.Game
	published := make([]string, 0, len(staged))
	cleanupStages := func() {
		for _, sf := range staged {
			_ = os.RemoveAll(sf.stageDir)
		}
	}
	rollbackFiles := func() {
		cleanupStages()
		for _, key := range published {
			_ = m.Storage.Remove(key)
		}
	}
	for _, sf := range staged {
		if pubErr := m.Storage.PublishAtKey(sf.stageKey, sf.storageKey); pubErr != nil {
			rollbackFiles()
			m.appendTaskFailure(ctx, model.BackupTaskIssue{
				Category: "game", ItemID: g.ID, DisplayName: g.Title,
				StorageKey: sf.storageKey, Reason: "publish_failed", Detail: pubErr.Error(),
			})
			return
		}
		published = append(published, sf.storageKey)
	}
	cleanupStages()
	mappedTags := make([]string, 0, len(rec.TagIDs))
	for _, tid := range rec.TagIDs {
		if mapped, ok := tagMap[tid]; ok {
			mappedTags = append(mappedTags, mapped)
		} else {
			mappedTags = append(mappedTags, tid)
		}
	}
	dbErr := m.Repository.RestoreGameBundle(ctx, persistence.RestoreGameBundleInput{
		Game:          g,
		TagIDs:        mappedTags,
		Files:         rec.Files,
		MembersByFile: membersByFile,
		Media:         keptMedia,
		Translations:  keptTrans,
		Backups:       backups,
		ChunksByKey:   chunksByKey,
		AdminUserID:   adminUserID,
		NowMs:         m.Now().UnixMilli(),
	})
	if dbErr != nil {
		rollbackFiles()
		m.appendTaskFailure(ctx, model.BackupTaskIssue{
			Category: "game", ItemID: g.ID, DisplayName: g.Title,
			Reason: "db_write_failed", Detail: dbErr.Error(),
		})
		return
	}
	m.updateTaskAndPersist(ctx, func(s *model.BackupTaskState) { s.CompletedItems++ }, true)
}

func (m *Manager) prepareDownloadRef(ref model.SnapshotBackupRef) ([]byte, []model.BackupObjectChunk, error) {
	cfg, _ := m.runtimeSnapshot()
	if ref.KeyID != cfg.KeyID {
		return nil, nil, fmt.Errorf("backup key %s != configured %s: %w",
			ref.KeyID, cfg.KeyID, backupcrypto.ErrKeyMismatch)
	}
	wrapped, err := base64.StdEncoding.DecodeString(ref.WrappedDEK)
	if err != nil {
		return nil, nil, fmt.Errorf("decode wrapped DEK: %w", err)
	}
	dek, err := backupcrypto.UnwrapDEK(cfg.MasterKey, wrapped)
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
