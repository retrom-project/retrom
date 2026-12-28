//go:build integration

package persistence_test

import (
	"encoding/json"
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

func assertFingerprintAndResolve(t *testing.T, repo *persistence.Repository, _, gameID, mediaID string, now int64) {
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
	if err = repo.ResolveBrokenLibraryRef(ctx, model.BackupResolveAction{
		SourceTable: "game_media_tab", RowID: mediaID, OwnerID: gameID, Action: "delete_ref",
	}, now+1000); err != nil {
		t.Fatalf("resolve media ref: %v", err)
	}
	fp2, counts2, err := repo.LibraryStateFingerprint(ctx)
	if err != nil || fp2 == fp1 || counts2.Files != 3 {
		t.Fatalf("expected fingerprint change: fp1=%q fp2=%q counts2=%+v err=%v", fp1, fp2, counts2, err)
	}
}
