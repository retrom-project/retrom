package backup

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"retrom/internal/format/backupcrypto"
	"retrom/internal/model"
	"retrom/internal/remotestore"
)

const (
	reconcilePageSize     = 500
	uploadBatchSize       = 64
	maxBackoffDelay       = time.Hour
	defaultNotifyDebounce = 5 * time.Second
	cancelResetTimeout    = 5 * time.Second
)

// Run executes the background sidecar backup loop until ctx is cancelled.
// It stays idle with zero S3 activity whenever backup is unconfigured or paused.
func (m *Manager) Run(ctx context.Context) {
	if m == nil {
		return
	}
	interval := m.currentSyncInterval()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	if m.isSyncEnabled() {
		if err := m.RunSyncCycle(ctx); err != nil && ctx.Err() == nil {
			slog.Error("initial S3 backup sync cycle failed", "error", err)
		}
	}
	for {
		interval = m.refreshTicker(ticker, interval)
		m.updateNextScheduledSync(interval)
		runNow, keepLoop := m.waitForNextCycle(ctx, ticker)
		if !keepLoop {
			m.clearNextScheduledSync()
			return
		}
		if !runNow || !m.isSyncEnabled() {
			continue
		}
		if err := m.RunSyncCycle(ctx); err != nil && ctx.Err() == nil {
			slog.Error("S3 backup sync cycle failed", "error", err)
		}
	}
}

func (m *Manager) currentSyncInterval() time.Duration {
	cfg, _ := m.runtimeSnapshot()
	if cfg.SyncInterval > 0 {
		return cfg.SyncInterval
	}
	return defaultSyncIntervalSeconds * time.Second
}

func (m *Manager) refreshTicker(ticker *time.Ticker, prev time.Duration) time.Duration {
	next := m.currentSyncInterval()
	if next != prev {
		ticker.Reset(next)
	}
	return next
}

func (m *Manager) updateNextScheduledSync(interval time.Duration) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.config.Enabled && m.remote != nil && m.config.SyncEnabled && m.task.Status != model.BackupTaskStateRunning {
		next := m.Now().Add(interval).UnixMilli()
		m.nextScheduledSyncAtMs = &next
		return
	}
	m.nextScheduledSyncAtMs = nil
}

func (m *Manager) clearNextScheduledSync() {
	m.mu.Lock()
	m.nextScheduledSyncAtMs = nil
	m.mu.Unlock()
}

func (m *Manager) waitForNextCycle(ctx context.Context, ticker *time.Ticker) (bool, bool) {
	select {
	case <-ctx.Done():
		return false, false
	case <-m.configCh:
		return false, true
	case <-ticker.C:
		return true, true
	case <-m.immediateCh:
		return true, true
	case <-m.notifyCh:
		return m.waitDebounceWindow(ctx), true
	}
}

func (m *Manager) waitDebounceWindow(ctx context.Context) bool {
	delay := m.NotifyDebounce
	if delay <= 0 {
		delay = defaultNotifyDebounce
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return false
		case <-m.configCh:
			return false
		case <-m.immediateCh:
			return true
		case <-timer.C:
			return true
		case <-m.notifyCh:
			// Absorb additional burst events within the active collect window.
		}
	}
}

// RunSyncCycle runs one complete Reconcile -> Upload -> AutoSnapshot cycle.
// It is skipped safely while unconfigured, paused, or while a restore task is running.
func (m *Manager) RunSyncCycle(ctx context.Context) error {
	cfg, remote := m.runtimeSnapshot()
	if !cfg.Enabled || remote == nil || !cfg.SyncEnabled || m.isTaskRunning() {
		return nil
	}
	cycleCtx, cancel := context.WithCancel(ctx)
	if !m.beginSyncCycle(cancel) {
		cancel()
		return nil
	}
	defer m.endSyncCycle(cancel)

	m.cleanupStaleUploadedPreviews()
	m.setSyncPhase(model.BackupSyncStateReconciling)
	if err := m.Reconcile(cycleCtx); err != nil {
		return m.finishSyncCycleError(ctx, cycleCtx, "reconcile_failed", "扫描同步索引失败", err)
	}
	m.setSyncPhase(model.BackupSyncStateUploading)
	if err := m.uploadPending(cycleCtx, cfg, remote); err != nil {
		return m.finishSyncCycleError(ctx, cycleCtx, "sync_cycle_failed", "后台同步上传失败", err)
	}
	if cycleCtx.Err() != nil || !m.isSyncEnabled() {
		return nil
	}
	m.setSyncPhase(model.BackupSyncStateSnapshotting)
	if err := m.maybeCreateAutoSnapshot(cycleCtx); err != nil {
		return m.finishSyncCycleError(ctx, cycleCtx, "auto_snapshot_failed", "自动快照巡检失败", err)
	}
	m.setLastSyncError(nil)
	return nil
}

func (m *Manager) beginSyncCycle(cancel context.CancelFunc) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.syncInProgress || !m.config.Enabled || m.remote == nil || !m.config.SyncEnabled ||
		m.task.Status == model.BackupTaskStateRunning {
		return false
	}
	now := m.Now().UnixMilli()
	m.syncInProgress = true
	m.syncCancel = cancel
	m.syncPhase = model.BackupSyncStateReconciling
	m.lastCycleStartedAtMs = &now
	m.nextScheduledSyncAtMs = nil
	return true
}

func (m *Manager) endSyncCycle(cancel context.CancelFunc) {
	cancel()
	now := m.Now().UnixMilli()
	m.mu.Lock()
	m.syncCancel = nil
	m.syncInProgress = false
	m.syncPhase = ""
	m.lastCycleFinishedAtMs = &now
	m.mu.Unlock()
}

func (m *Manager) setSyncPhase(phase string) {
	m.mu.Lock()
	if m.syncInProgress {
		m.syncPhase = phase
	}
	m.mu.Unlock()
}

func (m *Manager) finishSyncCycleError(parentCtx, cycleCtx context.Context,
	eventCode, headline string, err error,
) error {
	if cycleCtx.Err() != nil && parentCtx.Err() == nil {
		// Interrupted by pause, config reload, or restore task start; not a sync failure.
		return nil
	}
	m.setLastSyncError(err)
	if !m.isCancelled(parentCtx, err) {
		m.recordBackupErrorLog(parentCtx, model.AppLogLevelError, eventCode, headline, "", err)
	}
	return err
}

// Reconcile registers newly created active library files and marks unreferenced backup objects deleted.
func (m *Manager) Reconcile(ctx context.Context) error {
	cfg, _ := m.runtimeSnapshot()
	for _, table := range libraryBackupTables {
		if err := m.reconcileTable(ctx, cfg, table); err != nil {
			return err
		}
	}
	return m.markRemovedBackupObjects(ctx)
}

func (m *Manager) reconcileTable(ctx context.Context, cfg model.BackupConfig, table string) error {
	after := ""
	for {
		if err := ctx.Err(); err != nil {
			return fmt.Errorf("reconcile %s cancelled: %w", table, err)
		}
		refs, next, err := m.Repository.ActiveLibraryBackupReferences(ctx, table, after, reconcilePageSize)
		if err != nil {
			return fmt.Errorf("reconcile list %s: %w", table, err)
		}
		if err = m.ensureRefsRegistered(ctx, cfg, refs); err != nil {
			return err
		}
		if next == "" {
			return nil
		}
		after = next
	}
}

func (m *Manager) ensureRefsRegistered(ctx context.Context, cfg model.BackupConfig, refs []model.BackupFileRef) error {
	if len(refs) == 0 {
		return nil
	}
	keys := make([]string, len(refs))
	for i, ref := range refs {
		keys[i] = ref.StorageKey
	}
	existing, err := m.Repository.GetBackupObjectsByKeys(ctx, keys)
	if err != nil {
		return fmt.Errorf("lookup backup objects: %w", err)
	}
	now := m.Now().UnixMilli()
	for _, ref := range refs {
		if prev, ok := existing[ref.StorageKey]; ok && prev.Status != model.BackupStatusDeleted {
			continue
		}
		obj, buildErr := m.newBackupObject(cfg, ref, now)
		if buildErr != nil {
			return buildErr
		}
		if _, err = m.Repository.EnsureBackupObject(ctx, obj); err != nil {
			return fmt.Errorf("register backup object %s: %w", ref.StorageKey, err)
		}
	}
	return nil
}

func (m *Manager) newBackupObject(cfg model.BackupConfig, ref model.BackupFileRef, now int64,
) (model.BackupObject, error) {
	_, wrappedDEK, err := backupcrypto.GenerateDEK(cfg.MasterKey)
	if err != nil {
		return model.BackupObject{}, fmt.Errorf("generate backup object DEK: %w", err)
	}
	blobID := uuid.NewString()
	prefix := strings.Trim(cfg.Prefix, "/")
	remotePrefix := path.Join(prefix, "blobs", blobID[:2], blobID)
	chunkCount := computeChunkCount(ref.SizeBytes, cfg.ChunkSizeBytes)
	return model.BackupObject{
		StorageKey:       ref.StorageKey,
		SourceTable:      ref.Table,
		OwnerID:          ref.OwnerID,
		DisplayName:      ref.DisplayName,
		PlainSizeBytes:   ref.SizeBytes,
		PlainSHA256:      ref.SHA256,
		ChunkSizeBytes:   cfg.ChunkSizeBytes,
		ChunkCount:       chunkCount,
		EncryptionScheme: model.BackupEncryptionSchemeV1,
		KeyID:            cfg.KeyID,
		WrappedDEK:       wrappedDEK,
		RemotePrefix:     remotePrefix,
		Status:           model.BackupStatusPending,
		CreatedAtMs:      now,
		UpdatedAtMs:      now,
	}, nil
}

func (m *Manager) markRemovedBackupObjects(ctx context.Context) error {
	after := ""
	now := m.Now().UnixMilli()
	for {
		if err := ctx.Err(); err != nil {
			return fmt.Errorf("reconcile deletions cancelled: %w", err)
		}
		keys, next, err := m.Repository.ListNonDeletedBackupObjectKeys(ctx, after, reconcilePageSize)
		if err != nil {
			return fmt.Errorf("list backup object keys for deletion check: %w", err)
		}
		for _, key := range keys {
			owned, ownErr := m.Repository.LibraryOwnsActiveFile(ctx, key)
			if ownErr != nil {
				return fmt.Errorf("check ownership for %s: %w", key, ownErr)
			}
			if !owned {
				if err = m.Repository.MarkBackupObjectDeleted(ctx, key, now); err != nil {
					return fmt.Errorf("mark backup object deleted %s: %w", key, err)
				}
			}
		}
		if next == "" {
			return nil
		}
		after = next
	}
}

func (m *Manager) uploadPending(ctx context.Context, cfg model.BackupConfig, remote remotestore.Store) error {
	concurrency := cfg.Concurrency
	if concurrency < 1 {
		concurrency = defaultConcurrency
	}
	for {
		if m.isTaskRunning() || !m.isSyncEnabled() {
			return nil
		}
		if err := ctx.Err(); err != nil {
			return fmt.Errorf("upload pending cancelled: %w", err)
		}
		batch, err := m.Repository.ListRunnableBackupObjects(ctx, m.Now().UnixMilli(), uploadBatchSize)
		if err != nil {
			return fmt.Errorf("list runnable backup objects: %w", err)
		}
		if len(batch) == 0 {
			return nil
		}
		if err = m.uploadBatch(ctx, cfg, remote, batch, concurrency); err != nil {
			return err
		}
		if len(batch) < uploadBatchSize {
			return nil
		}
	}
}

func (m *Manager) uploadBatch(ctx context.Context, cfg model.BackupConfig, remote remotestore.Store,
	batch []model.BackupObject, concurrency int,
) error {
	jobs := make(chan model.BackupObject, len(batch))
	for _, item := range batch {
		jobs <- item
	}
	close(jobs)

	var wg sync.WaitGroup
	workers := min(concurrency, len(batch))
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for obj := range jobs {
				if ctx.Err() != nil || m.isTaskRunning() || !m.isSyncEnabled() {
					return
				}
				m.processUploadObject(ctx, cfg, remote, obj)
			}
		}()
	}
	wg.Wait()
	return nil
}

func (m *Manager) processUploadObject(ctx context.Context, cfg model.BackupConfig, remote remotestore.Store,
	obj model.BackupObject,
) {
	if err := m.uploadOneObject(ctx, cfg, remote, obj); err != nil {
		if ctx.Err() != nil || m.isTaskRunning() || !m.isSyncEnabled() {
			m.resetInterruptedUploadObject(ctx, obj.StorageKey)
			return
		}
		now := m.Now().UnixMilli()
		delay := backoffDelay(obj.AttemptCount)
		nextRetry := now + delay.Milliseconds()
		slog.Warn("S3 backup upload failed", "storageKey", obj.StorageKey, "error", err)
		label := strings.TrimSpace(obj.DisplayName)
		if label == "" {
			label = obj.StorageKey
		}
		m.recordBackupErrorLog(ctx, model.AppLogLevelError, "upload_failed",
			"文件备份上传失败（"+label+"）", obj.StorageKey, err)
		if markErr := m.Repository.MarkBackupObjectFailed(ctx, obj.StorageKey, err.Error(), nextRetry, now); markErr != nil {
			slog.Error("mark backup object failed", "storageKey", obj.StorageKey, "error", markErr)
		}
	}
}

func (m *Manager) resetInterruptedUploadObject(ctx context.Context, storageKey string) {
	if m.Repository == nil {
		return
	}
	resetCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), cancelResetTimeout)
	defer cancel()
	if err := m.Repository.ResetUploadingBackupObject(resetCtx, storageKey, m.Now().UnixMilli()); err != nil {
		slog.Warn("reset interrupted uploading object to pending", "storageKey", storageKey, "error", err)
	}
}

func (m *Manager) uploadOneObject(ctx context.Context, cfg model.BackupConfig, remote remotestore.Store,
	obj model.BackupObject,
) error {
	if obj.KeyID != cfg.KeyID {
		return fmt.Errorf("object key %s != configured %s: %w", obj.KeyID, cfg.KeyID, backupcrypto.ErrKeyMismatch)
	}
	dek, err := backupcrypto.UnwrapDEK(cfg.MasterKey, obj.WrappedDEK)
	if err != nil {
		return fmt.Errorf("unwrap object DEK %s: %w", obj.StorageKey, err)
	}
	file, err := m.Storage.Read(obj.StorageKey)
	if err != nil {
		return m.handleMissingLocalFile(ctx, obj.StorageKey, err)
	}
	defer closeFile(file)

	info, err := file.Stat()
	if err != nil {
		return fmt.Errorf("stat local file %s: %w", obj.StorageKey, err)
	}
	if info.Size() != obj.PlainSizeBytes {
		return fmt.Errorf("local size %d != expected %d for %s: %w",
			info.Size(), obj.PlainSizeBytes, obj.StorageKey, model.ErrConflict)
	}

	now := m.Now().UnixMilli()
	if err = m.Repository.UpdateBackupObjectUploading(ctx, obj.StorageKey, now); err != nil {
		return fmt.Errorf("mark uploading %s: %w", obj.StorageKey, err)
	}
	doneChunks, uploadedBytes, err := m.loadUploadedChunks(ctx, obj.StorageKey)
	if err != nil {
		return err
	}
	m.registerActiveUpload(obj, uploadedBytes)
	defer m.unregisterActiveUpload(obj.StorageKey)

	if err = m.uploadRemainingChunks(ctx, remote, file, obj, dek, doneChunks, uploadedBytes); err != nil {
		return err
	}
	if err = m.Repository.MarkBackupObjectSynced(ctx, obj.StorageKey, obj.ChunkCount, m.Now().UnixMilli()); err != nil {
		return fmt.Errorf("mark synced %s: %w", obj.StorageKey, err)
	}
	m.mu.Lock()
	m.sessionUploadedFiles++
	m.mu.Unlock()
	return nil
}

func (m *Manager) loadUploadedChunks(ctx context.Context, storageKey string,
) (map[int64]model.BackupObjectChunk, int64, error) {
	existingChunks, err := m.Repository.ListBackupObjectChunks(ctx, storageKey)
	if err != nil {
		return nil, 0, fmt.Errorf("load existing chunks %s: %w", storageKey, err)
	}
	doneChunks := make(map[int64]model.BackupObjectChunk, len(existingChunks))
	var alreadyUploadedBytes int64
	for _, c := range existingChunks {
		doneChunks[c.ChunkIndex] = c
		alreadyUploadedBytes += c.PlainSizeBytes
	}
	return doneChunks, alreadyUploadedBytes, nil
}

func (m *Manager) uploadRemainingChunks(ctx context.Context, remote remotestore.Store, file *os.File,
	obj model.BackupObject, dek []byte, doneChunks map[int64]model.BackupObjectChunk, uploadedBytes int64,
) error {
	for idx := int64(0); idx < obj.ChunkCount; idx++ {
		if err := ctx.Err(); err != nil {
			return fmt.Errorf("upload cancelled: %w", err)
		}
		if _, exists := doneChunks[idx]; exists {
			continue
		}
		offset := idx * obj.ChunkSizeBytes
		plainLen := max(min(obj.ChunkSizeBytes, obj.PlainSizeBytes-offset), 0)
		m.beginActiveUploadChunk(obj.StorageKey, idx, uploadedBytes, plainLen)
		chunk, chunkErr := m.uploadChunk(ctx, remote, file, obj, dek, idx, offset, plainLen, uploadedBytes)
		if chunkErr != nil {
			return chunkErr
		}
		if err := m.Repository.UpsertBackupObjectChunk(ctx, chunk); err != nil {
			return fmt.Errorf("record chunk %d for %s: %w", idx, obj.StorageKey, err)
		}
		uploadedBytes += plainLen
		m.completeActiveUploadChunk(obj.StorageKey, uploadedBytes)
	}
	return nil
}

func (m *Manager) handleMissingLocalFile(ctx context.Context, storageKey string, openErr error) error {
	if errors.Is(openErr, os.ErrNotExist) {
		owned, ownErr := m.Repository.LibraryOwnsActiveFile(ctx, storageKey)
		if ownErr == nil && !owned {
			if err := m.Repository.MarkBackupObjectDeleted(ctx, storageKey, m.Now().UnixMilli()); err != nil {
				return fmt.Errorf("mark missing local file deleted %s: %w", storageKey, err)
			}
			return nil
		}
	}
	return fmt.Errorf("open local managed file %s: %w", storageKey, openErr)
}

func (m *Manager) uploadChunk(ctx context.Context, remote remotestore.Store, file *os.File,
	obj model.BackupObject, dek []byte, chunkIndex, offset, plainLen, baseUploaded int64,
) (model.BackupObjectChunk, error) {
	cipherSize, err := backupcrypto.EncryptedBlobSize(plainLen)
	if err != nil {
		return model.BackupObjectChunk{}, fmt.Errorf("compute encrypted chunk size: %w", err)
	}
	remoteKey := fmt.Sprintf("%s/%05d", obj.RemotePrefix, chunkIndex)
	pr, pw := io.Pipe()
	type encResult struct {
		plainSHA   string
		cipherLen  int64
		cipherSHA  string
		encryptErr error
	}
	resCh := make(chan encResult, 1)
	go func() {
		src := io.NewSectionReader(file, offset, plainLen)
		pSHA, cLen, cSHA, encErr := backupcrypto.EncryptChunk(pw, src, dek, uint64(chunkIndex), plainLen)
		_ = pw.CloseWithError(encErr)
		resCh <- encResult{plainSHA: pSHA, cipherLen: cLen, cipherSHA: cSHA, encryptErr: encErr}
	}()

	tracked := &uploadProgressReader{
		reader: m.wrapUploadReader(ctx, pr),
		onBytesDelta: func(chunkStreamTotal int64) {
			m.advanceActiveUpload(obj.StorageKey, chunkIndex, baseUploaded, plainLen, chunkStreamTotal)
		},
	}
	etag, putErr := remote.PutObject(ctx, remoteKey, tracked, cipherSize)
	_ = pr.CloseWithError(putErr)
	enc := <-resCh
	if putErr != nil {
		return model.BackupObjectChunk{}, fmt.Errorf("upload chunk %d of %s: %w", chunkIndex, obj.StorageKey, putErr)
	}
	if enc.encryptErr != nil {
		return model.BackupObjectChunk{}, fmt.Errorf("encrypt chunk %d of %s: %w", chunkIndex, obj.StorageKey, enc.encryptErr)
	}
	return model.BackupObjectChunk{
		StorageKey:      obj.StorageKey,
		ChunkIndex:      chunkIndex,
		PlainOffset:     offset,
		PlainSizeBytes:  plainLen,
		PlainSHA256:     enc.plainSHA,
		CipherSizeBytes: enc.cipherLen,
		CipherSHA256:    enc.cipherSHA,
		RemoteKey:       remoteKey,
		RemoteETag:      etag,
		CreatedAtMs:     m.Now().UnixMilli(),
	}, nil
}

func (m *Manager) registerActiveUpload(obj model.BackupObject, initialBytes int64) {
	now := m.Now()
	m.mu.Lock()
	defer m.mu.Unlock()
	m.activeUploads[obj.StorageKey] = &activeUploadEntry{
		info: model.BackupActiveUpload{
			StorageKey:     obj.StorageKey,
			SourceTable:    obj.SourceTable,
			OwnerID:        obj.OwnerID,
			DisplayName:    obj.DisplayName,
			PlainSizeBytes: obj.PlainSizeBytes,
			UploadedBytes:  initialBytes,
			ChunkIndex:     obj.UploadedChunks,
			ChunkCount:     obj.ChunkCount,
			StartedAtMs:    now.UnixMilli(),
		},
		baseUploaded: initialBytes,
	}
}

func (m *Manager) beginActiveUploadChunk(storageKey string, chunkIndex, baseUploaded, chunkPlainLen int64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	entry, ok := m.activeUploads[storageKey]
	if !ok {
		return
	}
	entry.info.ChunkIndex = chunkIndex
	entry.info.ChunkUploadedBytes = 0
	entry.info.ChunkSizeBytes = chunkPlainLen
	entry.baseUploaded = baseUploaded
	entry.lastChunkStream = 0
}

func (m *Manager) completeActiveUploadChunk(storageKey string, newUploadedBytes int64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	entry, ok := m.activeUploads[storageKey]
	if !ok {
		return
	}
	entry.baseUploaded = newUploadedBytes
	entry.info.UploadedBytes = min(newUploadedBytes, entry.info.PlainSizeBytes)
	entry.info.ChunkUploadedBytes = 0
	entry.lastChunkStream = 0
}

func (m *Manager) advanceActiveUpload(storageKey string, chunkIndex, baseUploaded, chunkPlainLen,
	chunkStreamBytes int64,
) {
	now := m.Now()
	m.mu.Lock()
	defer m.mu.Unlock()
	entry, ok := m.activeUploads[storageKey]
	if !ok {
		return
	}
	delta := chunkStreamBytes - entry.lastChunkStream
	if delta > 0 {
		entry.lastChunkStream = chunkStreamBytes
		entry.meter.add(now, delta)
		m.syncMeter.add(now, delta)
		m.sessionUploadedBytes += delta
	}
	entry.info.ChunkIndex = chunkIndex
	entry.info.ChunkSizeBytes = chunkPlainLen
	chunkDone := min(chunkStreamBytes, chunkPlainLen)
	entry.info.ChunkUploadedBytes = chunkDone
	est := min(baseUploaded+chunkDone, entry.info.PlainSizeBytes)
	if est > entry.info.UploadedBytes {
		entry.info.UploadedBytes = est
	}
	entry.info.BytesPerSecond = entry.meter.bytesPerSecond(now)
}

func (m *Manager) unregisterActiveUpload(storageKey string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.activeUploads, storageKey)
}

type uploadProgressReader struct {
	reader       io.Reader
	total        int64
	onBytesDelta func(int64)
}

func (r *uploadProgressReader) Read(p []byte) (int, error) {
	n, err := r.reader.Read(p)
	if n > 0 {
		r.total += int64(n)
		r.onBytesDelta(r.total)
	}
	if errors.Is(err, io.EOF) {
		return n, io.EOF
	}
	if err != nil {
		return n, fmt.Errorf("read upload chunk pipe: %w", err)
	}
	return n, nil
}

func computeChunkCount(sizeBytes, chunkSizeBytes int64) int64 {
	if sizeBytes <= 0 {
		return 1
	}
	return (sizeBytes + chunkSizeBytes - 1) / chunkSizeBytes
}

func backoffDelay(attempts int64) time.Duration {
	if attempts < 0 {
		attempts = 0
	}
	shift := min(attempts, 6)
	delay := time.Minute << shift
	if delay > maxBackoffDelay {
		return maxBackoffDelay
	}
	return delay
}
