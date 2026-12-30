package backup

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"retrom/internal/format/backupcrypto"
	"retrom/internal/model"
	"retrom/internal/remotestore"
)

const (
	chunkDownloadMaxAttempts = 4
	defaultChunkRetryDelay   = time.Second
)

type stageCheckpoint struct {
	StorageKey      string  `json:"storageKey"`
	PlainSizeBytes  int64   `json:"plainSizeBytes"`
	PlainSHA256     string  `json:"plainSha256"`
	ChunkSizeBytes  int64   `json:"chunkSizeBytes"`
	ChunkCount      int64   `json:"chunkCount"`
	CompletedChunks []int64 `json:"completedChunks"`
	Ready           bool    `json:"ready"`
}

type stagedDownload struct {
	stageKey string
	stageDir string
}

type offsetWriter struct {
	file   *os.File
	offset int64
}

func (w *offsetWriter) Write(p []byte) (int, error) {
	n, err := w.file.WriteAt(p, w.offset)
	w.offset += int64(n)
	if err != nil {
		return n, fmt.Errorf("write chunk at offset %d: %w", w.offset-int64(n), err)
	}
	return n, nil
}

// downloadBackupRefToStage downloads and decrypts a multi-chunk S3 backup object into a
// deterministic crash-safe checkpoint directory under work/backup-restore/<jobID>/stage/<hash>/.
// Chunks are fetched concurrently (using RETROM_BACKUP_CONCURRENCY), written in-place with
// WriteAt (no 2x merge space), retried on transient S3 errors, and resumed across restarts.
func (m *Manager) downloadBackupRefToStage(ctx context.Context, jobID string, ref model.SnapshotBackupRef,
) (stagedDownload, error) {
	dek, chunks, err := m.prepareDownloadRef(ref)
	if err != nil {
		return stagedDownload{}, err
	}
	jobDir, err := m.Storage.BackupRestoreDir(jobID)
	if err != nil {
		return stagedDownload{}, fmt.Errorf("prepare backup restore job dir: %w", err)
	}
	keyHash := stageKeyDigest(ref.StorageKey)
	stageDir := filepath.Join(jobDir, "stage", keyHash)
	partPath := filepath.Join(stageDir, "file.part")
	statePath := filepath.Join(stageDir, "state.json")
	stageKey := "backup-restore/" + jobID + "/stage/" + keyHash + "/file.part"

	if err = os.MkdirAll(stageDir, 0o700); err != nil {
		return stagedDownload{}, fmt.Errorf("create stage directory: %w", err)
	}
	cp, reused := loadMatchingStageCheckpoint(statePath, partPath, ref)
	if reused && cp.Ready {
		m.recordTaskSkippedBytes(ctx, ref.PlainSizeBytes)
		return stagedDownload{stageKey: stageKey, stageDir: stageDir}, nil
	}
	out, completedSet, err := openStagePartFile(partPath, statePath, ref, &cp, reused)
	if err != nil {
		return stagedDownload{}, err
	}
	defer closeFile(out)

	remaining := selectRemainingChunks(chunks, completedSet, func(delta int64) {
		m.recordTaskSkippedBytes(ctx, delta)
	})
	if err = m.downloadChunksConcurrently(ctx, out, statePath, &cp, completedSet, dek, ref, remaining); err != nil {
		return stagedDownload{}, err
	}
	if err = finalizeStagedFile(ctx, out, partPath, statePath, &cp, ref); err != nil {
		if !m.isCancelled(ctx, err) {
			_ = os.RemoveAll(stageDir)
		}
		return stagedDownload{}, err
	}
	return stagedDownload{stageKey: stageKey, stageDir: stageDir}, nil
}

func stageKeyDigest(storageKey string) string {
	sum := sha256.Sum256([]byte(storageKey))
	return hex.EncodeToString(sum[:16])
}

func loadMatchingStageCheckpoint(statePath, partPath string, ref model.SnapshotBackupRef,
) (stageCheckpoint, bool) {
	raw, err := os.ReadFile(statePath)
	if err != nil {
		return stageCheckpoint{}, false
	}
	var cp stageCheckpoint
	if err = json.Unmarshal(raw, &cp); err != nil {
		return stageCheckpoint{}, false
	}
	if cp.StorageKey != ref.StorageKey ||
		cp.PlainSizeBytes != ref.PlainSizeBytes ||
		cp.PlainSHA256 != ref.PlainSHA256 ||
		cp.ChunkSizeBytes != ref.ChunkSizeBytes ||
		cp.ChunkCount != ref.ChunkCount {
		return stageCheckpoint{}, false
	}
	info, err := os.Stat(partPath)
	if err != nil || !info.Mode().IsRegular() {
		return stageCheckpoint{}, false
	}
	if cp.Ready && info.Size() != ref.PlainSizeBytes {
		return stageCheckpoint{}, false
	}
	if !cp.Ready && info.Size() > ref.PlainSizeBytes {
		return stageCheckpoint{}, false
	}
	return cp, true
}

func openStagePartFile(partPath, statePath string, ref model.SnapshotBackupRef,
	cp *stageCheckpoint, reused bool,
) (*os.File, map[int64]struct{}, error) {
	completed := make(map[int64]struct{}, len(cp.CompletedChunks))
	if reused {
		out, err := os.OpenFile(partPath, os.O_RDWR, 0o600)
		if err != nil {
			return nil, nil, fmt.Errorf("reopen stage file: %w", err)
		}
		for _, idx := range cp.CompletedChunks {
			completed[idx] = struct{}{}
		}
		return out, completed, nil
	}
	out, err := os.OpenFile(partPath, os.O_RDWR|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return nil, nil, fmt.Errorf("create stage file: %w", err)
	}
	*cp = stageCheckpoint{
		StorageKey:      ref.StorageKey,
		PlainSizeBytes:  ref.PlainSizeBytes,
		PlainSHA256:     ref.PlainSHA256,
		ChunkSizeBytes:  ref.ChunkSizeBytes,
		ChunkCount:      ref.ChunkCount,
		CompletedChunks: []int64{},
		Ready:           false,
	}
	if err = writeStageCheckpoint(statePath, *cp); err != nil {
		closeFile(out)
		return nil, nil, err
	}
	return out, completed, nil
}

func selectRemainingChunks(chunks []model.BackupObjectChunk, completed map[int64]struct{},
	onSkipped func(int64),
) []model.BackupObjectChunk {
	remaining := make([]model.BackupObjectChunk, 0, len(chunks))
	for _, chunk := range chunks {
		if _, done := completed[chunk.ChunkIndex]; done {
			onSkipped(chunk.PlainSizeBytes)
			continue
		}
		remaining = append(remaining, chunk)
	}
	return remaining
}

func (m *Manager) downloadChunksConcurrently(ctx context.Context, out *os.File, statePath string,
	cp *stageCheckpoint, completed map[int64]struct{}, dek []byte,
	ref model.SnapshotBackupRef, remaining []model.BackupObjectChunk,
) error {
	if len(remaining) == 0 {
		return nil
	}
	cfg, _ := m.runtimeSnapshot()
	workers := min(max(cfg.Concurrency, 1), len(remaining))
	workCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	jobs := make(chan model.BackupObjectChunk, len(remaining))
	for _, chunk := range remaining {
		jobs <- chunk
	}
	close(jobs)

	var (
		cpMu     sync.Mutex
		errOnce  sync.Once
		firstErr error
		wg       sync.WaitGroup
	)
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for chunk := range jobs {
				if workCtx.Err() != nil {
					return
				}
				written, dlErr := m.downloadChunkWithRetry(workCtx, out, dek, chunk)
				if dlErr != nil {
					errOnce.Do(func() {
						firstErr = dlErr
						cancel()
					})
					return
				}
				cpMu.Lock()
				completed[chunk.ChunkIndex] = struct{}{}
				cp.CompletedChunks = sortedChunkKeys(completed)
				cpErr := writeStageCheckpoint(statePath, *cp)
				doneCount := int64(len(completed))
				cpMu.Unlock()
				if cpErr != nil {
					errOnce.Do(func() {
						firstErr = cpErr
						cancel()
					})
					return
				}
				m.updateTask(func(s *model.BackupTaskState) {
					s.CurrentChunk = doneCount
					s.TotalChunks = ref.ChunkCount
				})
				m.recordTaskDownloadedBytes(workCtx, written)
			}
		}()
	}
	wg.Wait()
	if firstErr != nil {
		return firstErr
	}
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("chunk download interrupted: %w", err)
	}
	return nil
}

func (m *Manager) downloadChunkWithRetry(ctx context.Context, out *os.File, dek []byte,
	chunk model.BackupObjectChunk,
) (int64, error) {
	baseDelay := m.RetryBaseDelay
	if baseDelay <= 0 {
		baseDelay = defaultChunkRetryDelay
	}
	var lastErr error
	for attempt := range chunkDownloadMaxAttempts {
		if err := ctx.Err(); err != nil {
			return 0, fmt.Errorf("download chunk cancelled: %w", err)
		}
		written, err := m.downloadChunkAtOffset(ctx, out, dek, chunk)
		if err == nil {
			return written, nil
		}
		lastErr = err
		if isPermanentDownloadError(err) || attempt+1 >= chunkDownloadMaxAttempts {
			break
		}
		delay := baseDelay << attempt
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return 0, fmt.Errorf("chunk retry cancelled: %w", ctx.Err())
		case <-timer.C:
		}
	}
	return 0, lastErr
}

func (m *Manager) downloadChunkAtOffset(ctx context.Context, out *os.File, dek []byte,
	chunk model.BackupObjectChunk,
) (int64, error) {
	_, remote := m.runtimeSnapshot()
	if remote == nil {
		return 0, fmt.Errorf("fetch chunk %s: %w", chunk.RemoteKey, ErrBackupDisabled)
	}
	rc, _, err := remote.GetObject(ctx, chunk.RemoteKey)
	if err != nil {
		return 0, fmt.Errorf("fetch chunk %s: %w", chunk.RemoteKey, err)
	}
	defer closeFile(rc)
	writer := &offsetWriter{file: out, offset: chunk.PlainOffset}
	written, plainSHA, err := backupcrypto.DecryptChunk(writer,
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

func isPermanentDownloadError(err error) bool {
	return errors.Is(err, context.Canceled) ||
		errors.Is(err, remotestore.ErrNotFound) ||
		errors.Is(err, backupcrypto.ErrKeyMismatch) ||
		errors.Is(err, backupcrypto.ErrInvalidFormat) ||
		errors.Is(err, backupcrypto.ErrAuthFailed) ||
		errors.Is(err, backupcrypto.ErrTrailingBytes) ||
		errors.Is(err, ErrSnapshotCorrupt)
}

func finalizeStagedFile(ctx context.Context, out *os.File, partPath, statePath string,
	cp *stageCheckpoint, ref model.SnapshotBackupRef,
) error {
	if err := out.Sync(); err != nil {
		return fmt.Errorf("sync stage file: %w", err)
	}
	info, err := out.Stat()
	if err != nil {
		return fmt.Errorf("stat stage file: %w", err)
	}
	if info.Size() != ref.PlainSizeBytes {
		return fmt.Errorf("restored size %d != expected %d for %s: %w",
			info.Size(), ref.PlainSizeBytes, ref.StorageKey, ErrSnapshotCorrupt)
	}
	if ref.PlainSHA256 != "" {
		digest, hashErr := hashFileAtPath(ctx, partPath)
		if hashErr != nil {
			return hashErr
		}
		if digest != ref.PlainSHA256 {
			return fmt.Errorf("restored sha256 mismatch for %s: %w", ref.StorageKey, ErrSnapshotCorrupt)
		}
	}
	cp.Ready = true
	return writeStageCheckpoint(statePath, *cp)
}

func hashFileAtPath(ctx context.Context, path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", fmt.Errorf("reopen stage file for hash: %w", err)
	}
	defer closeFile(f)
	h := sha256.New()
	if _, err = io.Copy(h, &ctxReader{ctx: ctx, r: f}); err != nil {
		return "", fmt.Errorf("hash stage file: %w", err)
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func writeStageCheckpoint(statePath string, cp stageCheckpoint) error {
	raw, err := json.Marshal(cp)
	if err != nil {
		return fmt.Errorf("marshal stage checkpoint: %w", err)
	}
	tmp := statePath + ".tmp"
	if err = os.WriteFile(tmp, raw, 0o600); err != nil {
		return fmt.Errorf("write stage checkpoint: %w", err)
	}
	if err = os.Rename(tmp, statePath); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("commit stage checkpoint: %w", err)
	}
	return nil
}

func sortedChunkKeys(m map[int64]struct{}) []int64 {
	keys := make([]int64, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}
