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
)

const (
	reconcilePageSize     = 500
	uploadBatchSize       = 64
	maxBackoffDelay       = time.Hour
	defaultNotifyDebounce = 5 * time.Second
)

// Run executes the background sidecar backup loop until ctx is cancelled.
func (m *Manager) Run(ctx context.Context) {
	if !m.Enabled() {
		return
	}
	interval := m.Config.SyncInterval
	if interval <= 0 {
		interval = defaultSyncIntervalSeconds * time.Second
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	// Run one initial cycle shortly after startup.
	if err := m.RunSyncCycle(ctx); err != nil && ctx.Err() == nil {
		slog.Error("initial S3 backup sync cycle failed", "error", err)
	}
	for m.waitForNextCycle(ctx, ticker) {
		if err := m.RunSyncCycle(ctx); err != nil && ctx.Err() == nil {
			slog.Error("S3 backup sync cycle failed", "error", err)
		}
	}
}

func (m *Manager) waitForNextCycle(ctx context.Context, ticker *time.Ticker) bool {
	select {
	case <-ctx.Done():
		return false
	case <-ticker.C:
		return true
	case <-m.immediateCh:
		return true
	case <-m.notifyCh:
		return m.waitDebounceWindow(ctx)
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
// It is skipped safely while a restore or repair task is running.
func (m *Manager) RunSyncCycle(ctx context.Context) error {
	if !m.Enabled() {
		return nil
	}
	if m.isTaskRunning() {
		return nil
	}
	m.mu.Lock()
	if m.syncInProgress {
		m.mu.Unlock()
		return nil
	}
	m.syncInProgress = true
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		m.syncInProgress = false
		m.mu.Unlock()
	}()

	m.cleanupStaleUploadedPreviews()
	if err := m.Reconcile(ctx); err != nil {
		m.setLastSyncError(err)
		return err
	}
	if err := m.uploadPending(ctx); err != nil {
		m.setLastSyncError(err)
		return err
	}
	if err := m.maybeCreateAutoSnapshot(ctx); err != nil {
		m.setLastSyncError(err)
		return err
	}
	m.setLastSyncError(nil)
	return nil
}

// Reconcile registers newly created active library files and marks unreferenced backup objects deleted.
func (m *Manager) Reconcile(ctx context.Context) error {
	for _, table := range libraryBackupTables {
		if err := m.reconcileTable(ctx, table); err != nil {
			return err
		}
	}
	return m.markRemovedBackupObjects(ctx)
}

func (m *Manager) reconcileTable(ctx context.Context, table string) error {
	after := ""
	for {
		if err := ctx.Err(); err != nil {
			return fmt.Errorf("reconcile %s cancelled: %w", table, err)
		}
		refs, next, err := m.Repository.ActiveLibraryBackupReferences(ctx, table, after, reconcilePageSize)
		if err != nil {
			return fmt.Errorf("reconcile list %s: %w", table, err)
		}
		if err = m.ensureRefsRegistered(ctx, refs); err != nil {
			return err
		}
		if next == "" {
			return nil
		}
		after = next
	}
}

func (m *Manager) ensureRefsRegistered(ctx context.Context, refs []model.BackupFileRef) error {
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
		obj, buildErr := m.newBackupObject(ref, now)
		if buildErr != nil {
			return buildErr
		}
		if _, err = m.Repository.EnsureBackupObject(ctx, obj); err != nil {
			return fmt.Errorf("register backup object %s: %w", ref.StorageKey, err)
		}
	}
	return nil
}

func (m *Manager) newBackupObject(ref model.BackupFileRef, now int64) (model.BackupObject, error) {
	_, wrappedDEK, err := backupcrypto.GenerateDEK(m.Config.MasterKey)
	if err != nil {
		return model.BackupObject{}, fmt.Errorf("generate backup object DEK: %w", err)
	}
	blobID := uuid.NewString()
	prefix := strings.Trim(m.Config.Prefix, "/")
	remotePrefix := path.Join(prefix, "blobs", blobID[:2], blobID)
	chunkCount := computeChunkCount(ref.SizeBytes, m.Config.ChunkSizeBytes)
	return model.BackupObject{
		StorageKey:       ref.StorageKey,
		SourceTable:      ref.Table,
		OwnerID:          ref.OwnerID,
		DisplayName:      ref.DisplayName,
		PlainSizeBytes:   ref.SizeBytes,
		PlainSHA256:      ref.SHA256,
		ChunkSizeBytes:   m.Config.ChunkSizeBytes,
		ChunkCount:       chunkCount,
		EncryptionScheme: model.BackupEncryptionSchemeV1,
		KeyID:            m.Config.KeyID,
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

func (m *Manager) uploadPending(ctx context.Context) error {
	concurrency := m.Config.Concurrency
	if concurrency < 1 {
		concurrency = defaultConcurrency
	}
	for {
		if m.isTaskRunning() {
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
		if err = m.uploadBatch(ctx, batch, concurrency); err != nil {
			return err
		}
		if len(batch) < uploadBatchSize {
			return nil
		}
	}
}

func (m *Manager) uploadBatch(ctx context.Context, batch []model.BackupObject, concurrency int) error {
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
				if ctx.Err() != nil || m.isTaskRunning() {
					return
				}
				m.processUploadObject(ctx, obj)
			}
		}()
	}
	wg.Wait()
	return nil
}

func (m *Manager) processUploadObject(ctx context.Context, obj model.BackupObject) {
	if err := m.uploadOneObject(ctx, obj); err != nil {
		if ctx.Err() != nil || m.isTaskRunning() {
			return
		}
		now := m.Now().UnixMilli()
		delay := backoffDelay(obj.AttemptCount)
		nextRetry := now + delay.Milliseconds()
		slog.Warn("S3 backup upload failed", "storageKey", obj.StorageKey, "error", err)
		if markErr := m.Repository.MarkBackupObjectFailed(ctx, obj.StorageKey, err.Error(), nextRetry, now); markErr != nil {
			slog.Error("mark backup object failed", "storageKey", obj.StorageKey, "error", markErr)
		}
	}
}

func (m *Manager) uploadOneObject(ctx context.Context, obj model.BackupObject) error {
	if obj.KeyID != m.Config.KeyID {
		return fmt.Errorf("object key %s != configured %s: %w", obj.KeyID, m.Config.KeyID, backupcrypto.ErrKeyMismatch)
	}
	dek, err := backupcrypto.UnwrapDEK(m.Config.MasterKey, obj.WrappedDEK)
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

	if err = m.uploadRemainingChunks(ctx, file, obj, dek, doneChunks, uploadedBytes); err != nil {
		return err
	}
	if err = m.Repository.MarkBackupObjectSynced(ctx, obj.StorageKey, obj.ChunkCount, m.Now().UnixMilli()); err != nil {
		return fmt.Errorf("mark synced %s: %w", obj.StorageKey, err)
	}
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

func (m *Manager) uploadRemainingChunks(ctx context.Context, file *os.File, obj model.BackupObject,
	dek []byte, doneChunks map[int64]model.BackupObjectChunk, uploadedBytes int64,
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
		chunk, chunkErr := m.uploadChunk(ctx, file, obj, dek, idx, offset, plainLen, uploadedBytes)
		if chunkErr != nil {
			return chunkErr
		}
		if err := m.Repository.UpsertBackupObjectChunk(ctx, chunk); err != nil {
			return fmt.Errorf("record chunk %d for %s: %w", idx, obj.StorageKey, err)
		}
		uploadedBytes += plainLen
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

func (m *Manager) uploadChunk(ctx context.Context, file *os.File, obj model.BackupObject, dek []byte,
	chunkIndex, offset, plainLen, baseUploaded int64,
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
		reader:       m.wrapUploadReader(ctx, pr),
		onBytesDelta: func(delta int64) { m.advanceActiveUpload(obj.StorageKey, chunkIndex, baseUploaded, delta) },
	}
	etag, putErr := m.Remote.PutObject(ctx, remoteKey, tracked, cipherSize)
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
	m.mu.Lock()
	defer m.mu.Unlock()
	m.activeUploads[obj.StorageKey] = &model.BackupActiveUpload{
		StorageKey:     obj.StorageKey,
		SourceTable:    obj.SourceTable,
		OwnerID:        obj.OwnerID,
		DisplayName:    obj.DisplayName,
		PlainSizeBytes: obj.PlainSizeBytes,
		UploadedBytes:  initialBytes,
		ChunkIndex:     obj.UploadedChunks,
		ChunkCount:     obj.ChunkCount,
		StartedAtMs:    m.Now().UnixMilli(),
	}
}

func (m *Manager) advanceActiveUpload(storageKey string, chunkIndex, baseUploaded, chunkStreamBytes int64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	up, ok := m.activeUploads[storageKey]
	if !ok {
		return
	}
	up.ChunkIndex = chunkIndex
	est := min(baseUploaded+chunkStreamBytes, up.PlainSizeBytes)
	if est > up.UploadedBytes {
		up.UploadedBytes = est
	}
	elapsedMs := m.Now().UnixMilli() - up.StartedAtMs
	if elapsedMs > 0 {
		up.BytesPerSecond = (up.UploadedBytes * 1000) / elapsedMs
	}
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
