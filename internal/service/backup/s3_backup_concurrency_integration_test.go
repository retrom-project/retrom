//go:build integration

package backup_test

import (
	"bytes"
	"context"
	"errors"
	"io"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/remotestore"
	"retrom/internal/service/backup"
	"retrom/internal/storage"
	"retrom/internal/testsupport"
)

type hookedRemoteStore struct {
	*remotestore.MemoryStore
	hookMu sync.Mutex
	onPut  func(key string) error
	onGet  func(key string) error
	onList func(prefix string) error
	onDel  func(key string) error
}

func newHookedRemoteStore() *hookedRemoteStore {
	return &hookedRemoteStore{MemoryStore: remotestore.NewMemory()}
}

func (h *hookedRemoteStore) setPutHook(fn func(key string) error) {
	h.hookMu.Lock()
	h.onPut = fn
	h.hookMu.Unlock()
}

func (h *hookedRemoteStore) setGetHook(fn func(key string) error) {
	h.hookMu.Lock()
	h.onGet = fn
	h.hookMu.Unlock()
}

func (h *hookedRemoteStore) setListHook(fn func(prefix string) error) {
	h.hookMu.Lock()
	h.onList = fn
	h.hookMu.Unlock()
}

func (h *hookedRemoteStore) setDeleteHook(fn func(key string) error) {
	h.hookMu.Lock()
	h.onDel = fn
	h.hookMu.Unlock()
}

func (h *hookedRemoteStore) PutObject(ctx context.Context, key string, body io.Reader, size int64) (string, error) {
	h.hookMu.Lock()
	fn := h.onPut
	h.hookMu.Unlock()
	if fn != nil {
		if err := fn(key); err != nil {
			return "", err
		}
	}
	return h.MemoryStore.PutObject(ctx, key, body, size)
}

func (h *hookedRemoteStore) GetObject(ctx context.Context, key string) (io.ReadCloser, int64, error) {
	h.hookMu.Lock()
	fn := h.onGet
	h.hookMu.Unlock()
	if fn != nil {
		if err := fn(key); err != nil {
			return nil, 0, err
		}
	}
	return h.MemoryStore.GetObject(ctx, key)
}

func (h *hookedRemoteStore) ListObjects(ctx context.Context, prefix string) ([]remotestore.ObjectInfo, error) {
	items, err := h.MemoryStore.ListObjects(ctx, prefix)
	if err != nil {
		return nil, err
	}
	h.hookMu.Lock()
	fn := h.onList
	h.hookMu.Unlock()
	if fn != nil {
		if hookErr := fn(prefix); hookErr != nil {
			return nil, hookErr
		}
	}
	return items, nil
}

func (h *hookedRemoteStore) DeleteObject(ctx context.Context, key string) error {
	h.hookMu.Lock()
	fn := h.onDel
	h.hookMu.Unlock()
	if fn != nil {
		if err := fn(key); err != nil {
			return err
		}
	}
	return h.MemoryStore.DeleteObject(ctx, key)
}

type recordingLogSink struct {
	mu      sync.Mutex
	records []model.AppLogRecordInput
}

func (s *recordingLogSink) Record(_ context.Context, in model.AppLogRecordInput) {
	s.mu.Lock()
	s.records = append(s.records, in)
	s.mu.Unlock()
}

func (s *recordingLogSink) count() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.records)
}

func TestBackupGCAndCreateSnapshotMutualExclusion(t *testing.T) {
	ctx := t.Context()
	repo := testsupport.Database(t)
	store, err := storage.Open(t.TempDir())
	mustNoErr(t, err)
	t.Cleanup(func() { _ = store.Close() })

	var clockMu sync.Mutex
	now := time.UnixMilli(1700000000000)
	nowFn := func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		return now
	}
	advanceDays := func(days int) {
		clockMu.Lock()
		now = now.Add(time.Duration(days) * 24 * time.Hour)
		clockMu.Unlock()
	}

	seeded := seedLibrary(t, repo, store, nowFn())
	remote := newHookedRemoteStore()
	cfg := testBackupConfig(64 * 1024)
	cfg.SnapshotIntervalDays = 1
	cfg.GCGraceDays = 0

	logs := &recordingLogSink{}
	mgr := backup.NewManager(cfg, repo, store, remote, nowFn)
	mgr.BaseCtx = ctx
	mgr.Logs = logs
	t.Cleanup(mgr.Wait)

	// Initial sync uploads objects and creates snapshot 1.
	mustNoErr(t, mgr.RunSyncCycle(ctx))
	snapsBefore, err := mgr.ListSnapshots(ctx, true)
	mustNoErr(t, err)
	if len(snapsBefore) != 1 {
		t.Fatalf("expected 1 initial snapshot, got %d", len(snapsBefore))
	}

	// Direction A: GC running blocks manual CreateSnapshot, concurrent GC, StartRestore, config edits,
	// and causes RunSyncCycle auto-snapshot to skip quietly without errors.
	assertGCBlocksConcurrentOpsAndAutoSnapshot(t, mgr, remote, logs, snapsBefore[0].SnapshotID, advanceDays)

	// Direction B: CreateSnapshot running blocks RunGC(false/true) so newly referenced chunks are never deleted.
	assertSnapshotBlocksConcurrentGCAndPreservesChunks(t, mgr, repo, remote, seeded)
}

func assertGCBlocksConcurrentOpsAndAutoSnapshot(t *testing.T, mgr *backup.Manager,
	remote *hookedRemoteStore, logs *recordingLogSink, existingSnapID string, advanceDays func(int),
) {
	t.Helper()
	ctx := t.Context()
	// Advance clock so maybeCreateAutoSnapshot would normally want to run during RunSyncCycle.
	advanceDays(2)

	enteredGC := make(chan struct{})
	releaseGC := make(chan struct{})
	var once sync.Once
	remote.setGetHook(func(key string) error {
		if strings.Contains(key, "/snapshots/") {
			once.Do(func() { close(enteredGC) })
			<-releaseGC
		}
		return nil
	})

	gcDone := make(chan error, 1)
	go func() {
		_, gcErr := mgr.RunGC(ctx, false)
		gcDone <- gcErr
	}()
	<-enteredGC

	if _, err := mgr.CreateSnapshot(ctx); !errors.Is(err, backup.ErrBackupBusy) {
		t.Fatalf("expected ErrBackupBusy for concurrent CreateSnapshot during GC, got %v", err)
	}
	if _, err := mgr.RunGC(ctx, true); !errors.Is(err, backup.ErrBackupBusy) {
		t.Fatalf("expected ErrBackupBusy for concurrent dry-run GC, got %v", err)
	}
	if _, err := mgr.RunGC(ctx, false); !errors.Is(err, backup.ErrBackupBusy) {
		t.Fatalf("expected ErrBackupBusy for concurrent execute GC, got %v", err)
	}
	if err := mgr.StartRestore(ctx, uuid.NewString(), existingSnapID, "", true); !errors.Is(err, backup.ErrBackupBusy) {
		t.Fatalf("expected ErrBackupBusy for StartRestore during GC, got %v", err)
	}
	if _, err := mgr.SaveBackupSettings(ctx, uuid.NewString(), model.BackupSettingsInput{
		ChunkSizeMiB: 16, SyncIntervalSeconds: 300, Concurrency: 1,
		SnapshotIntervalDays: 1, SnapshotKeep: 2, GCGraceDays: 0,
	}); !errors.Is(err, backup.ErrBackupBusy) {
		t.Fatalf("expected ErrBackupBusy for SaveBackupSettings during GC, got %v", err)
	}

	// Background sync cycle must skip auto-snapshot cleanly instead of racing or recording an error log.
	mustNoErr(t, mgr.RunSyncCycle(ctx))
	stDuring, err := mgr.Status(ctx)
	mustNoErr(t, err)
	if stDuring.LastSyncError != "" || logs.count() != 0 {
		t.Fatalf("expected no sync error or log during GC, lastSyncError=%q logs=%d",
			stDuring.LastSyncError, logs.count())
	}

	remote.setGetHook(nil)
	close(releaseGC)
	mustNoErr(t, <-gcDone)
}

func assertSnapshotBlocksConcurrentGCAndPreservesChunks(t *testing.T, mgr *backup.Manager,
	repo *persistence.Repository, remote *hookedRemoteStore, seeded seededLibrary,
) {
	t.Helper()
	ctx := t.Context()

	// Remove previous snapshots so game1 chunks are ONLY referenced by the in-flight snapshot.
	existingSnaps, err := mgr.ListSnapshots(ctx, true)
	mustNoErr(t, err)
	for _, s := range existingSnaps {
		mustNoErr(t, remote.DeleteObject(ctx, s.ObjectKey))
	}

	enteredSnap := make(chan struct{})
	releaseSnap := make(chan struct{})
	var once sync.Once
	remote.setPutHook(func(key string) error {
		if strings.Contains(key, "/snapshots/") {
			once.Do(func() { close(enteredSnap) })
			<-releaseSnap
		}
		return nil
	})

	type snapRes struct {
		meta model.BackupSnapshotMeta
		err  error
	}
	snapDone := make(chan snapRes, 1)
	go func() {
		meta, snapErr := mgr.CreateSnapshot(ctx)
		snapDone <- snapRes{meta: meta, err: snapErr}
	}()
	<-enteredSnap

	// Soft-delete game1 and mark its backup object deleted while CreateSnapshot is mid-upload (GCGraceDays=0).
	nowMs := time.UnixMilli(1700000000000).Add(48 * time.Hour).UnixMilli()
	mustNoErr(t, repo.Execute(ctx, `UPDATE game_tab SET status='deleted',version=version+1,updated_at_ms=$2 WHERE id=$1`,
		seeded.game1ID, nowMs))
	mustNoErr(t, repo.MarkBackupObjectDeleted(ctx, seeded.game1Key, nowMs))

	if _, gcErr := mgr.RunGC(ctx, false); !errors.Is(gcErr, backup.ErrBackupBusy) {
		t.Fatalf("expected ErrBackupBusy for RunGC(false) during CreateSnapshot, got %v", gcErr)
	}
	if _, gcErr := mgr.RunGC(ctx, true); !errors.Is(gcErr, backup.ErrBackupBusy) {
		t.Fatalf("expected ErrBackupBusy for RunGC(true) during CreateSnapshot, got %v", gcErr)
	}
	if _, dupErr := mgr.CreateSnapshot(ctx); !errors.Is(dupErr, backup.ErrBackupBusy) {
		t.Fatalf("expected ErrBackupBusy for concurrent CreateSnapshot, got %v", dupErr)
	}

	remote.setPutHook(nil)
	close(releaseSnap)
	res := <-snapDone
	mustNoErr(t, res.err)

	// After CreateSnapshot finishes, RunGC must see the new snapshot and preserve game1's chunks.
	gcRes, err := mgr.RunGC(ctx, false)
	mustNoErr(t, err)
	if gcRes.DeletedObjects != 0 || gcRes.DeletedChunks != 0 {
		t.Fatalf("expected new snapshot to protect deleted game1 chunks, got %+v", gcRes)
	}

	// Verify the new snapshot restores game1 intact with exact bytes.
	dstRepo := testsupport.Database(t)
	dstStore, err := storage.Open(t.TempDir())
	mustNoErr(t, err)
	t.Cleanup(func() { _ = dstStore.Close() })
	dstMgr := backup.NewManager(testBackupConfig(64*1024), dstRepo, dstStore, remote,
		func() time.Time { return time.UnixMilli(nowMs) })
	dstMgr.BaseCtx = ctx
	t.Cleanup(dstMgr.Wait)

	state, err := dstMgr.RunRestoreSync(ctx, uuid.NewString(), res.meta.SnapshotID, false)
	mustNoErr(t, err)
	if state.Status != model.BackupTaskStateCompleted || state.FailedItems != 0 {
		t.Fatalf("expected clean restore of snapshot after GC, got %+v", state)
	}
	restoredFile, err := dstStore.Read(seeded.game1Key)
	mustNoErr(t, err)
	defer func() { _ = restoredFile.Close() }()
	gotBytes, err := io.ReadAll(restoredFile)
	mustNoErr(t, err)
	if !bytes.Equal(gotBytes, seeded.rom1Bytes) {
		t.Fatalf("restored game1 bytes corrupted: got %d bytes, want %d", len(gotBytes), len(seeded.rom1Bytes))
	}
}

func TestBackupGCGuardsRevivedOrOwnedCandidate(t *testing.T) {
	ctx := t.Context()
	repo := testsupport.Database(t)
	store, err := storage.Open(t.TempDir())
	mustNoErr(t, err)
	t.Cleanup(func() { _ = store.Close() })

	baseNow := time.UnixMilli(1700000000000)
	now := baseNow
	seeded := seedLibrary(t, repo, store, now)
	remote := newHookedRemoteStore()
	cfg := testBackupConfig(64 * 1024)
	cfg.SnapshotIntervalDays = 0 // no snapshots in S3
	cfg.GCGraceDays = 1

	mgr := backup.NewManager(cfg, repo, store, remote, func() time.Time { return now })
	mgr.BaseCtx = ctx
	t.Cleanup(mgr.Wait)

	mustNoErr(t, mgr.RunSyncCycle(ctx))
	// Soft-delete game2 and mark backup_object_tab deleted past grace period.
	delAt := baseNow.UnixMilli()
	mustNoErr(t, repo.Execute(ctx, `UPDATE game_tab SET status='deleted',version=version+1,updated_at_ms=$2 WHERE id=$1`,
		seeded.game2ID, delAt))
	mustNoErr(t, repo.MarkBackupObjectDeleted(ctx, seeded.game2Key, delAt))
	now = baseNow.Add(48 * time.Hour)

	objBefore, err := repo.GetBackupObject(ctx, seeded.game2Key)
	mustNoErr(t, err)
	chunksBefore, err := repo.ListBackupObjectChunks(ctx, seeded.game2Key)
	mustNoErr(t, err)
	if len(chunksBefore) == 0 {
		t.Fatal("expected uploaded chunks for game2")
	}

	// Simulate game2 becoming actively owned again just before GC sweeps candidates.
	remote.setListHook(func(_ string) error {
		return repo.Execute(ctx,
			`UPDATE game_tab SET status='published',version=version+1,updated_at_ms=$2 WHERE id=$1`,
			seeded.game2ID, now.UnixMilli())
	})
	gcRes, err := mgr.RunGC(ctx, false)
	remote.setListHook(nil)
	mustNoErr(t, err)
	if gcRes.CandidateObjects != 0 || gcRes.DeletedObjects != 0 || gcRes.DeletedChunks != 0 {
		t.Fatalf("expected GC to skip actively owned candidate, got %+v", gcRes)
	}
	for _, ch := range chunksBefore {
		if _, headErr := remote.HeadObject(ctx, ch.RemoteKey); headErr != nil {
			t.Fatalf("expected chunk %s to remain intact on S3: %v", ch.RemoteKey, headErr)
		}
	}

	// Conditional DB guard must refuse to delete a revived or mismatched row.
	mustNoErr(t, repo.MarkBackupObjectSynced(ctx, seeded.game2Key, objBefore.ChunkCount, now.UnixMilli()))
	deleted, err := repo.DeleteBackupObjectAndChunks(ctx, seeded.game2Key, objBefore.RemotePrefix, now.UnixMilli())
	mustNoErr(t, err)
	if deleted {
		t.Fatal("expected DeleteBackupObjectAndChunks to skip non-deleted synced row")
	}
	chunksAfter, err := repo.ListBackupObjectChunks(ctx, seeded.game2Key)
	mustNoErr(t, err)
	if len(chunksAfter) != len(chunksBefore) {
		t.Fatalf("expected chunk metadata untouched after guarded delete, got %d want %d",
			len(chunksAfter), len(chunksBefore))
	}

	// Mid-page revival: two candidates loaded in one GC page; deleting candidate 1 revives candidate 2's row.
	assertMidPageRevivalSkipsSecondCandidate(t, mgr, repo, remote, seeded, baseNow, now)
}

func assertMidPageRevivalSkipsSecondCandidate(t *testing.T, mgr *backup.Manager,
	repo *persistence.Repository, remote *hookedRemoteStore, seeded seededLibrary,
	baseNow, now time.Time,
) {
	t.Helper()
	ctx := t.Context()
	delAt := baseNow.UnixMilli()
	// Ensure game2 (games/...) and bios (bios/...) are both deleted candidates; bios sorts before games.
	mustNoErr(t, repo.Execute(ctx, `UPDATE bios_file_tab SET status='deleted',active_slot=NULL,updated_at_ms=$2 WHERE id=$1`,
		seeded.biosID, delAt))
	mustNoErr(t, repo.MarkBackupObjectDeleted(ctx, seeded.biosKey, delAt))
	mustNoErr(t, repo.Execute(ctx, `UPDATE game_tab SET status='deleted',version=version+1,updated_at_ms=$2 WHERE id=$1`,
		seeded.game2ID, delAt))
	mustNoErr(t, repo.MarkBackupObjectDeleted(ctx, seeded.game2Key, delAt))

	game2Obj, err := repo.GetBackupObject(ctx, seeded.game2Key)
	mustNoErr(t, err)
	game2Chunks, err := repo.ListBackupObjectChunks(ctx, seeded.game2Key)
	mustNoErr(t, err)

	var revivedOnce sync.Once
	remote.setDeleteHook(func(_ string) error {
		var reviveErr error
		revivedOnce.Do(func() {
			reviveErr = repo.MarkBackupObjectSynced(ctx, seeded.game2Key, game2Obj.ChunkCount, now.UnixMilli())
		})
		return reviveErr
	})
	gcRes, err := mgr.RunGC(ctx, false)
	remote.setDeleteHook(nil)
	mustNoErr(t, err)
	if gcRes.DeletedObjects != 1 {
		t.Fatalf("expected only bios deleted and revived game2 skipped, got %+v", gcRes)
	}
	for _, ch := range game2Chunks {
		if _, headErr := remote.HeadObject(ctx, ch.RemoteKey); headErr != nil {
			t.Fatalf("expected mid-page revived game2 chunk %s intact on S3: %v", ch.RemoteKey, headErr)
		}
	}
	afterGame2, err := repo.GetBackupObject(ctx, seeded.game2Key)
	mustNoErr(t, err)
	if afterGame2.Status != model.BackupStatusSynced {
		t.Fatalf("expected mid-page revived game2 row intact as synced, got %+v", afterGame2)
	}
}

func TestBackupStartRestorePrepareBlocksConcurrentGCAndSnapshot(t *testing.T) {
	ctx := t.Context()
	srcRepo := testsupport.Database(t)
	srcStore, err := storage.Open(t.TempDir())
	mustNoErr(t, err)
	t.Cleanup(func() { _ = srcStore.Close() })

	now := time.UnixMilli(1700000000000)
	nowFn := func() time.Time { return now }
	seedLibrary(t, srcRepo, srcStore, now)
	remote := newHookedRemoteStore()
	srcMgr := backup.NewManager(testBackupConfig(64*1024), srcRepo, srcStore, remote, nowFn)
	srcMgr.BaseCtx = ctx
	t.Cleanup(srcMgr.Wait)
	mustNoErr(t, srcMgr.RunSyncCycle(ctx))
	snap, err := srcMgr.CreateSnapshot(ctx)
	mustNoErr(t, err)

	dstRepo := testsupport.Database(t)
	dstStore, err := storage.Open(t.TempDir())
	mustNoErr(t, err)
	t.Cleanup(func() { _ = dstStore.Close() })
	dstMgr := backup.NewManager(testBackupConfig(64*1024), dstRepo, dstStore, remote, nowFn)
	dstMgr.BaseCtx = ctx
	t.Cleanup(dstMgr.Wait)

	enteredPrepare := make(chan struct{})
	releasePrepare := make(chan struct{})
	var once sync.Once
	remote.setGetHook(func(key string) error {
		if strings.Contains(key, "/snapshots/") {
			once.Do(func() { close(enteredPrepare) })
			<-releasePrepare
		}
		return nil
	})

	startDone := make(chan error, 1)
	go func() {
		startDone <- dstMgr.StartRestore(ctx, uuid.NewString(), snap.SnapshotID, "", true)
	}()
	<-enteredPrepare

	if _, err = dstMgr.RunGC(ctx, false); !errors.Is(err, backup.ErrBackupBusy) {
		t.Fatalf("expected ErrBackupBusy for GC during restore prepare, got %v", err)
	}
	if _, err = dstMgr.CreateSnapshot(ctx); !errors.Is(err, backup.ErrBackupBusy) {
		t.Fatalf("expected ErrBackupBusy for CreateSnapshot during restore prepare, got %v", err)
	}
	if err = dstMgr.StartRestore(ctx, uuid.NewString(), snap.SnapshotID, "", true); !errors.Is(err, backup.ErrBackupBusy) {
		t.Fatalf("expected ErrBackupBusy for duplicate StartRestore during prepare, got %v", err)
	}
	if err = dstMgr.DismissTask(ctx); !errors.Is(err, backup.ErrBackupBusy) {
		t.Fatalf("expected ErrBackupBusy for DismissTask during restore prepare, got %v", err)
	}

	remote.setGetHook(nil)
	close(releasePrepare)
	mustNoErr(t, <-startDone)
	dstMgr.Wait()
	st, err := dstMgr.Status(ctx)
	mustNoErr(t, err)
	if st.Task.Status != model.BackupTaskStateCompleted || st.Task.FailedItems != 0 {
		t.Fatalf("expected completed restore after prepare unblocked, got %+v", st.Task)
	}
}
