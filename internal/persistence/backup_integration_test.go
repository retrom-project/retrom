//go:build integration

package persistence_test

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/testsupport"
)

func TestBackupObjectsChunksAndRestoreBundlePersistence(t *testing.T) {
	repo := testsupport.Database(t)
	assertSchemaPolicy(t, repo)

	now := int64(1700000000000)
	dirID, tagID, biosID, adminID := restoreTestCatalogPrimitives(t, repo, now)
	gameID, mediaID := restoreTestGameBundle(t, repo, dirID, tagID, adminID, now)
	assertFingerprintAndResolve(t, repo, biosID, gameID, mediaID, now)
}

func makeSyncedBackupFixture(key, table, owner, name string, size, now int64,
) (model.BackupObject, []model.BackupObjectChunk) {
	obj := model.BackupObject{
		StorageKey: key, SourceTable: table, OwnerID: owner, DisplayName: name,
		PlainSizeBytes: size, PlainSHA256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		ChunkSizeBytes: 128 * 1024 * 1024, ChunkCount: 1, UploadedChunks: 1,
		EncryptionScheme: model.BackupEncryptionSchemeV1, KeyID: "0123456789abcdef",
		WrappedDEK: make([]byte, 60), RemotePrefix: "retrom/blobs/aa/" + uuid.NewString(),
		Status: model.BackupStatusSynced, CreatedAtMs: now, UpdatedAtMs: now,
	}
	chunk := model.BackupObjectChunk{
		StorageKey: key, ChunkIndex: 0, PlainOffset: 0, PlainSizeBytes: size,
		PlainSHA256: obj.PlainSHA256, CipherSizeBytes: size + 42, CipherSHA256: obj.PlainSHA256,
		RemoteKey: obj.RemotePrefix + "/00000", RemoteETag: "etag1", CreatedAtMs: now,
	}
	return obj, []model.BackupObjectChunk{chunk}
}

func restoreTestCatalogPrimitives(t *testing.T, repo *persistence.Repository, now int64,
) (string, string, string, string) {
	t.Helper()
	ctx := t.Context()
	dirID, tagID, biosID, adminID := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	dir := model.SnapshotDirectory{
		ID: dirID, PlatformID: "nes", Name: "NES", Slug: "nes",
		DefaultCoreID: "fceumm", Enabled: true, Version: 1,
		CreatedAtMs: now, UpdatedAtMs: now, Cores: []string{"fceumm", "nestopia"},
	}
	if skipped, err := repo.RestoreDirectory(ctx, dir); err != nil || skipped {
		t.Fatalf("restore directory: skipped=%v err=%v", skipped, err)
	}
	if skipped, err := repo.RestoreDirectory(ctx, dir); err != nil || !skipped {
		t.Fatalf("expected idempotent directory skip: skipped=%v err=%v", skipped, err)
	}
	mappedTag, tagSkipped, err := repo.RestoreTag(ctx, model.SnapshotTag{
		ID: tagID, Name: "Action", NameKey: "action", Version: 1, CreatedAtMs: now, UpdatedAtMs: now,
	}, adminID)
	if err != nil || tagSkipped || mappedTag != tagID {
		t.Fatalf("restore tag: mapped=%q skipped=%v err=%v", mappedTag, tagSkipped, err)
	}
	biosKey := "bios/" + biosID + "/" + uuid.NewString()
	biosBackup, biosChunks := makeSyncedBackupFixture(biosKey, "bios_file_tab", biosID, "nes.bios", 1024, now)
	if err = repo.RestoreBIOS(ctx, model.SnapshotBIOS{
		ID: biosID, RequirementKey: "nes.bios", OriginalFilename: "disksys.rom",
		StorageKey: biosKey, SizeBytes: 1024, SHA256: biosBackup.PlainSHA256,
		CreatedAtMs: now, UpdatedAtMs: now,
	}, biosBackup, biosChunks); err != nil {
		t.Fatalf("restore bios: %v", err)
	}
	return dirID, tagID, biosID, adminID
}

func restoreTestGameBundle(t *testing.T, repo *persistence.Repository, dirID, tagID, adminID string, now int64,
) (string, string) {
	t.Helper()
	gameID, fileID, mediaID, transID := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	fileKey := "games/" + gameID + "/" + uuid.NewString()
	mediaKey := "games/" + gameID + "/" + uuid.NewString()
	transKey := "games/" + gameID + "/" + uuid.NewString()
	fb, fc := makeSyncedBackupFixture(fileKey, "game_file_tab", gameID, "Test / game.zip", 4096, now)
	mb, mc := makeSyncedBackupFixture(mediaKey, "game_media_tab", gameID, "Test / cover", 512, now)
	tb, tc := makeSyncedBackupFixture(transKey, "game_translation_tab", gameID, "Test / zh", 256, now)

	if err := repo.RestoreGameBundle(t.Context(), persistence.RestoreGameBundleInput{
		Game: model.SnapshotGame{
			ID: gameID, PlatformInstanceID: dirID, Title: "Test Game", TitleInitial: "T",
			ContentHash: "hash1", RuntimeConfigJSON: json.RawMessage(`{"kind":"rom"}`),
			Source: "scan", Status: "published", Version: 1,
			CreatedAtMs: now, UpdatedAtMs: now, TitleSortKey: "T|Test Game", TitleOrderVersion: 1,
		},
		TagIDs: []string{tagID},
		Files: []model.SnapshotGameFile{{
			ID: fileID, GameID: gameID, LogicalKey: "game.zip", Role: "project_package",
			StorageKey: fileKey, SizeBytes: 4096, SHA256: fb.PlainSHA256,
			ExtInfo: json.RawMessage(`{}`), CreatedAtMs: now, UpdatedAtMs: now,
		}},
		MembersByFile: map[string][]model.SnapshotGameMember{
			fileID: {{
				LogicalPath: "index.json", DataOffset: 64, SizeBytes: 128,
				SHA256: fb.PlainSHA256, MediaType: "application/json",
			}},
		},
		Media: []model.SnapshotGameMedia{{
			ID: mediaID, GameID: gameID, Kind: "cover", Ordinal: 0,
			StorageKey: mediaKey, MediaType: "image/png", SizeBytes: 512, SHA256: mb.PlainSHA256,
			CreatedAtMs: now, UpdatedAtMs: now,
		}},
		Translations: []model.SnapshotGameTranslation{{
			ID: transID, GameID: gameID, CoreID: "rpg", Engine: "rpgmaker", Name: "zh", Language: "zh-CN",
			StorageKey: transKey, SizeBytes: 256, SHA256: tb.PlainSHA256,
			Enabled: true, Version: 1, CreatedAtMs: now, UpdatedAtMs: now,
		}},
		Backups:     []model.BackupObject{fb, mb, tb},
		ChunksByKey: map[string][]model.BackupObjectChunk{fileKey: fc, mediaKey: mc, transKey: tc},
		AdminUserID: adminID,
		NowMs:       now,
	}); err != nil {
		t.Fatalf("restore game bundle: %v", err)
	}
	return gameID, mediaID
}

func assertFingerprintAndResolve(t *testing.T, repo *persistence.Repository, _, _, mediaID string, now int64) {
	t.Helper()
	ctx := t.Context()
	fp1, counts, err := repo.LibraryStateFingerprint(ctx)
	if err != nil {
		t.Fatalf("fingerprint: %v", err)
	}
	if fp1 == "" || counts.Directories != 1 || counts.Tags != 1 || counts.BIOS != 1 ||
		counts.Games != 1 || counts.Files != 4 {
		t.Fatalf("unexpected counts=%+v fp=%q", counts, fp1)
	}
	summary, err := repo.BackupStatusSummary(ctx)
	if err != nil || summary.Synced.Count != 4 || summary.Synced.Bytes != 1024+4096+512+256 {
		t.Fatalf("unexpected summary=%+v err=%v", summary, err)
	}
	if err = repo.Execute(ctx, `UPDATE game_media_tab SET status='deleted',active_slot=NULL,updated_at_ms=$2
 WHERE id=$1 AND status='active'`, mediaID, now+1000); err != nil {
		t.Fatalf("soft-delete media ref: %v", err)
	}
	fp2, counts2, err := repo.LibraryStateFingerprint(ctx)
	if err != nil || fp2 == fp1 || counts2.Files != 3 {
		t.Fatalf("expected fingerprint change: fp1=%q fp2=%q counts2=%+v err=%v", fp1, fp2, counts2, err)
	}
}

func TestListBackupObjectsCapsWindowAt2000(t *testing.T) {
	ctx := t.Context()
	repo := testsupport.Database(t)
	if err := repo.Execute(ctx, `INSERT INTO backup_object_tab (
 storage_key,source_table,owner_id,display_name,plain_size_bytes,plain_sha256,
 chunk_size_bytes,chunk_count,uploaded_chunks,encryption_scheme,key_id,wrapped_dek,
 remote_prefix,status,attempt_count,next_retry_at_ms,last_error,synced_at_ms,deleted_at_ms,
 created_at_ms,updated_at_ms
) SELECT
 'games/00000000-0000-0000-0000-000000000001/'||lpad(g::text,12,'0'),
 'game_file_tab','00000000-0000-0000-0000-000000000001','Game '||g,1024,'sha',
 134217728,1,1,'aes256gcm-stream-v1','0123456789abcdef',E'\\x01','retrom/blobs/aa/'||g,
 'synced',0,0,'',1700000000000+g,NULL,1700000000000+g,1700000000000+g
 FROM generate_series(1, 2005) AS g`); err != nil {
		t.Fatalf("seed 2005 backup objects: %v", err)
	}
	firstPage, err := repo.ListBackupObjects(ctx, model.BackupObjectQuery{
		Status: model.BackupStatusSynced, SourceTable: "game_file_tab", Limit: 30, Offset: 0,
	})
	if err != nil || firstPage.Total != 2000 || !firstPage.Truncated || len(firstPage.Items) != 30 {
		t.Fatalf("unexpected first page: total=%d truncated=%v len=%d err=%v",
			firstPage.Total, firstPage.Truncated, len(firstPage.Items), err)
	}
	lastPage, err := repo.ListBackupObjects(ctx, model.BackupObjectQuery{Limit: 30, Offset: 1990})
	if err != nil || lastPage.Total != 2000 || !lastPage.Truncated || len(lastPage.Items) != 10 {
		t.Fatalf("expected last window page clamped to 10 items, got len=%d total=%d err=%v",
			len(lastPage.Items), lastPage.Total, err)
	}
	if _, err = repo.ListBackupObjects(ctx, model.BackupObjectQuery{Limit: 30, Offset: 2000}); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("expected ErrInvalid for offset=2000, got %v", err)
	}
}
