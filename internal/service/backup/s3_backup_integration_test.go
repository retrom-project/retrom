//go:build integration

package backup_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"strings"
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
		Enabled:              true,
		Endpoint:             "http://127.0.0.1:9000",
		Region:               "auto",
		Bucket:               "retrom-test",
		AccessKeyID:          "ak",
		SecretAccessKey:      "sk",
		Prefix:               "retrom",
		ForcePathStyle:       true,
		MasterKey:            master,
		KeyID:                backupcrypto.KeyID(master),
		ChunkSizeBytes:       chunkBytes,
		SyncInterval:         5 * time.Minute,
		Concurrency:          2,
		SnapshotIntervalDays: 7,
		SnapshotKeep:         2,
		GCGraceDays:          30,
	}
}

type seededLibrary struct {
	dirID      string
	tagID      string
	biosID     string
	biosKey    string
	game1ID    string
	game1Key   string
	game1Media string
	game1Trans string
	game2ID    string
	game2Key   string
	rom1Bytes  []byte
	rom2Bytes  []byte
	mediaBytes []byte
	transBytes []byte
	biosBytes  []byte
}

func seedLibrary(t *testing.T, repo *persistence.Repository, store *storage.Store, now time.Time) seededLibrary {
	t.Helper()
	ctx := t.Context()
	adminID := uuid.NewString()
	nowMs := now.UnixMilli()

	s := seededLibrary{
		dirID:      uuid.NewString(),
		tagID:      uuid.NewString(),
		biosID:     uuid.NewString(),
		game1ID:    uuid.NewString(),
		game2ID:    uuid.NewString(),
		rom1Bytes:  bytes.Repeat([]byte("ROM-ONE-PAYLOAD-"), 45000), // ~720 KiB (3 chunks @ 256 KiB)
		rom2Bytes:  bytes.Repeat([]byte("ROM-TWO-PAYLOAD-"), 5000),
		mediaBytes: []byte("PNG-COVER-BYTES-12345"),
		transBytes: []byte(`{"entries":[{"src":"hi","dst":"你好"}]}`),
		biosBytes:  bytes.Repeat([]byte("BIOS-DATA-"), 1024),
	}

	if _, err := repo.RestoreDirectory(ctx, model.SnapshotDirectory{
		ID: s.dirID, PlatformID: "nes", Name: "NES", Slug: "nes",
		DefaultCoreID: "fceumm", Enabled: true, Version: 1,
		CreatedAtMs: nowMs, UpdatedAtMs: nowMs, Cores: []string{"fceumm", "nestopia"},
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := repo.RestoreTag(ctx, model.SnapshotTag{
		ID: s.tagID, Name: "Action", NameKey: "action", NSFW: false,
		Version: 1, CreatedAtMs: nowMs, UpdatedAtMs: nowMs,
	}, adminID); err != nil {
		t.Fatal(err)
	}

	biosFile, err := store.Write(ctx, "bios", s.biosID, bytes.NewReader(s.biosBytes), storage.MaximumFileSize)
	if err != nil {
		t.Fatal(err)
	}
	s.biosKey = biosFile.Key
	if err = repo.Execute(ctx, `INSERT INTO bios_file_tab (
 id,requirement_key,original_filename,storage_key,size_bytes,sha256,status,created_at_ms,updated_at_ms,active_slot
) VALUES ($1,'nes.disksys','disksys.rom',$2,$3,$4,'active',$5,$5,1)`,
		s.biosID, biosFile.Key, biosFile.Size, biosFile.SHA256, nowMs); err != nil {
		t.Fatal(err)
	}

	g1File, err := store.Write(ctx, "games", s.game1ID, bytes.NewReader(s.rom1Bytes), storage.MaximumFileSize)
	if err != nil {
		t.Fatal(err)
	}
	s.game1Key = g1File.Key
	g1Media, err := store.Write(ctx, "games", s.game1ID, bytes.NewReader(s.mediaBytes), storage.MaximumFileSize)
	if err != nil {
		t.Fatal(err)
	}
	s.game1Media = g1Media.Key
	g1Trans, err := store.Write(ctx, "games", s.game1ID, bytes.NewReader(s.transBytes), storage.MaximumFileSize)
	if err != nil {
		t.Fatal(err)
	}
	s.game1Trans = g1Trans.Key

	g1FileID := uuid.NewString()
	insertGame := func(id, title string, f storage.File, fileID, role string) {
		var pkgSlot any
		if role == "project_package" {
			pkgSlot = int16(1)
		}
		if err := repo.Execute(ctx, `INSERT INTO game_tab (
 id,platform_instance_id,title,title_initial,description,developer,publisher,genre,players,
 release_year,content_hash,runtime_config_json,source,status,version,created_at_ms,updated_at_ms,
 deleted_at_ms,title_sort_name,title_sort_key,title_order_version
) VALUES ($1,$2,$3,'T','desc','dev','pub','RPG','1',1995,$4,'{"kind":"rom"}'::jsonb,
 'scan','published',1,$5,$5,NULL,'',$6,1)`,
			id, s.dirID, title, "hash-"+id, nowMs, "T|"+title); err != nil {
			t.Fatal(err)
		}
		if err := repo.Execute(ctx, `INSERT INTO game_file_tab (
 id,game_id,logical_key,role,storage_key,size_bytes,sha256,status,created_at_ms,updated_at_ms,active_slot,package_slot,ext_info
) VALUES ($1,$2,'game.bin',$3,$4,$5,$6,'active',$7,$7,1,$8,'{}'::jsonb)`,
			fileID, id, role, f.Key, f.Size, f.SHA256, nowMs, pkgSlot); err != nil {
			t.Fatal(err)
		}
	}
	insertGame(s.game1ID, "Chrono Adventure", g1File, g1FileID, "project_package")
	if err = repo.Execute(ctx, `INSERT INTO game_file_member_tab
 (game_file_id,logical_path,data_offset,size_bytes,sha256,media_type)
 VALUES ($1,'data/main.bin',64,128,$2,'application/octet-stream')`, g1FileID, g1File.SHA256); err != nil {
		t.Fatal(err)
	}
	if err = repo.Execute(ctx, `INSERT INTO game_media_tab (
 id,game_id,kind,ordinal,storage_key,media_type,width_px,height_px,size_bytes,sha256,status,created_at_ms,updated_at_ms,active_slot
) VALUES ($1,$2,'cover',0,$3,'image/png',320,240,$4,$5,'active',$6,$6,1)`,
		uuid.NewString(), s.game1ID, g1Media.Key, g1Media.Size, g1Media.SHA256, nowMs); err != nil {
		t.Fatal(err)
	}
	if err = repo.Execute(ctx, `INSERT INTO game_tag_tab (game_id,tag_id,assigned_by_user_id,created_at_ms)
 VALUES ($1,$2,$3,$4)`, s.game1ID, s.tagID, adminID, nowMs); err != nil {
		t.Fatal(err)
	}
	if err = repo.Execute(ctx, `INSERT INTO game_translation_tab (
 id,game_id,core_id,engine,name,language,storage_key,size_bytes,sha256,
 total_entries,translated_entries,total_speakers,translated_speakers,warning_count,
 status,enabled_slot,version,created_by_user_id,created_at_ms,updated_at_ms
) VALUES ($1,$2,'rpg','rpgmaker','zh-patch','zh-CN',$3,$4,$5,10,10,2,2,0,'active',1,1,$6,$7,$7)`,
		uuid.NewString(), s.game1ID, g1Trans.Key, g1Trans.Size, g1Trans.SHA256, adminID, nowMs); err != nil {
		t.Fatal(err)
	}

	g2File, err := store.Write(ctx, "games", s.game2ID, bytes.NewReader(s.rom2Bytes), storage.MaximumFileSize)
	if err != nil {
		t.Fatal(err)
	}
	s.game2Key = g2File.Key
	insertGame(s.game2ID, "Star Runner", g2File, uuid.NewString(), "primary")
	return s
}

func TestS3BackupChunkResumeAutoSnapshotGCAndRestoreEndToEnd(t *testing.T) {
	ctx := t.Context()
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
	cfg := testBackupConfig(256 * 1024) // 256 KiB chunks so 720 KiB ROM splits into 3 chunks
	mgr := backup.NewManager(cfg, srcRepo, srcStore, remote, nowFn)

	// 1. Inject failure on the 3rd chunk (index 00002) to verify chunk-level resume.
	var injected atomic.Bool
	remote.PutHook = func(key string) error {
		if strings.HasSuffix(key, "/00002") && injected.CompareAndSwap(false, true) {
			return errors.New("simulated network drop on chunk 2")
		}
		return nil
	}
	if err = mgr.RunSyncCycle(ctx); err != nil {
		t.Fatalf("first sync cycle: %v", err)
	}
	obj1, err := srcRepo.GetBackupObject(ctx, seeded.game1Key)
	if err != nil || obj1.Status != model.BackupStatusFailed || obj1.UploadedChunks != 2 || obj1.ChunkCount != 3 {
		t.Fatalf("expected partial upload (2/3 failed), got %+v err=%v", obj1, err)
	}
	// Snapshot must NOT be created while a file is failed.
	snaps, err := mgr.ListSnapshots(ctx, true)
	if err != nil || len(snaps) != 0 {
		t.Fatalf("expected 0 snapshots while failed file exists, got %d err=%v", len(snaps), err)
	}

	// 2. Retry failed -> should resume only chunk 2 and then auto-create initial baseline snapshot.
	remote.PutHook = nil
	if _, err = mgr.TriggerSync(ctx, true); err != nil {
		t.Fatal(err)
	}
	if err = mgr.RunSyncCycle(ctx); err != nil {
		t.Fatalf("second sync cycle: %v", err)
	}
	obj1, err = srcRepo.GetBackupObject(ctx, seeded.game1Key)
	if err != nil || obj1.Status != model.BackupStatusSynced || obj1.UploadedChunks != 3 {
		t.Fatalf("expected synced after resume, got %+v err=%v", obj1, err)
	}
	snaps, err = mgr.ListSnapshots(ctx, true)
	if err != nil || len(snaps) != 1 {
		t.Fatalf("expected 1 baseline snapshot, got %d err=%v", len(snaps), err)
	}

	// 3. Advancing 3 days (< 7d) or 8 days with no change must NOT create another snapshot.
	currentTime = currentTime.Add(3 * 24 * time.Hour)
	if err = mgr.RunSyncCycle(ctx); err != nil {
		t.Fatal(err)
	}
	currentTime = currentTime.Add(5 * 24 * time.Hour) // 8 days total, unchanged library
	if err = mgr.RunSyncCycle(ctx); err != nil {
		t.Fatal(err)
	}
	snaps, err = mgr.ListSnapshots(ctx, true)
	if err != nil || len(snaps) != 1 {
		t.Fatalf("expected still 1 snapshot when unchanged, got %d err=%v", len(snaps), err)
	}

	// 4. Full rebuild into a completely empty PostgreSQL + empty managed/ directory.
	dstRepo := testsupport.Database(t)
	dstStore, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = dstStore.Close() }()
	dstMgr := backup.NewManager(cfg, dstRepo, dstStore, remote, nowFn)

	preview, err := dstMgr.PreviewRestoreFromS3(ctx, snaps[0].SnapshotID)
	if err != nil || !preview.KeyMatches || preview.Counts.Games != 2 || preview.Counts.BIOS != 1 ||
		preview.ExistingGames != 0 || !preview.SufficientDiskSpace {
		t.Fatalf("unexpected restore preview: %+v err=%v", preview, err)
	}
	adminID := uuid.NewString()
	taskState, err := dstMgr.RunRestoreSync(ctx, adminID, snaps[0].SnapshotID, true)
	if err != nil || taskState.Status != model.BackupTaskStateCompleted || taskState.FailedItems != 0 {
		t.Fatalf("restore failed: state=%+v err=%v", taskState, err)
	}
	// Verify restored file bytes match original byte-for-byte.
	f1, err := dstStore.Read(seeded.game1Key)
	if err != nil {
		t.Fatal(err)
	}
	gotRom1, _ := io.ReadAll(f1)
	_ = f1.Close()
	if !bytes.Equal(gotRom1, seeded.rom1Bytes) {
		t.Fatalf("restored rom1 mismatch: got %d bytes want %d", len(gotRom1), len(seeded.rom1Bytes))
	}
	// Verify backup_object_tab in destination is already marked synced (no re-upload needed).
	dstSummary, err := dstRepo.BackupStatusSummary(ctx)
	if err != nil || dstSummary.Synced.Count != 5 || dstSummary.Pending.Count != 0 {
		t.Fatalf("unexpected dst backup summary: %+v err=%v", dstSummary, err)
	}
	// Re-running restore must be completely idempotent (skip everything).
	taskState2, err := dstMgr.RunRestoreSync(ctx, adminID, snaps[0].SnapshotID, true)
	if err != nil || taskState2.SkippedItems != 5 || taskState2.CompletedItems != 0 {
		t.Fatalf("expected full idempotent skip on second restore: %+v err=%v", taskState2, err)
	}

	// 5. Test GC protection & reclamation: delete game2 on source, advance time, create 2 new snapshots
	//    to evict snap[0] (SnapshotKeep=2), then verify GC reclaims game2's remote chunks.
	if err = srcRepo.Execute(ctx, `UPDATE game_tab SET status='deleted',version=version+1,updated_at_ms=$2 WHERE id=$1`,
		seeded.game2ID, currentTime.UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if err = mgr.RunSyncCycle(ctx); err != nil {
		t.Fatal(err)
	}
	// Now 2 snapshots exist: snap[0] (with game2) and snap[1] (without game2).
	// Even after 40 days, GC must protect game2 because snap[0] is still retained!
	currentTime = currentTime.Add(40 * 24 * time.Hour)
	gcProtected, err := mgr.RunGC(ctx, false)
	if err != nil || gcProtected.DeletedObjects != 0 {
		t.Fatalf("expected GC to protect game2 referenced by retained snapshot: %+v err=%v", gcProtected, err)
	}
	// Create one more snapshot (evicts snap[0] since SnapshotKeep=2); now GC should reclaim game2.
	if _, err = mgr.CreateSnapshot(ctx); err != nil {
		t.Fatal(err)
	}
	gcDry, err := mgr.RunGC(ctx, true)
	if err != nil || gcDry.CandidateObjects != 1 || gcDry.DeletedObjects != 0 {
		t.Fatalf("expected 1 GC dry-run candidate: %+v err=%v", gcDry, err)
	}
	gcExec, err := mgr.RunGC(ctx, false)
	if err != nil || gcExec.DeletedObjects != 1 || gcExec.DeletedChunks != 1 {
		t.Fatalf("expected 1 GC deleted object: %+v err=%v", gcExec, err)
	}
	// Corrupting a retained snapshot must abort GC cleanly.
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

	// Delete game1's media chunk AND game2's primary ROM chunk in S3 to simulate remote partial loss.
	mediaChunks, err := srcRepo.ListBackupObjectChunks(ctx, seeded.game1Media)
	if err != nil || len(mediaChunks) == 0 {
		t.Fatal(err)
	}
	rom2Chunks, err := srcRepo.ListBackupObjectChunks(ctx, seeded.game2Key)
	if err != nil || len(rom2Chunks) == 0 {
		t.Fatal(err)
	}
	_ = remote.DeleteObject(ctx, mediaChunks[0].RemoteKey)
	_ = remote.DeleteObject(ctx, rom2Chunks[0].RemoteKey)

	// Restore with skipMissingAttachments=true: game1 must succeed with warning & zero dangling media;
	// game2 must fail without being written into game_tab.
	dstRepo := testsupport.Database(t)
	dstStore, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = dstStore.Close() }()
	dstMgr := backup.NewManager(cfg, dstRepo, dstStore, remote, nowFn)
	state, err := dstMgr.RunRestoreSync(ctx, uuid.NewString(), snaps[0].SnapshotID, true)
	if err != nil || state.Status != model.BackupTaskStateCompletedWithIssues ||
		state.WarningItems != 1 || state.FailedItems != 1 {
		t.Fatalf("expected completed_with_issues (1 warning, 1 failure), got %+v err=%v", state, err)
	}
	g1Exists, _ := dstRepo.GameExistsActive(ctx, seeded.game1ID)
	g2Exists, _ := dstRepo.GameExistsActive(ctx, seeded.game2ID)
	if !g1Exists || g2Exists {
		t.Fatalf("expected game1 active and game2 absent: g1=%v g2=%v", g1Exists, g2Exists)
	}
	// Verify game1 has 0 dangling media rows in DB.
	_, _, mediaRows, _, err := dstRepo.SnapshotGameAssets(ctx, seeded.game1ID)
	if err != nil || len(mediaRows) != 0 {
		t.Fatalf("expected 0 dangling media rows for game1, got %d err=%v", len(mediaRows), err)
	}

	// Scenario B: wipe local managed/ on source (where DB is intact) and repair from S3.
	if err = os.RemoveAll(srcStore.ManagedRoot() + "/games"); err != nil {
		t.Fatal(err)
	}
	if err = os.RemoveAll(srcStore.ManagedRoot() + "/bios"); err != nil {
		t.Fatal(err)
	}
	verifyRes, err := srcMgr.VerifyLocalRepair(ctx, true)
	if err != nil || verifyRes.MissingFiles != 5 {
		t.Fatalf("expected 5 missing local files, got %+v err=%v", verifyRes, err)
	}
	repairState, err := srcMgr.RunRepairSync(ctx, true)
	if err != nil || repairState.Status != model.BackupTaskStateCompletedWithIssues ||
		repairState.CompletedItems != 3 || repairState.FailedItems != 2 {
		t.Fatalf("expected 3 repaired + 2 failed (deleted in S3), got %+v err=%v", repairState, err)
	}
	// Resolve the 2 unrecoverable items (delete media ref + withdraw game2).
	var actions []model.BackupResolveAction
	for _, f := range repairState.Failures {
		act := "delete_ref"
		if f.SourceTable == "game_file_tab" {
			act = "withdraw_game"
		}
		actions = append(actions, model.BackupResolveAction{
			SourceTable: f.SourceTable, RowID: f.RowID, OwnerID: f.ItemID, Action: act,
		})
	}
	resolved, err := srcMgr.ResolveRepairIssues(ctx, actions)
	if err != nil || resolved.Resolved != 2 || len(resolved.Errors) != 0 {
		t.Fatalf("resolve repair issues failed: %+v err=%v", resolved, err)
	}
	// Verify game1 ROM is back on disk intact!
	repairedFile, err := srcStore.Read(seeded.game1Key)
	if err != nil {
		t.Fatal(err)
	}
	repairedBytes, _ := io.ReadAll(repairedFile)
	_ = repairedFile.Close()
	if !bytes.Equal(repairedBytes, seeded.rom1Bytes) {
		t.Fatal("repaired rom1 content mismatch")
	}
	// Ensure JSON marshal of status works cleanly and does not expose secrets.
	status, err := srcMgr.Status(ctx)
	if err != nil {
		t.Fatal(err)
	}
	rawJSON, _ := json.Marshal(status)
	if strings.Contains(string(rawJSON), "00112233445566778899") {
		t.Fatal("master encryption key leaked in status response")
	}
}
