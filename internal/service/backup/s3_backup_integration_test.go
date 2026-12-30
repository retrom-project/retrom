//go:build integration

package backup_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"retrom/internal/format/backupcrypto"
	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/remotestore"
	"retrom/internal/service/backup"
	"retrom/internal/storage"
	"retrom/internal/testsupport"
)

func testBackupConfig(chunkBytes int64) model.BackupConfig {
	master, err := backupcrypto.ParseMasterKey("00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff")
	if err != nil {
		panic(err)
	}
	return model.BackupConfig{
		Enabled: true, S3Configured: true, SyncEnabled: true,
		Endpoint: "http://127.0.0.1:9000", Region: "auto",
		Bucket: "retrom-test", AccessKeyID: "ak", SecretAccessKey: "sk",
		Prefix: "retrom", ForcePathStyle: true, MasterKey: master, KeyID: backupcrypto.KeyID(master),
		ChunkSizeBytes: chunkBytes, SyncInterval: 5 * time.Minute, Concurrency: 2,
		SnapshotIntervalDays: 7, SnapshotKeep: 2, GCGraceDays: 30,
	}
}

type seededLibrary struct {
	dirID        string
	tagID        string
	biosID       string
	biosKey      string
	game1ID      string
	game1FileID  string
	game1Key     string
	game1Members []model.GameFileMember
	game1Media   string
	game1Trans   string
	game2ID      string
	game2Key     string
	rom1Bytes    []byte
	rom2Bytes    []byte
	mediaBytes   []byte
	transBytes   []byte
	biosBytes    []byte
}

func seedLibrary(t *testing.T, repo *persistence.Repository, store *storage.Store, now time.Time) seededLibrary {
	t.Helper()
	adminID := uuid.NewString()
	nowMs := now.UnixMilli()
	s := seededLibrary{
		dirID: uuid.NewString(), tagID: uuid.NewString(), biosID: uuid.NewString(),
		game1ID: uuid.NewString(), game2ID: uuid.NewString(),
		rom2Bytes:  bytes.Repeat([]byte("ROM-TWO-PAYLOAD-"), 5000),
		mediaBytes: []byte("PNG-COVER-BYTES-12345"),
		transBytes: []byte(`{"entries":[{"src":"hi","dst":"你好"}]}`),
		biosBytes:  bytes.Repeat([]byte("BIOS-DATA-"), 1024),
	}
	seedCatalogAndBIOS(t, repo, store, &s, adminID, nowMs)
	seedGamesAndAttachments(t, repo, store, &s, adminID, nowMs)
	return s
}

func seedCatalogAndBIOS(t *testing.T, repo *persistence.Repository, store *storage.Store,
	s *seededLibrary, adminID string, nowMs int64,
) {
	t.Helper()
	ctx := t.Context()
	if _, err := repo.RestoreDirectory(ctx, model.SnapshotDirectory{
		ID: s.dirID, PlatformID: "nes", Name: "NES", Slug: "nes",
		DefaultCoreID: "fceumm", Enabled: true, Version: 1,
		CreatedAtMs: nowMs, UpdatedAtMs: nowMs, Cores: []string{"fceumm", "nestopia"},
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := repo.RestoreTag(ctx, model.SnapshotTag{
		ID: s.tagID, Name: "Action", NameKey: "action", Version: 1, CreatedAtMs: nowMs, UpdatedAtMs: nowMs,
	}, adminID); err != nil {
		t.Fatal(err)
	}
	biosFile := mustWriteManaged(t, store, "bios", s.biosID, s.biosBytes)
	s.biosKey = biosFile.Key
	if err := repo.Execute(ctx, `INSERT INTO bios_file_tab (
 id,requirement_key,original_filename,storage_key,size_bytes,sha256,status,created_at_ms,updated_at_ms,active_slot
) VALUES ($1,'nes.disksys','disksys.rom',$2,$3,$4,'active',$5,$5,1)`,
		s.biosID, biosFile.Key, biosFile.Size, biosFile.SHA256, nowMs); err != nil {
		t.Fatal(err)
	}
}

func buildSeedProjectPackage(t *testing.T, store *storage.Store, gameID string,
) (model.GameFile, []byte) {
	t.Helper()
	ctx := t.Context()
	opID := uuid.NewString()
	entries := map[string][]byte{
		"assets/title.png":  bytes.Repeat([]byte("PNG-DATA"), 128),
		"data/main.bin":     bytes.Repeat([]byte("ROM-ONE-PAYLOAD-"), 45000),
		"scripts/init.json": []byte(`{"entry":"data/main.bin","version":1}`),
	}
	contentFiles := make([]model.ContentFile, 0, len(entries))
	for name, payload := range entries {
		staged, err := store.Stage(ctx, opID, bytes.NewReader(payload))
		mustNoErr(t, err)
		contentFiles = append(contentFiles, model.ContentFile{
			LogicalKey: name, SizeBytes: staged.Size, SHA256: staged.SHA256, StorageKey: staged.Key,
		})
	}
	packed, err := store.BuildPackage(ctx, gameID, contentFiles)
	mustNoErr(t, err)
	f, err := store.Read(packed.StorageKey)
	mustNoErr(t, err)
	raw, err := io.ReadAll(f)
	_ = f.Close()
	mustNoErr(t, err)
	return packed, raw
}

func seedGamesAndAttachments(t *testing.T, repo *persistence.Repository, store *storage.Store,
	s *seededLibrary, adminID string, nowMs int64,
) {
	t.Helper()
	ctx := t.Context()
	packed, packedBytes := buildSeedProjectPackage(t, store, s.game1ID)
	s.rom1Bytes = packedBytes
	s.game1FileID = packed.ID
	s.game1Key = packed.StorageKey
	s.game1Members = packed.Members

	g1File := storage.File{Key: packed.StorageKey, Size: packed.SizeBytes, SHA256: packed.SHA256}
	g1Media := mustWriteManaged(t, store, "games", s.game1ID, s.mediaBytes)
	g1Trans := mustWriteManaged(t, store, "games", s.game1ID, s.transBytes)
	g2File := mustWriteManaged(t, store, "games", s.game2ID, s.rom2Bytes)
	s.game1Media, s.game1Trans, s.game2Key = g1Media.Key, g1Trans.Key, g2File.Key

	insertSeedGame(t, repo, s.dirID, s.game1ID, "Chrono Adventure", g1File, packed.ID, "project_package", nowMs)
	insertSeedGame(t, repo, s.dirID, s.game2ID, "Star Runner", g2File, uuid.NewString(), "primary", nowMs)

	for _, member := range packed.Members {
		mustNoErr(t, repo.Execute(ctx, `INSERT INTO game_file_member_tab
 (game_file_id,logical_path,data_offset,size_bytes,sha256,media_type) VALUES ($1,$2,$3,$4,$5,$6)`,
			packed.ID, member.LogicalPath, member.DataOffset, member.SizeBytes, member.SHA256, member.MediaType))
	}
	for _, stmt := range []struct {
		sql  string
		args []any
	}{
		{
			`INSERT INTO game_media_tab (id,game_id,kind,ordinal,storage_key,media_type,width_px,height_px,
 size_bytes,sha256,status,created_at_ms,updated_at_ms,active_slot)
 VALUES ($1,$2,'cover',0,$3,'image/png',320,240,$4,$5,'active',$6,$6,1)`,
			[]any{uuid.NewString(), s.game1ID, g1Media.Key, g1Media.Size, g1Media.SHA256, nowMs},
		},
		{
			`INSERT INTO game_tag_tab (game_id,tag_id,assigned_by_user_id,created_at_ms) VALUES ($1,$2,$3,$4)`,
			[]any{s.game1ID, s.tagID, adminID, nowMs},
		},
		{
			`INSERT INTO game_translation_tab (id,game_id,core_id,engine,name,language,storage_key,size_bytes,sha256,
 total_entries,translated_entries,total_speakers,translated_speakers,warning_count,
 status,enabled_slot,version,created_by_user_id,created_at_ms,updated_at_ms)
 VALUES ($1,$2,'rpg','rpgmaker','zh-patch','zh-CN',$3,$4,$5,10,10,2,2,0,'active',1,1,$6,$7,$7)`,
			[]any{uuid.NewString(), s.game1ID, g1Trans.Key, g1Trans.Size, g1Trans.SHA256, adminID, nowMs},
		},
	} {
		if err := repo.Execute(ctx, stmt.sql, stmt.args...); err != nil {
			t.Fatal(err)
		}
	}
}

func insertSeedGame(t *testing.T, repo *persistence.Repository, dirID, id, title string,
	f storage.File, fileID, role string, nowMs int64,
) {
	t.Helper()
	var pkgSlot any
	if role == "project_package" {
		pkgSlot = int16(1)
	}
	if err := repo.Execute(t.Context(), `INSERT INTO game_tab (
 id,platform_instance_id,title,title_initial,description,developer,publisher,genre,players,
 release_year,content_hash,runtime_config_json,source,status,version,created_at_ms,updated_at_ms,
 deleted_at_ms,title_sort_name,title_sort_key,title_order_version
) VALUES ($1,$2,$3,'T','desc','dev','pub','RPG','1',1995,$4,'{"kind":"rom"}'::jsonb,
 'scan','published',1,$5,$5,NULL,'',$6,1)`,
		id, dirID, title, "hash-"+id, nowMs, "T|"+title); err != nil {
		t.Fatal(err)
	}
	if err := repo.Execute(t.Context(), `INSERT INTO game_file_tab (
 id,game_id,logical_key,role,storage_key,size_bytes,sha256,status,created_at_ms,updated_at_ms,
 active_slot,package_slot,ext_info
) VALUES ($1,$2,'game.bin',$3,$4,$5,$6,'active',$7,$7,1,$8,'{}'::jsonb)`,
		fileID, id, role, f.Key, f.Size, f.SHA256, nowMs, pkgSlot); err != nil {
		t.Fatal(err)
	}
}

func mustWriteManaged(t *testing.T, store *storage.Store, kind, ownerID string, data []byte) storage.File {
	t.Helper()
	f, err := store.Write(t.Context(), kind, ownerID, bytes.NewReader(data), storage.MaximumFileSize)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func TestS3BackupChunkResumeAutoSnapshotGCAndRestoreEndToEnd(t *testing.T) {
	srcRepo := testsupport.Database(t)
	srcStore, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = srcStore.Close() }()

	currentTime := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	nowFn := func() time.Time { return currentTime }
	seeded := seedLibrary(t, srcRepo, srcStore, currentTime)
	remote := remotestore.NewMemory()
	cfg := testBackupConfig(256 * 1024)
	mgr := backup.NewManager(cfg, srcRepo, srcStore, remote, nowFn)

	baselineSnap := assertChunkResumeAndAutoSnapshot(t, mgr, srcRepo, remote, seeded, &currentTime)
	assertEmptyRestoreAndIdempotency(t, cfg, remote, nowFn, seeded, baselineSnap)
	assertGCProtectionAndCorruptionAbort(t, mgr, srcRepo, remote, seeded, &currentTime)
}

func mustNoErr(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func assertChunkResumeAndAutoSnapshot(t *testing.T, mgr *backup.Manager, repo *persistence.Repository,
	remote *remotestore.MemoryStore, seeded seededLibrary, currentTime *time.Time,
) model.BackupSnapshotMeta {
	t.Helper()
	ctx := t.Context()
	var injected atomic.Bool
	remote.PutHook = func(key string) error {
		if strings.HasSuffix(key, "/00002") && injected.CompareAndSwap(false, true) {
			return errors.New("simulated network drop on chunk 2")
		}
		return nil
	}
	mustNoErr(t, mgr.RunSyncCycle(ctx))
	obj1, err := repo.GetBackupObject(ctx, seeded.game1Key)
	mustNoErr(t, err)
	if obj1.Status != model.BackupStatusFailed || obj1.UploadedChunks != 2 || obj1.ChunkCount != 3 {
		t.Fatalf("expected partial upload (2/3 failed), got %+v", obj1)
	}
	snaps, err := mgr.ListSnapshots(ctx, true)
	mustNoErr(t, err)
	if len(snaps) != 0 {
		t.Fatalf("expected 0 snapshots while failed file exists, got %d", len(snaps))
	}
	return assertResumedBaselineAndNoopAutoSnapshot(t, mgr, repo, remote, seeded, currentTime)
}

func assertResumedBaselineAndNoopAutoSnapshot(t *testing.T, mgr *backup.Manager, repo *persistence.Repository,
	remote *remotestore.MemoryStore, seeded seededLibrary, currentTime *time.Time,
) model.BackupSnapshotMeta {
	t.Helper()
	ctx := t.Context()
	remote.PutHook = nil
	_, err := mgr.TriggerSync(ctx, true)
	mustNoErr(t, err)
	mustNoErr(t, mgr.RunSyncCycle(ctx))
	obj1, err := repo.GetBackupObject(ctx, seeded.game1Key)
	mustNoErr(t, err)
	if obj1.Status != model.BackupStatusSynced || obj1.UploadedChunks != 3 {
		t.Fatalf("expected synced after resume, got %+v", obj1)
	}
	snaps, err := mgr.ListSnapshots(ctx, true)
	mustNoErr(t, err)
	if len(snaps) != 1 {
		t.Fatalf("expected 1 baseline snapshot, got %d", len(snaps))
	}
	*currentTime = currentTime.Add(8 * 24 * time.Hour)
	mustNoErr(t, mgr.RunSyncCycle(ctx))
	snaps, err = mgr.ListSnapshots(ctx, true)
	mustNoErr(t, err)
	if len(snaps) != 1 {
		t.Fatalf("expected still 1 snapshot when unchanged, got %d", len(snaps))
	}
	return snaps[0]
}

func assertEmptyRestoreAndIdempotency(t *testing.T, cfg model.BackupConfig, remote *remotestore.MemoryStore,
	nowFn func() time.Time, seeded seededLibrary, snap model.BackupSnapshotMeta,
) {
	t.Helper()
	ctx := t.Context()
	dstRepo := testsupport.Database(t)
	dstStore, err := storage.Open(t.TempDir())
	mustNoErr(t, err)
	defer func() { _ = dstStore.Close() }()
	dstMgr := backup.NewManager(cfg, dstRepo, dstStore, remote, nowFn)

	preview, err := dstMgr.PreviewRestoreFromS3(ctx, snap.SnapshotID)
	mustNoErr(t, err)
	if !preview.KeyMatches || preview.Counts.Games != 2 || preview.Counts.BIOS != 1 ||
		preview.ExistingGames != 0 || !preview.SufficientDiskSpace {
		t.Fatalf("unexpected restore preview: %+v", preview)
	}
	adminID := uuid.NewString()
	taskState, err := dstMgr.RunRestoreSync(ctx, adminID, snap.SnapshotID, true)
	mustNoErr(t, err)
	if taskState.Status != model.BackupTaskStateCompleted || taskState.FailedItems != 0 {
		t.Fatalf("restore failed: state=%+v", taskState)
	}
	assertSnapshotOmitsPackageMembers(t, cfg, remote, snap)
	assertRestoredBytesAndIdempotency(t, dstMgr, dstRepo, dstStore, adminID, seeded, snap)
}

func assertSnapshotOmitsPackageMembers(t *testing.T, cfg model.BackupConfig,
	remote *remotestore.MemoryStore, snap model.BackupSnapshotMeta,
) {
	t.Helper()
	rc, _, err := remote.GetObject(t.Context(), snap.ObjectKey)
	mustNoErr(t, err)
	defer func() { _ = rc.Close() }()
	reader, err := backupcrypto.OpenSnapshotReader(rc, cfg.MasterKey)
	mustNoErr(t, err)
	defer func() { _ = reader.Close() }()
	for {
		kind, _, nextErr := reader.Next()
		if errors.Is(nextErr, io.EOF) {
			return
		}
		mustNoErr(t, nextErr)
		if kind == "game_members" {
			t.Fatal("snapshot unexpectedly contained game_members record")
		}
	}
}

func assertRestoredBytesAndIdempotency(t *testing.T, dstMgr *backup.Manager, dstRepo *persistence.Repository,
	dstStore *storage.Store, adminID string, seeded seededLibrary, snap model.BackupSnapshotMeta,
) {
	t.Helper()
	ctx := t.Context()
	f1, err := dstStore.Read(seeded.game1Key)
	mustNoErr(t, err)
	gotRom1, _ := io.ReadAll(f1)
	_ = f1.Close()
	if !bytes.Equal(gotRom1, seeded.rom1Bytes) {
		t.Fatalf("restored rom1 mismatch: got %d bytes want %d", len(gotRom1), len(seeded.rom1Bytes))
	}
	gotMembers, err := dstRepo.PackageMembers(ctx, seeded.game1FileID, "", 100)
	mustNoErr(t, err)
	if !slices.Equal(gotMembers, seeded.game1Members) {
		t.Fatalf("restored package members mismatch:\ngot:  %+v\nwant: %+v", gotMembers, seeded.game1Members)
	}
	dstSummary, err := dstRepo.BackupStatusSummary(ctx)
	mustNoErr(t, err)
	if dstSummary.Synced.Count != 5 || dstSummary.Pending.Count != 0 {
		t.Fatalf("unexpected dst backup summary: %+v", dstSummary)
	}
	taskState2, err := dstMgr.RunRestoreSync(ctx, adminID, snap.SnapshotID, true)
	mustNoErr(t, err)
	if taskState2.SkippedItems != 5 || taskState2.CompletedItems != 0 {
		t.Fatalf("expected full idempotent skip on second restore: %+v", taskState2)
	}
}

func assertGCProtectionAndCorruptionAbort(t *testing.T, mgr *backup.Manager, repo *persistence.Repository,
	remote *remotestore.MemoryStore, seeded seededLibrary, currentTime *time.Time,
) {
	t.Helper()
	ctx := t.Context()
	if err := repo.Execute(ctx, `UPDATE game_tab SET status='deleted',version=version+1,updated_at_ms=$2 WHERE id=$1`,
		seeded.game2ID, currentTime.UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if err := mgr.RunSyncCycle(ctx); err != nil {
		t.Fatal(err)
	}
	*currentTime = currentTime.Add(40 * 24 * time.Hour)
	if gcProtected, err := mgr.RunGC(ctx, false); err != nil || gcProtected.DeletedObjects != 0 {
		t.Fatalf("expected GC to protect game2 referenced by retained snapshot: %+v err=%v", gcProtected, err)
	}
	if _, err := mgr.CreateSnapshot(ctx); err != nil {
		t.Fatal(err)
	}
	if gcDry, err := mgr.RunGC(ctx, true); err != nil || gcDry.CandidateObjects != 1 || gcDry.DeletedObjects != 0 {
		t.Fatalf("expected 1 GC dry-run candidate: %+v err=%v", gcDry, err)
	}
	if gcExec, err := mgr.RunGC(ctx, false); err != nil || gcExec.DeletedObjects != 1 || gcExec.DeletedChunks != 1 {
		t.Fatalf("expected 1 GC deleted object: %+v err=%v", gcExec, err)
	}
	snapsNow, err := mgr.ListSnapshots(ctx, true)
	if err != nil || len(snapsNow) == 0 {
		t.Fatal(err)
	}
	remote.Corrupt(snapsNow[0].ObjectKey)
	if _, err = mgr.RunGC(ctx, true); !errors.Is(err, backup.ErrGCAborted) {
		t.Fatalf("expected ErrGCAborted on corrupted retained snapshot, got %v", err)
	}
}

func TestS3RestoreToleranceAndLocalRepairWorkflow(t *testing.T) {
	ctx := t.Context()
	srcRepo := testsupport.Database(t)
	srcStore, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = srcStore.Close() }()

	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	nowFn := func() time.Time { return now }
	seeded := seedLibrary(t, srcRepo, srcStore, now)
	remote := remotestore.NewMemory()
	cfg := testBackupConfig(256 * 1024)
	srcMgr := backup.NewManager(cfg, srcRepo, srcStore, remote, nowFn)
	if err = srcMgr.RunSyncCycle(ctx); err != nil {
		t.Fatal(err)
	}
	snaps, err := srcMgr.ListSnapshots(ctx, true)
	if err != nil || len(snaps) != 1 {
		t.Fatalf("expected 1 snapshot, got %d err=%v", len(snaps), err)
	}

	deleteRemoteFirstChunk(t, srcRepo, remote, seeded.game1Media)
	deleteRemoteFirstChunk(t, srcRepo, remote, seeded.game2Key)
	assertTolerantRestore(t, cfg, remote, nowFn, seeded, snaps[0])
	assertSecretRedaction(t, srcMgr)
}

func deleteRemoteFirstChunk(t *testing.T, repo *persistence.Repository,
	remote *remotestore.MemoryStore, storageKey string,
) {
	t.Helper()
	chunks, err := repo.ListBackupObjectChunks(t.Context(), storageKey)
	if err != nil || len(chunks) == 0 {
		t.Fatalf("load chunks for %s: len=%d err=%v", storageKey, len(chunks), err)
	}
	_ = remote.DeleteObject(t.Context(), chunks[0].RemoteKey)
}

func assertTolerantRestore(t *testing.T, cfg model.BackupConfig, remote *remotestore.MemoryStore,
	nowFn func() time.Time, seeded seededLibrary, snap model.BackupSnapshotMeta,
) {
	t.Helper()
	ctx := t.Context()
	dstRepo := testsupport.Database(t)
	dstStore, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = dstStore.Close() }()
	dstMgr := backup.NewManager(cfg, dstRepo, dstStore, remote, nowFn)

	state, err := dstMgr.RunRestoreSync(ctx, uuid.NewString(), snap.SnapshotID, true)
	if err != nil || state.Status != model.BackupTaskStateCompletedWithIssues ||
		state.WarningItems != 1 || state.FailedItems != 1 {
		t.Fatalf("expected completed_with_issues (1 warning, 1 failure), got %+v err=%v", state, err)
	}
	g1Exists, _ := dstRepo.GameExistsActive(ctx, seeded.game1ID)
	g2Exists, _ := dstRepo.GameExistsActive(ctx, seeded.game2ID)
	if !g1Exists || g2Exists {
		t.Fatalf("expected game1 active and game2 absent: g1=%v g2=%v", g1Exists, g2Exists)
	}
	_, _, mediaRows, _, err := dstRepo.SnapshotGameAssets(ctx, seeded.game1ID)
	if err != nil || len(mediaRows) != 0 {
		t.Fatalf("expected 0 dangling media rows for game1, got %d err=%v", len(mediaRows), err)
	}
}

func assertSecretRedaction(t *testing.T, srcMgr *backup.Manager) {
	t.Helper()
	ctx := t.Context()
	status, err := srcMgr.Status(ctx)
	mustNoErr(t, err)
	rawJSON, _ := json.Marshal(status)
	if strings.Contains(string(rawJSON), "00112233445566778899") {
		t.Fatal("master encryption key leaked in status response")
	}
}

type interceptingStore struct {
	base            remotestore.Store
	mu              sync.Mutex
	getCounts       map[string]int
	failOnceKeys    map[string]bool
	interruptOnKey  string
	onInterrupt     func()
	interruptedOnce bool
}

func (s *interceptingStore) PutObject(ctx context.Context, key string, body io.Reader, size int64) (string, error) {
	return s.base.PutObject(ctx, key, body, size)
}

func (s *interceptingStore) HeadObject(ctx context.Context, key string) (remotestore.ObjectInfo, error) {
	return s.base.HeadObject(ctx, key)
}

func (s *interceptingStore) DeleteObject(ctx context.Context, key string) error {
	return s.base.DeleteObject(ctx, key)
}

func (s *interceptingStore) ListObjects(ctx context.Context, prefix string) ([]remotestore.ObjectInfo, error) {
	return s.base.ListObjects(ctx, prefix)
}

func (s *interceptingStore) GetObject(ctx context.Context, key string) (io.ReadCloser, int64, error) {
	s.mu.Lock()
	if s.getCounts == nil {
		s.getCounts = make(map[string]int)
	}
	s.getCounts[key]++
	if s.failOnceKeys[key] {
		delete(s.failOnceKeys, key)
		s.mu.Unlock()
		return nil, 0, errors.New("transient S3 503 slow down")
	}
	if s.interruptOnKey != "" && key == s.interruptOnKey && !s.interruptedOnce {
		s.interruptedOnce = true
		cb := s.onInterrupt
		s.mu.Unlock()
		if cb != nil {
			cb()
		}
		return nil, 0, context.Canceled
	}
	s.mu.Unlock()
	return s.base.GetObject(ctx, key)
}

func (s *interceptingStore) count(key string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.getCounts[key]
}

func TestS3RestoreRestartAutoResumeChunkLevelAndRetry(t *testing.T) {
	ctx := t.Context()
	srcRepo := testsupport.Database(t)
	srcStore, err := storage.Open(t.TempDir())
	mustNoErr(t, err)
	defer func() { _ = srcStore.Close() }()

	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	nowFn := func() time.Time { return now }
	seeded := seedLibrary(t, srcRepo, srcStore, now)
	remote := remotestore.NewMemory()
	// 256 KiB chunk size -> 600 KiB rom1 splits into 3 chunks (0, 1, 2).
	cfg := testBackupConfig(256 * 1024)
	cfg.Concurrency = 1 // Deterministic chunk order for interruption test on chunk 1 after chunk 0 succeeds.
	srcMgr := backup.NewManager(cfg, srcRepo, srcStore, remote, nowFn)
	mustNoErr(t, srcMgr.RunSyncCycle(ctx))

	snaps, err := srcMgr.ListSnapshots(ctx, true)
	if err != nil || len(snaps) != 1 {
		t.Fatalf("expected 1 snapshot, got %d err=%v", len(snaps), err)
	}
	romChunks, err := srcRepo.ListBackupObjectChunks(ctx, seeded.game1Key)
	if err != nil || len(romChunks) != 3 {
		t.Fatalf("expected 3 chunks for rom1, got %d err=%v", len(romChunks), err)
	}

	dstRepo := testsupport.Database(t)
	dstDir := t.TempDir()
	dstStore, err := storage.Open(dstDir)
	mustNoErr(t, err)
	defer func() { _ = dstStore.Close() }()

	// Phase 1: Start restore on mgrA; fail chunk 0 once (tests transient retry), then simulate
	// graceful backend shutdown (cancel baseA) when chunk 1 is requested.
	baseA, cancelBaseA := context.WithCancel(ctx)
	defer cancelBaseA()
	storeA := &interceptingStore{
		base:           remote,
		failOnceKeys:   map[string]bool{romChunks[0].RemoteKey: true},
		interruptOnKey: romChunks[1].RemoteKey,
		onInterrupt:    cancelBaseA,
	}
	mgrA := backup.NewManager(cfg, dstRepo, dstStore, storeA, nowFn)
	mgrA.BaseCtx = baseA
	mgrA.RetryBaseDelay = time.Millisecond
	mustNoErr(t, mgrA.StartRestore(ctx, uuid.NewString(), snaps[0].SnapshotID, "", true))
	mgrA.Wait()

	// Verify shutdown kept task status=running in backup_task_tab and chunk 0 succeeded after retry.
	rec, found, err := dstRepo.LoadBackupTask(ctx)
	if err != nil || !found || rec.State.Status != model.BackupTaskStateRunning {
		t.Fatalf("expected persisted running task after shutdown, found=%v rec=%+v err=%v", found, rec, err)
	}
	if storeA.count(romChunks[0].RemoteKey) != 2 {
		t.Fatalf("expected 2 gets (1 transient fail + 1 retry) for chunk 0, got %d",
			storeA.count(romChunks[0].RemoteKey))
	}

	// Phase 2: Fresh Manager B simulates backend restart with concurrency=2 and calls RecoverPersistedTask.
	assertAutoResumeAndDismiss(t, cfg, remote, dstRepo, dstStore, nowFn, seeded, snaps[0], romChunks)
}

func assertAutoResumeAndDismiss(t *testing.T, cfg model.BackupConfig, remote *remotestore.MemoryStore,
	dstRepo *persistence.Repository, dstStore *storage.Store, nowFn func() time.Time,
	seeded seededLibrary, snap model.BackupSnapshotMeta, romChunks []model.BackupObjectChunk,
) {
	t.Helper()
	ctx := t.Context()
	cfgB := cfg
	cfgB.Concurrency = 2
	storeB := &interceptingStore{base: remote}
	mgrB := backup.NewManager(cfgB, dstRepo, dstStore, storeB, nowFn)
	mgrB.BaseCtx = ctx
	mgrB.RetryBaseDelay = time.Millisecond
	mustNoErr(t, mgrB.RecoverPersistedTask(ctx))
	mgrB.Wait()

	statusB, err := mgrB.Status(ctx)
	mustNoErr(t, err)
	if statusB.Task.Status != model.BackupTaskStateCompleted || statusB.Task.FailedItems != 0 {
		t.Fatalf("expected auto-resumed restore to complete cleanly, got %+v", statusB.Task)
	}
	if storeB.count(romChunks[0].RemoteKey) != 0 {
		t.Fatalf("chunk 0 should have been reused from disk checkpoint, got %d S3 fetches",
			storeB.count(romChunks[0].RemoteKey))
	}
	if storeB.count(romChunks[1].RemoteKey) != 1 || storeB.count(romChunks[2].RemoteKey) != 1 {
		t.Fatalf("expected chunks 1 and 2 fetched once on resume, got c1=%d c2=%d",
			storeB.count(romChunks[1].RemoteKey), storeB.count(romChunks[2].RemoteKey))
	}
	gotFile, err := dstStore.Read(seeded.game1Key)
	mustNoErr(t, err)
	gotBytes, _ := io.ReadAll(gotFile)
	_ = gotFile.Close()
	if !bytes.Equal(gotBytes, seeded.rom1Bytes) {
		t.Fatal("auto-resumed rom1 bytes mismatch")
	}
	gotMembers, err := dstRepo.PackageMembers(ctx, seeded.game1FileID, "", 100)
	mustNoErr(t, err)
	if !slices.Equal(gotMembers, seeded.game1Members) {
		t.Fatalf("auto-resumed package members mismatch:\ngot:  %+v\nwant: %+v", gotMembers, seeded.game1Members)
	}

	previewAfter, err := mgrB.PreviewRestoreFromS3(ctx, snap.SnapshotID)
	mustNoErr(t, err)
	if previewAfter.RequiredBytes != 0 || previewAfter.ExistingGames != 2 || previewAfter.ExistingBIOS != 1 {
		t.Fatalf("expected 0 required bytes after full restore, got %+v", previewAfter)
	}

	mustNoErr(t, mgrB.DismissTask(ctx))
	mgrC := backup.NewManager(cfgB, dstRepo, dstStore, storeB, nowFn)
	mustNoErr(t, mgrC.RecoverPersistedTask(ctx))
	statusC, err := mgrC.Status(ctx)
	mustNoErr(t, err)
	if statusC.Task.Status != model.BackupTaskStateIdle {
		t.Fatalf("expected idle task after dismiss + restart, got %+v", statusC.Task)
	}
}

func TestS3BackupKVConfigControlPauseResumeAndGuardrails(t *testing.T) {
	ctx := t.Context()
	repo := testsupport.Database(t)
	store, err := storage.Open(t.TempDir())
	mustNoErr(t, err)
	defer func() { _ = store.Close() }()

	now := time.Date(2026, 12, 20, 8, 0, 0, 0, time.UTC)
	nowFn := func() time.Time { return now }
	seeded := seedLibrary(t, repo, store, now)
	remote := remotestore.NewMemory()
	adminID := uuid.NewString()

	mgr := newKVBackedTestManager(repo, store, remote, nowFn)
	mustNoErr(t, mgr.LoadPersistedConfig(ctx))
	assertInitialUnconfiguredAndStagedSetup(t, mgr, adminID)
	assertPauseInterruptPreservesChunksAndPersists(t, mgr, repo, store, remote, seeded, adminID, nowFn)
	assertTargetAndKeyChangeGuardrails(t, mgr, adminID)
}

func newKVBackedTestManager(repo *persistence.Repository, store *storage.Store,
	remote remotestore.Store, nowFn func() time.Time,
) *backup.Manager {
	mgr := backup.NewManager(model.BackupConfig{}, repo, store, nil, nowFn)
	mgr.StoreFactory = func(_ remotestore.S3Config) (remotestore.Store, error) {
		return remote, nil
	}
	return mgr
}

func assertInitialUnconfiguredAndStagedSetup(t *testing.T, mgr *backup.Manager, adminID string) {
	t.Helper()
	ctx := t.Context()
	st0, err := mgr.Status(ctx)
	mustNoErr(t, err)
	if st0.S3Configured || st0.Enabled || st0.Sync.State != model.BackupSyncStateUnconfigured {
		t.Fatalf("expected unconfigured initial state, got %+v", st0)
	}
	assertS3TestAndSaveStage(t, mgr, adminID)
	assertBackupSettingsStageAndRedaction(t, mgr, adminID)
}

func assertS3TestAndSaveStage(t *testing.T, mgr *backup.Manager, adminID string) {
	t.Helper()
	ctx := t.Context()
	s3Req := model.S3StorageConfigInput{
		Endpoint: "https://s3.example.com", Region: "auto", Bucket: "retrom-kv",
		Prefix: "retrom", ForcePathStyle: true, AccessKeyID: "ak-secret", SecretAccessKey: "sk-super-secret",
	}
	testRes, err := mgr.TestS3Config(ctx, s3Req)
	mustNoErr(t, err)
	if !testRes.OK {
		t.Fatalf("expected S3 test ok, got %+v", testRes)
	}
	stS3, err := mgr.SaveS3Config(ctx, adminID, s3Req)
	mustNoErr(t, err)
	if !stS3.S3Configured || stS3.Enabled || !stS3.HasSecretAccessKey || stS3.HasEncryptionKey {
		t.Fatalf("expected S3-only ready state, got %+v", stS3)
	}
	if _, err = mgr.TestS3Config(ctx, model.S3StorageConfigInput{
		Endpoint: "https://evil.example.com", Bucket: "retrom-kv", AccessKeyID: "ak-secret",
	}); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("expected ErrInvalid when omitting secret for different endpoint, got %v", err)
	}
}

func assertBackupSettingsStageAndRedaction(t *testing.T, mgr *backup.Manager, adminID string) {
	t.Helper()
	ctx := t.Context()
	settingsReq := model.BackupSettingsInput{
		EncryptionKey:        "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
		ChunkSizeMiB:         16,
		SyncIntervalSeconds:  300,
		Concurrency:          1,
		SnapshotIntervalDays: 7,
		SnapshotKeep:         5,
		GCGraceDays:          30,
	}
	stFull, err := mgr.SaveBackupSettings(ctx, adminID, settingsReq)
	mustNoErr(t, err)
	if !stFull.Enabled || stFull.Sync.Enabled || stFull.Sync.State != model.BackupSyncStatePaused {
		t.Fatalf("expected configured but initially paused, got %+v", stFull)
	}
	if _, err = mgr.TriggerSync(ctx, false); !errors.Is(err, backup.ErrBackupSyncPaused) {
		t.Fatalf("expected ErrBackupSyncPaused when triggering while paused, got %v", err)
	}
	raw, _ := json.Marshal(stFull)
	if strings.Contains(string(raw), "sk-super-secret") || strings.Contains(string(raw), "00112233445566778899") {
		t.Fatal("secretAccessKey or encryptionKey leaked in BackupStatusResponse")
	}
}

func assertPauseInterruptPreservesChunksAndPersists(t *testing.T, mgr *backup.Manager,
	repo *persistence.Repository, store *storage.Store, remote *remotestore.MemoryStore,
	seeded seededLibrary, adminID string, nowFn func() time.Time,
) {
	t.Helper()
	ctx := t.Context()
	// Shrink chunk size in DB object table for deterministic multi-chunk pause by saving a fresh 256 KiB test object,
	// or pause during game1 upload after first chunk completes.
	enable := true
	rate := int64(2 * 1024 * 1024)
	stOn, err := mgr.UpdateControl(ctx, adminID, model.BackupControlInput{
		SyncEnabled:                &enable,
		UploadRateLimitBytesPerSec: &rate,
	})
	mustNoErr(t, err)
	if !stOn.Sync.Enabled || stOn.UploadRateLimitBytesPerSec != rate {
		t.Fatalf("expected sync enabled with 2 MiB/s limit, got %+v", stOn)
	}

	// Pause mid-cycle when second object starts uploading.
	var putCount atomic.Int32
	pausedCh := make(chan struct{})
	remote.PutHook = func(_ string) error {
		if putCount.Add(1) == 2 {
			disable := false
			_, _ = mgr.UpdateControl(ctx, adminID, model.BackupControlInput{SyncEnabled: &disable})
			close(pausedCh)
			return context.Canceled
		}
		return nil
	}
	mustNoErr(t, mgr.RunSyncCycle(ctx))
	<-pausedCh
	remote.PutHook = nil

	// After pause, no object may remain stuck in 'uploading' status, and completed object stays 'synced'.
	stPaused, err := mgr.Status(ctx)
	mustNoErr(t, err)
	if stPaused.Sync.Enabled || stPaused.Sync.State != model.BackupSyncStatePaused ||
		stPaused.Summary.Uploading.Count != 0 || stPaused.Summary.Synced.Count < 1 {
		t.Fatalf("unexpected paused state: sync=%+v summary=%+v", stPaused.Sync, stPaused.Summary)
	}

	// Fresh manager simulates restart: paused state & rate limit must persist across restarts.
	restarted := newKVBackedTestManager(repo, store, remote, nowFn)
	mustNoErr(t, restarted.LoadPersistedConfig(ctx))
	stRestarted, err := restarted.Status(ctx)
	mustNoErr(t, err)
	if !stRestarted.Enabled || stRestarted.Sync.Enabled ||
		stRestarted.Sync.State != model.BackupSyncStatePaused ||
		stRestarted.UploadRateLimitBytesPerSec != rate {
		t.Fatalf("persisted control state lost across restart: %+v", stRestarted)
	}

	// Resume and finish all remaining objects cleanly.
	_, err = mgr.UpdateControl(ctx, adminID, model.BackupControlInput{SyncEnabled: &enable})
	mustNoErr(t, err)
	mustNoErr(t, mgr.RunSyncCycle(ctx))
	obj1, err := repo.GetBackupObject(ctx, seeded.game1Key)
	mustNoErr(t, err)
	if obj1.Status != model.BackupStatusSynced {
		t.Fatalf("expected game1 synced after resume, got %+v", obj1)
	}
}

func assertTargetAndKeyChangeGuardrails(t *testing.T, mgr *backup.Manager, adminID string) {
	t.Helper()
	ctx := t.Context()
	// Changing encryption key while synced objects exist under old key must be rejected.
	if _, err := mgr.SaveBackupSettings(ctx, adminID, model.BackupSettingsInput{
		EncryptionKey:        "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
		ChunkSizeMiB:         16,
		SyncIntervalSeconds:  300,
		Concurrency:          1,
		SnapshotIntervalDays: 7,
		SnapshotKeep:         5,
		GCGraceDays:          30,
	}); !errors.Is(err, backup.ErrBackupKeyChangeConflict) {
		t.Fatalf("expected ErrBackupKeyChangeConflict, got %v", err)
	}

	// Direct S3 modification after initial save must be rejected; caller must delete first.
	changeBucket := model.S3StorageConfigInput{
		Endpoint: "https://s3.example.com", Region: "auto", Bucket: "retrom-new-bucket",
		Prefix: "retrom", ForcePathStyle: true, AccessKeyID: "ak-secret", SecretAccessKey: "sk-secret",
	}
	if _, err := mgr.SaveS3Config(ctx, adminID, changeBucket); !errors.Is(err, backup.ErrBackupS3AlreadyConfigured) {
		t.Fatalf("expected ErrBackupS3AlreadyConfigured, got %v", err)
	}

	// Deleting S3 config while sync is enabled must be rejected until sync is paused.
	if _, err := mgr.DeleteS3Config(ctx); !errors.Is(err, backup.ErrBackupSyncActive) {
		t.Fatalf("expected ErrBackupSyncActive when deleting while sync enabled, got %v", err)
	}

	// Pause sync, delete S3 config (clearing local sync index), then reconfigure cleanly.
	disable := false
	_, err := mgr.UpdateControl(ctx, adminID, model.BackupControlInput{SyncEnabled: &disable})
	mustNoErr(t, err)
	stDeleted, err := mgr.DeleteS3Config(ctx)
	mustNoErr(t, err)
	if stDeleted.S3Configured || stDeleted.Enabled || stDeleted.Summary.Synced.Count != 0 {
		t.Fatalf("expected cleared S3 config and sync index after delete, got %+v", stDeleted)
	}
	stSwitched, err := mgr.SaveS3Config(ctx, adminID, changeBucket)
	mustNoErr(t, err)
	if !stSwitched.S3Configured || stSwitched.Bucket != "retrom-new-bucket" || stSwitched.Summary.Synced.Count != 0 {
		t.Fatalf("expected reconfigured bucket with empty sync index, got %+v", stSwitched)
	}
}
