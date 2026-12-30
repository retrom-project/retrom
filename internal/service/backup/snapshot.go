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
	"time"

	"github.com/google/uuid"

	"retrom/internal/format/backupcrypto"
	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/remotestore"
)

const (
	snapshotExportPageSize = 200
	msPerDay               = int64(24 * 60 * 60 * 1000)
	s3ListTimeout          = 20 * time.Second
)

// ListSnapshots lists all independent full snapshots stored under <prefix>/snapshots/ newest first.
// Listing only requires S3 storage to be configured (does not require master encryption key).
func (m *Manager) ListSnapshots(ctx context.Context, forceRefresh bool) ([]model.BackupSnapshotMeta, error) {
	snaps, err := m.listSnapshots(ctx, forceRefresh)
	if err != nil && shouldLogBackupOpError(ctx, err) {
		m.recordBackupErrorLog(ctx, model.AppLogLevelError, "snapshot_list_failed",
			"读取远端 S3 快照列表失败", "", err)
	}
	return snaps, err
}

func (m *Manager) listSnapshots(ctx context.Context, forceRefresh bool) ([]model.BackupSnapshotMeta, error) {
	cfg, remote := m.runtimeSnapshot()
	if !cfg.S3Configured || remote == nil {
		return []model.BackupSnapshotMeta{}, nil
	}
	if !forceRefresh {
		m.mu.Lock()
		if !m.snapshotCacheAt.IsZero() && m.Now().Sub(m.snapshotCacheAt) < snapshotListCacheTTL {
			copied := append([]model.BackupSnapshotMeta{}, m.cachedSnapshots...)
			m.mu.Unlock()
			return copied, nil
		}
		m.mu.Unlock()
	}
	prefix := backupcrypto.SnapshotsPrefix(cfg.Prefix)
	listCtx, cancel := context.WithTimeout(ctx, s3ListTimeout)
	defer cancel()
	objects, err := remote.ListObjects(listCtx, prefix)
	if err != nil {
		return nil, fmt.Errorf("list S3 snapshots: %w", err)
	}
	snaps := make([]model.BackupSnapshotMeta, 0, len(objects))
	for _, obj := range objects {
		createdAtMs, snapID, ok := backupcrypto.ParseSnapshotObjectKey(obj.Key)
		if !ok {
			continue
		}
		snaps = append(snaps, model.BackupSnapshotMeta{
			SnapshotID:  snapID,
			ObjectKey:   obj.Key,
			CreatedAtMs: createdAtMs,
			SizeBytes:   obj.Size,
		})
	}
	slices.SortFunc(snaps, func(a, b model.BackupSnapshotMeta) int {
		if a.CreatedAtMs != b.CreatedAtMs {
			if a.CreatedAtMs > b.CreatedAtMs {
				return -1
			}
			return 1
		}
		if a.SnapshotID > b.SnapshotID {
			return -1
		}
		if a.SnapshotID < b.SnapshotID {
			return 1
		}
		return 0
	})
	m.mu.Lock()
	m.cachedSnapshots = append([]model.BackupSnapshotMeta{}, snaps...)
	m.snapshotCacheAt = m.Now()
	if len(snaps) > 0 {
		latest := snaps[0]
		m.latestSnapshot = &latest
	} else {
		m.latestSnapshot = nil
		m.latestSnapshotFP = ""
	}
	m.mu.Unlock()
	return snaps, nil
}

// CreateSnapshot exports one consistent REPEATABLE READ full library snapshot, encrypts it,
// uploads it to S3, and prunes snapshots beyond configured SnapshotKeep.
func (m *Manager) CreateSnapshot(ctx context.Context) (model.BackupSnapshotMeta, error) {
	meta, err := m.createSnapshot(ctx)
	if err != nil && shouldLogBackupOpError(ctx, err) {
		m.recordBackupErrorLog(ctx, model.AppLogLevelError, "snapshot_failed", "生成全量快照失败", "", err)
	}
	return meta, err
}

func shouldLogBackupOpError(ctx context.Context, err error) bool {
	if err == nil || ctx.Err() != nil || errors.Is(err, context.Canceled) {
		return false
	}
	return !errors.Is(err, ErrBackupDisabled) &&
		!errors.Is(err, ErrBackupS3NotConfigured) &&
		!errors.Is(err, ErrBackupBusy) &&
		!errors.Is(err, ErrSnapshotNotReady)
}

func (m *Manager) createSnapshot(ctx context.Context) (model.BackupSnapshotMeta, error) {
	if !m.Enabled() {
		return model.BackupSnapshotMeta{}, fmt.Errorf("create snapshot: %w", ErrBackupDisabled)
	}
	if !m.beginExclusiveOp(backupOpSnapshot) {
		return model.BackupSnapshotMeta{}, fmt.Errorf("create snapshot: %w", ErrBackupBusy)
	}
	defer m.endExclusiveOp(backupOpSnapshot)
	return m.createSnapshotHoldingOp(ctx)
}

func (m *Manager) createSnapshotHoldingOp(ctx context.Context) (model.BackupSnapshotMeta, error) {
	cfg, remote := m.runtimeSnapshot()
	if !cfg.Enabled || remote == nil {
		return model.BackupSnapshotMeta{}, fmt.Errorf("create snapshot: %w", ErrBackupDisabled)
	}
	tempKey, tempAbs, err := m.Storage.TemporaryPath()
	if err != nil {
		return model.BackupSnapshotMeta{}, fmt.Errorf("allocate snapshot temp path: %w", err)
	}
	defer func() {
		if rmErr := m.Storage.Remove(tempKey); rmErr != nil {
			slog.Warn("remove temporary snapshot file", "key", tempKey, "error", rmErr)
		}
	}()

	snapshotID := uuid.NewString()
	createdAtMs := m.Now().UnixMilli()
	fingerprint, cipherBytes, err := m.writeEncryptedSnapshotFile(ctx, cfg, tempAbs, snapshotID, createdAtMs)
	if err != nil {
		return model.BackupSnapshotMeta{}, err
	}
	objectKey := backupcrypto.FormatSnapshotObjectKey(cfg.Prefix, createdAtMs, snapshotID)
	file, err := os.Open(tempAbs)
	if err != nil {
		return model.BackupSnapshotMeta{}, fmt.Errorf("reopen snapshot file: %w", err)
	}
	defer closeFile(file)

	if _, err = remote.PutObject(ctx, objectKey, m.wrapUploadReader(ctx, file), cipherBytes); err != nil {
		return model.BackupSnapshotMeta{}, fmt.Errorf("upload snapshot %s: %w", objectKey, err)
	}
	meta := model.BackupSnapshotMeta{
		SnapshotID:  snapshotID,
		ObjectKey:   objectKey,
		CreatedAtMs: createdAtMs,
		SizeBytes:   cipherBytes,
	}
	m.invalidateSnapshotCache()
	m.mu.Lock()
	m.latestSnapshot = &meta
	m.latestSnapshotFP = fingerprint
	m.mu.Unlock()
	if pruneErr := m.pruneOldSnapshots(ctx, cfg, remote); pruneErr != nil {
		slog.Warn("prune old snapshots", "error", pruneErr)
	}
	return meta, nil
}

func (m *Manager) writeEncryptedSnapshotFile(ctx context.Context, cfg model.BackupConfig,
	targetAbs, snapshotID string, createdAtMs int64,
) (string, int64, error) {
	out, err := os.OpenFile(targetAbs, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return "", 0, fmt.Errorf("create snapshot temp file: %w", err)
	}
	defer closeFile(out)

	writer, err := backupcrypto.NewSnapshotWriter(out, cfg.MasterKey)
	if err != nil {
		return "", 0, fmt.Errorf("init snapshot writer: %w", err)
	}
	var fingerprint string
	exportErr := m.Repository.ReadOnlyTransaction(ctx, func(tx *persistence.Repository) error {
		var fpErr error
		fingerprint, fpErr = m.streamSnapshotRecords(ctx, cfg, tx, writer, snapshotID, createdAtMs)
		return fpErr
	})
	if exportErr != nil {
		writer.Abort(exportErr)
		return "", 0, fmt.Errorf("export snapshot data: %w", exportErr)
	}
	cipherBytes, _, closeErr := writer.Close()
	if closeErr != nil {
		return "", 0, fmt.Errorf("finish snapshot archive: %w", closeErr)
	}
	if err = out.Sync(); err != nil {
		return "", 0, fmt.Errorf("sync snapshot file: %w", err)
	}
	return fingerprint, cipherBytes, nil
}

func (m *Manager) streamSnapshotRecords(ctx context.Context, cfg model.BackupConfig, tx *persistence.Repository,
	writer *backupcrypto.SnapshotWriter, snapshotID string, createdAtMs int64,
) (string, error) {
	fingerprint, counts, err := tx.LibraryStateFingerprint(ctx)
	if err != nil {
		return "", fmt.Errorf("snapshot library fingerprint: %w", err)
	}
	header := model.SnapshotHeader{
		Type:               "header",
		FormatVersion:      model.BackupSnapshotFormatV1,
		SnapshotID:         snapshotID,
		CreatedAtMs:        createdAtMs,
		KeyID:              cfg.KeyID,
		LibraryFingerprint: fingerprint,
		Counts:             counts,
	}
	if err = writer.WriteRecord(header, false); err != nil {
		return "", fmt.Errorf("write snapshot header: %w", err)
	}
	if err = exportDirectoriesAndTags(ctx, tx, writer); err != nil {
		return "", err
	}
	if err = m.exportBIOSRecords(ctx, tx, writer); err != nil {
		return "", err
	}
	if err = m.exportGameRecords(ctx, tx, writer); err != nil {
		return "", err
	}
	return fingerprint, nil
}

func exportDirectoriesAndTags(ctx context.Context, tx *persistence.Repository,
	writer *backupcrypto.SnapshotWriter,
) error {
	dirs, err := tx.SnapshotDirectories(ctx)
	if err != nil {
		return fmt.Errorf("export directories: %w", err)
	}
	for _, dir := range dirs {
		if err = writer.WriteRecord(model.SnapshotDirectoryRecord{Type: "directory", Directory: dir}, true); err != nil {
			return fmt.Errorf("write directory record: %w", err)
		}
	}
	tags, err := tx.SnapshotTags(ctx)
	if err != nil {
		return fmt.Errorf("export tags: %w", err)
	}
	for _, tag := range tags {
		if err = writer.WriteRecord(model.SnapshotTagRecord{Type: "tag", Tag: tag}, true); err != nil {
			return fmt.Errorf("write tag record: %w", err)
		}
	}
	return nil
}

func (m *Manager) exportBIOSRecords(ctx context.Context, tx *persistence.Repository,
	writer *backupcrypto.SnapshotWriter,
) error {
	after := ""
	for {
		items, next, err := tx.SnapshotBIOSPage(ctx, after, snapshotExportPageSize)
		if err != nil {
			return fmt.Errorf("export bios page: %w", err)
		}
		if len(items) > 0 {
			keys := make([]string, len(items))
			for i, b := range items {
				keys[i] = b.StorageKey
			}
			refs, refErr := m.loadSyncedSnapshotRefs(ctx, tx, keys)
			if refErr != nil {
				return refErr
			}
			for _, b := range items {
				ref, ok := refs[b.StorageKey]
				if !ok || ref.PlainSHA256 != b.SHA256 || ref.PlainSizeBytes != b.SizeBytes {
					return fmt.Errorf("bios %s not synced: %w", b.StorageKey, ErrSnapshotNotReady)
				}
				if err = writer.WriteRecord(model.SnapshotBIOSRecord{Type: "bios", BIOS: b, Backup: ref}, true); err != nil {
					return fmt.Errorf("write bios record: %w", err)
				}
			}
		}
		if next == "" {
			return nil
		}
		after = next
	}
}

func (m *Manager) exportGameRecords(ctx context.Context, tx *persistence.Repository,
	writer *backupcrypto.SnapshotWriter,
) error {
	after := ""
	for {
		games, next, err := tx.SnapshotGamesPage(ctx, after, snapshotExportPageSize)
		if err != nil {
			return fmt.Errorf("export games page: %w", err)
		}
		for _, g := range games {
			if err = m.exportOneGameRecord(ctx, tx, writer, g); err != nil {
				return err
			}
		}
		if next == "" {
			return nil
		}
		after = next
	}
}

func (m *Manager) exportOneGameRecord(ctx context.Context, tx *persistence.Repository,
	writer *backupcrypto.SnapshotWriter, g model.SnapshotGame,
) error {
	tagIDs, files, media, translations, err := tx.SnapshotGameAssets(ctx, g.ID)
	if err != nil {
		return fmt.Errorf("export game assets %s: %w", g.ID, err)
	}
	keys := make([]string, 0, len(files)+len(media)+len(translations))
	for _, f := range files {
		keys = append(keys, f.StorageKey)
	}
	for _, med := range media {
		keys = append(keys, med.StorageKey)
	}
	for _, tr := range translations {
		keys = append(keys, tr.StorageKey)
	}
	refMap, err := m.loadSyncedSnapshotRefs(ctx, tx, keys)
	if err != nil {
		return err
	}
	backups := make([]model.SnapshotBackupRef, 0, len(keys))
	seen := make(map[string]struct{}, len(keys))
	for _, key := range keys {
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		ref, ok := refMap[key]
		if !ok {
			return fmt.Errorf("game %s file %s not synced: %w", g.ID, key, ErrSnapshotNotReady)
		}
		backups = append(backups, ref)
	}
	rec := model.SnapshotGameRecord{
		Type:         "game",
		Game:         g,
		TagIDs:       tagIDs,
		Files:        files,
		Media:        media,
		Translations: translations,
		Backups:      backups,
	}
	if err = writer.WriteRecord(rec, true); err != nil {
		return fmt.Errorf("write game record %s: %w", g.ID, err)
	}
	return nil
}

func (m *Manager) loadSyncedSnapshotRefs(ctx context.Context, tx *persistence.Repository, keys []string,
) (map[string]model.SnapshotBackupRef, error) {
	result := make(map[string]model.SnapshotBackupRef, len(keys))
	if len(keys) == 0 {
		return result, nil
	}
	objs, err := tx.GetBackupObjectsByKeys(ctx, keys)
	if err != nil {
		return nil, fmt.Errorf("load backup objects for snapshot: %w", err)
	}
	chunksMap, err := tx.ListBackupObjectChunksByKeys(ctx, keys)
	if err != nil {
		return nil, fmt.Errorf("load backup chunks for snapshot: %w", err)
	}
	for _, key := range keys {
		obj, ok := objs[key]
		if !ok || obj.Status != model.BackupStatusSynced || obj.UploadedChunks != obj.ChunkCount {
			return nil, fmt.Errorf("backup object %s not synced: %w", key, ErrSnapshotNotReady)
		}
		chunks := chunksMap[key]
		if int64(len(chunks)) != obj.ChunkCount {
			return nil, fmt.Errorf("backup object %s chunks %d != %d: %w",
				key, len(chunks), obj.ChunkCount, ErrSnapshotNotReady)
		}
		result[key] = model.SnapshotBackupRef{
			StorageKey:       obj.StorageKey,
			SourceTable:      obj.SourceTable,
			OwnerID:          obj.OwnerID,
			DisplayName:      obj.DisplayName,
			PlainSizeBytes:   obj.PlainSizeBytes,
			PlainSHA256:      obj.PlainSHA256,
			ChunkSizeBytes:   obj.ChunkSizeBytes,
			ChunkCount:       obj.ChunkCount,
			EncryptionScheme: obj.EncryptionScheme,
			KeyID:            obj.KeyID,
			WrappedDEK:       base64.StdEncoding.EncodeToString(obj.WrappedDEK),
			RemotePrefix:     obj.RemotePrefix,
			Chunks:           chunks,
		}
	}
	return result, nil
}

func autoSnapshotPolicyEnabled(cfg model.BackupConfig, remote remotestore.Store) bool {
	return cfg.Enabled && remote != nil && cfg.SyncEnabled && cfg.SnapshotIntervalDays > 0
}

func (m *Manager) maybeCreateAutoSnapshot(ctx context.Context) error {
	cfg, remote := m.runtimeSnapshot()
	if !autoSnapshotPolicyEnabled(cfg, remote) || m.isExclusiveOpActive() {
		return nil
	}
	currentFP, ready, err := m.autoSnapshotCandidateFingerprint(ctx)
	if err != nil || !ready {
		return err
	}
	if !m.beginExclusiveOp(backupOpSnapshot) {
		return nil
	}
	defer m.endExclusiveOp(backupOpSnapshot)
	return m.maybeCreateAutoSnapshotHoldingOp(ctx, currentFP)
}

func (m *Manager) maybeCreateAutoSnapshotHoldingOp(ctx context.Context, currentFP string) error {
	cfg, remote := m.runtimeSnapshot()
	if !autoSnapshotPolicyEnabled(cfg, remote) {
		return nil
	}
	snaps, err := m.listSnapshots(ctx, true)
	if err != nil {
		return err
	}
	if len(snaps) == 0 {
		_, err = m.createSnapshotHoldingOp(ctx)
		return err
	}
	latest := snaps[0]
	intervalMs := int64(cfg.SnapshotIntervalDays) * msPerDay
	if m.Now().UnixMilli()-latest.CreatedAtMs < intervalMs {
		return nil
	}
	latestFP, err := m.getLatestSnapshotFingerprint(ctx, cfg, remote, latest)
	if err != nil || latestFP == currentFP {
		return err
	}
	_, err = m.createSnapshotHoldingOp(ctx)
	return err
}

func (m *Manager) autoSnapshotCandidateFingerprint(ctx context.Context) (string, bool, error) {
	summary, err := m.Repository.BackupStatusSummary(ctx)
	if err != nil {
		return "", false, fmt.Errorf("check backup summary before auto snapshot: %w", err)
	}
	if summary.Pending.Count > 0 || summary.Uploading.Count > 0 || summary.Failed.Count > 0 {
		return "", false, nil
	}
	currentFP, counts, err := m.Repository.LibraryStateFingerprint(ctx)
	if err != nil {
		return "", false, fmt.Errorf("check library fingerprint before auto snapshot: %w", err)
	}
	empty := counts.Directories == 0 && counts.Tags == 0 && counts.BIOS == 0 && counts.Games == 0
	return currentFP, !empty, nil
}

func (m *Manager) getLatestSnapshotFingerprint(ctx context.Context, cfg model.BackupConfig,
	remote remotestore.Store, latest model.BackupSnapshotMeta,
) (string, error) {
	m.mu.Lock()
	if m.latestSnapshot != nil && m.latestSnapshot.SnapshotID == latest.SnapshotID && m.latestSnapshotFP != "" {
		fp := m.latestSnapshotFP
		m.mu.Unlock()
		return fp, nil
	}
	m.mu.Unlock()

	rc, _, err := remote.GetObject(ctx, latest.ObjectKey)
	if err != nil {
		return "", fmt.Errorf("read latest snapshot header %s: %w", latest.ObjectKey, err)
	}
	defer closeFile(rc)
	reader, err := backupcrypto.OpenSnapshotReader(rc, cfg.MasterKey)
	if err != nil {
		return "", fmt.Errorf("decode latest snapshot header %s: %w", latest.ObjectKey, err)
	}
	defer closeFile(reader)
	m.mu.Lock()
	c := latest
	m.latestSnapshot = &c
	m.latestSnapshotFP = reader.Header.LibraryFingerprint
	m.mu.Unlock()
	return reader.Header.LibraryFingerprint, nil
}

func (m *Manager) pruneOldSnapshots(ctx context.Context, cfg model.BackupConfig, remote remotestore.Store) error {
	snaps, err := m.listSnapshots(ctx, true)
	if err != nil {
		return err
	}
	keep := cfg.SnapshotKeep
	if keep < 1 || len(snaps) <= keep {
		return nil
	}
	for _, old := range snaps[keep:] {
		if delErr := remote.DeleteObject(ctx, old.ObjectKey); delErr != nil {
			return fmt.Errorf("prune snapshot %s: %w", old.ObjectKey, delErr)
		}
	}
	m.mu.Lock()
	m.snapshotCacheAt = time.Time{}
	m.cachedSnapshots = nil
	if len(snaps) > 0 {
		latest := snaps[0]
		m.latestSnapshot = &latest
	}
	m.mu.Unlock()
	return nil
}

// OpenSnapshotDownload resolves snapshotID (or "latest") and returns the encrypted S3 stream.
func (m *Manager) OpenSnapshotDownload(ctx context.Context, snapshotID string,
) (io.ReadCloser, model.BackupSnapshotMeta, error) {
	cfg, remote := m.runtimeSnapshot()
	if !cfg.S3Configured || remote == nil {
		return nil, model.BackupSnapshotMeta{}, fmt.Errorf("download snapshot: %w", ErrBackupS3NotConfigured)
	}
	meta, err := m.resolveSnapshotMeta(ctx, snapshotID)
	if err != nil {
		return nil, model.BackupSnapshotMeta{}, err
	}
	rc, _, err := remote.GetObject(ctx, meta.ObjectKey)
	if err != nil {
		return nil, model.BackupSnapshotMeta{}, fmt.Errorf("open snapshot %s: %w", meta.ObjectKey, err)
	}
	return rc, meta, nil
}

func (m *Manager) resolveSnapshotMeta(ctx context.Context, snapshotID string) (model.BackupSnapshotMeta, error) {
	snaps, err := m.listSnapshots(ctx, true)
	if err != nil {
		return model.BackupSnapshotMeta{}, err
	}
	if len(snaps) == 0 {
		return model.BackupSnapshotMeta{}, model.ErrNotFound
	}
	if snapshotID == "" || snapshotID == "latest" {
		return snaps[0], nil
	}
	for _, snap := range snaps {
		if snap.SnapshotID == snapshotID {
			return snap, nil
		}
	}
	return model.BackupSnapshotMeta{}, model.ErrNotFound
}

// RunGC deletes S3 blob chunks belonging to deleted backup objects past GCGraceDays,
// strictly protecting every remote_prefix referenced by any retained snapshot in S3.
func (m *Manager) RunGC(ctx context.Context, dryRun bool) (model.BackupGCResult, error) {
	result, err := m.runGC(ctx, dryRun)
	if err != nil && shouldLogBackupOpError(ctx, err) {
		level := model.AppLogLevelError
		code := "gc_failed"
		if errors.Is(err, ErrGCAborted) {
			level = model.AppLogLevelWarn
			code = "gc_aborted"
		}
		m.recordBackupErrorLog(ctx, level, code, "远端过期分块清理失败", "", err)
	}
	return result, err
}

func (m *Manager) runGC(ctx context.Context, dryRun bool) (model.BackupGCResult, error) {
	if !m.Enabled() {
		return model.BackupGCResult{}, fmt.Errorf("run backup GC: %w", ErrBackupDisabled)
	}
	if !m.beginExclusiveOp(backupOpGC) {
		return model.BackupGCResult{}, fmt.Errorf("run backup GC: %w", ErrBackupBusy)
	}
	defer m.endExclusiveOp(backupOpGC)

	cfg, remote := m.runtimeSnapshot()
	if !cfg.Enabled || remote == nil {
		return model.BackupGCResult{}, fmt.Errorf("run backup GC: %w", ErrBackupDisabled)
	}
	cutoff := m.Now().UnixMilli() - int64(cfg.GCGraceDays)*msPerDay
	snaps, err := m.listSnapshots(ctx, true)
	if err != nil {
		return model.BackupGCResult{}, err
	}
	protected, err := m.collectProtectedRemotePrefixes(ctx, cfg, remote, snaps)
	if err != nil {
		return model.BackupGCResult{}, err
	}
	return m.sweepGCCandidates(ctx, remote, protected, cutoff, dryRun, int64(len(snaps)))
}

func (m *Manager) sweepGCCandidates(ctx context.Context, remote remotestore.Store,
	protected map[string]struct{}, cutoff int64, dryRun bool, inspectedSnaps int64,
) (model.BackupGCResult, error) {
	result := model.BackupGCResult{
		DryRun:             dryRun,
		InspectedSnapshots: inspectedSnaps,
		ProtectedObjects:   int64(len(protected)),
	}
	after := ""
	for {
		candidates, next, listErr := m.Repository.ListGCCandidateBackupObjects(ctx, cutoff, after, reconcilePageSize)
		if listErr != nil {
			return result, fmt.Errorf("list GC candidates: %w", listErr)
		}
		for _, cand := range candidates {
			if _, keep := protected[cand.RemotePrefix]; keep {
				continue
			}
			if err := m.processGCCandidate(ctx, remote, cand, cutoff, dryRun, &result); err != nil {
				return result, err
			}
		}
		if next == "" {
			return result, nil
		}
		after = next
	}
}

func (m *Manager) processGCCandidate(ctx context.Context, remote remotestore.Store, cand model.BackupObject,
	cutoff int64, dryRun bool, result *model.BackupGCResult,
) error {
	eligible, err := m.isCandidateStillEligibleForGC(ctx, cand, cutoff)
	if err != nil || !eligible {
		return err
	}
	chunks, err := m.Repository.ListBackupObjectChunks(ctx, cand.StorageKey)
	if err != nil {
		return fmt.Errorf("list chunks for GC %s: %w", cand.StorageKey, err)
	}
	result.CandidateObjects++
	var reclaimed int64
	for _, c := range chunks {
		reclaimed += c.CipherSizeBytes
	}
	if dryRun {
		result.ReclaimedBytes += reclaimed
		return nil
	}
	for _, c := range chunks {
		if delErr := remote.DeleteObject(ctx, c.RemoteKey); delErr != nil {
			return fmt.Errorf("delete S3 chunk %s: %w", c.RemoteKey, delErr)
		}
		result.DeletedChunks++
	}
	deleted, err := m.Repository.DeleteBackupObjectAndChunks(ctx, cand.StorageKey, cand.RemotePrefix, cutoff)
	if err != nil {
		return fmt.Errorf("delete GC backup row %s: %w", cand.StorageKey, err)
	}
	if deleted {
		result.DeletedObjects++
		result.ReclaimedBytes += reclaimed
	}
	return nil
}

func (m *Manager) isCandidateStillEligibleForGC(ctx context.Context, cand model.BackupObject, cutoff int64,
) (bool, error) {
	owned, err := m.Repository.LibraryOwnsActiveFile(ctx, cand.StorageKey)
	if err != nil {
		return false, fmt.Errorf("check ownership before GC %s: %w", cand.StorageKey, err)
	}
	if owned {
		return false, nil
	}
	cur, err := m.Repository.GetBackupObject(ctx, cand.StorageKey)
	if errors.Is(err, model.ErrNotFound) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("reload backup object before GC %s: %w", cand.StorageKey, err)
	}
	if cur.Status != model.BackupStatusDeleted || cur.DeletedAtMs == nil ||
		*cur.DeletedAtMs > cutoff || cur.RemotePrefix != cand.RemotePrefix {
		return false, nil
	}
	return true, nil
}

func (m *Manager) collectProtectedRemotePrefixes(ctx context.Context, cfg model.BackupConfig,
	remote remotestore.Store, snaps []model.BackupSnapshotMeta,
) (map[string]struct{}, error) {
	protected := make(map[string]struct{})
	for _, snap := range snaps {
		if err := m.scanSnapshotProtectedPrefixes(ctx, cfg, remote, snap, protected); err != nil {
			return nil, fmt.Errorf("inspect snapshot %s: %w", snap.SnapshotID, errors.Join(ErrGCAborted, err))
		}
	}
	return protected, nil
}

func (m *Manager) scanSnapshotProtectedPrefixes(ctx context.Context, cfg model.BackupConfig,
	remote remotestore.Store, snap model.BackupSnapshotMeta, protected map[string]struct{},
) error {
	rc, _, err := remote.GetObject(ctx, snap.ObjectKey)
	if err != nil {
		return fmt.Errorf("get snapshot %s: %w", snap.ObjectKey, err)
	}
	defer closeFile(rc)
	reader, err := backupcrypto.OpenSnapshotReader(rc, cfg.MasterKey)
	if err != nil {
		return fmt.Errorf("open snapshot %s: %w", snap.ObjectKey, err)
	}
	defer closeFile(reader)
	for {
		kind, raw, nextErr := reader.Next()
		if errors.Is(nextErr, io.EOF) {
			return nil
		}
		if nextErr != nil {
			return fmt.Errorf("read snapshot %s: %w", snap.ObjectKey, nextErr)
		}
		if err = extractProtectedPrefixes(kind, raw, protected); err != nil {
			return err
		}
	}
}

func extractProtectedPrefixes(kind string, raw []byte, protected map[string]struct{}) error {
	switch kind {
	case "bios":
		var rec model.SnapshotBIOSRecord
		if err := json.Unmarshal(raw, &rec); err != nil {
			return fmt.Errorf("decode bios record for GC: %w", err)
		}
		if rec.Backup.RemotePrefix != "" {
			protected[rec.Backup.RemotePrefix] = struct{}{}
		}
	case "game":
		var rec model.SnapshotGameRecord
		if err := json.Unmarshal(raw, &rec); err != nil {
			return fmt.Errorf("decode game record for GC: %w", err)
		}
		for _, b := range rec.Backups {
			if b.RemotePrefix != "" {
				protected[b.RemotePrefix] = struct{}{}
			}
		}
	}
	return nil
}
