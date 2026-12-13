//go:build integration

package backup

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/storage"
	"retrom/internal/testsupport"
)

type activeDurableFixture struct {
	repo       *persistence.Repository
	store      *storage.Store
	gameFile   storage.File
	originInfo *model.OriginGameInfo
	media      storage.File
	bios       storage.File
	save       storage.File
	screenshot storage.File
}

func TestVerifyCoversAllActiveDurableTypesAndDetectsCorruption(t *testing.T) {
	fx := seedActiveDurableFixture(t)
	svc := Service{Repository: fx.repo, Storage: fx.store}
	assertCleanVerify(t, svc, 6)
	assertCorruptionDetected(t, svc, fx)
}

func assertCleanVerify(t *testing.T, svc Service, wantFiles int64) {
	t.Helper()
	fast, err := svc.Verify(t.Context(), "", false)
	if err != nil || !fast.OK || fast.CheckedFiles != wantFiles {
		t.Fatalf("fast verify=%+v err=%v", fast, err)
	}
	deep, err := svc.Verify(t.Context(), "", true)
	if err != nil || !deep.OK || deep.CheckedFiles != wantFiles || deep.VerifiedBytes <= 0 {
		t.Fatalf("deep verify=%+v err=%v", deep, err)
	}
}

func assertCorruptionDetected(t *testing.T, svc Service, fx activeDurableFixture) {
	t.Helper()
	mediaAbs, err := fx.store.Absolute(fx.media.Key)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(mediaAbs, []byte("corrupted-m"), 0o600); err != nil {
		t.Fatal(err)
	}
	if report, verifyErr := svc.Verify(t.Context(), "", false); verifyErr != nil || !report.OK {
		t.Fatalf("same-length corruption unexpected fast failure: report=%+v err=%v", report, verifyErr)
	}
	report, err := svc.Verify(t.Context(), "", true)
	if !errors.Is(err, ErrVerificationFailed) || report.CorruptedFiles != 1 || report.OK {
		t.Fatalf("sha256 verify=%+v err=%v want ErrVerificationFailed", report, err)
	}
	if err = os.WriteFile(mediaAbs, []byte("short"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err = fx.store.Remove(fx.bios.Key); err != nil {
		t.Fatal(err)
	}
	report, err = svc.Verify(t.Context(), "", false)
	if !errors.Is(err, ErrVerificationFailed) || report.MissingFiles != 1 || report.CorruptedFiles != 1 {
		t.Fatalf("fast corruption report=%+v err=%v", report, err)
	}
}

func TestTwoPassSnapshotVerifiesAfterLiveDeletesAndConcurrentWrites(t *testing.T) {
	fx := seedActiveDurableFixture(t)
	svc := Service{Repository: fx.repo, Storage: fx.store}
	snapDir := filepath.Join(fx.store.DataRoot(), "backup-snapshot", "current")

	if _, err := svc.Snapshot(t.Context(), snapDir, storage.SnapshotPhasePin); err != nil {
		t.Fatal(err)
	}
	// Add a brand-new BIOS row before finalize and immediately delete the previously pinned save on disk.
	extraBios, err := fx.store.Write(t.Context(), "bios", uuid.NewString(), strings.NewReader("extra-bios"), 1024)
	if err != nil {
		t.Fatal(err)
	}
	if err = fx.repo.WriteBios(t.Context(), model.BiosFile{
		ID: uuid.NewString(), RequirementKey: "firmware/extra.bin", Filename: "extra.bin",
		StorageKey: extraBios.Key, SHA256: extraBios.SHA256, SizeBytes: extraBios.Size,
	}, time.Now().UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if err = fx.store.Remove(fx.save.Key); err != nil {
		t.Fatal(err)
	}
	if _, err = svc.Snapshot(t.Context(), snapDir, storage.SnapshotPhaseFinalize); err != nil {
		t.Fatal(err)
	}

	// Live managed/ is now missing fx.save, while the frozen snapshot/durable/ has BOTH pinned old + new files.
	if _, err = svc.Verify(t.Context(), "", false); !errors.Is(err, ErrVerificationFailed) {
		t.Fatalf("live verify should notice deleted save: err=%v", err)
	}
	report, err := svc.Verify(t.Context(), filepath.Join(snapDir, "durable"), true)
	if err != nil || !report.OK || report.CheckedFiles != 7 {
		t.Fatalf("snapshot verify=%+v err=%v want ok checked=7", report, err)
	}
}

func seedActiveDurableFixture(t *testing.T) activeDurableFixture {
	t.Helper()
	f := testsupport.Library(t)
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if closeErr := store.Close(); closeErr != nil {
			t.Error(closeErr)
		}
	})
	now := time.Now().UnixMilli()
	gameFile, err := store.Write(t.Context(), "games", f.Game.ID, strings.NewReader("game-payload"), 1024)
	if err != nil {
		t.Fatal(err)
	}
	opID := uuid.NewString()
	stagedOrigin, err := store.Stage(t.Context(), opID, strings.NewReader("origin-archive"))
	if err != nil {
		t.Fatal(err)
	}
	originInfo, err := store.PublishOrigin(t.Context(), f.Game.ID, f.Game.Files[0].ID, "orig.zip", stagedOrigin)
	if err != nil {
		t.Fatal(err)
	}
	if err = store.RemoveTemporary("temporary/" + opID); err != nil {
		t.Fatal(err)
	}
	f.Game.Files[0].StorageKey = gameFile.Key
	f.Game.Files[0].SHA256 = gameFile.SHA256
	f.Game.Files[0].SizeBytes = gameFile.Size
	f.Game.Files[0].ExtInfo = model.GameFileTabExtInfo{
		ConversionInfo: &model.GameFileConversionInfo{OriginInfo: originInfo},
	}
	f.Publish(t)

	media, err := store.Write(t.Context(), "games", f.Game.ID, strings.NewReader("media-bytes"), 1024)
	if err != nil {
		t.Fatal(err)
	}
	bios, err := store.Write(t.Context(), "bios", uuid.NewString(), strings.NewReader("bios-payload"), 1024)
	if err != nil {
		t.Fatal(err)
	}
	saveID := uuid.NewString()
	save, err := store.Write(t.Context(), "saves", saveID, strings.NewReader("save-payload"), 1024)
	if err != nil {
		t.Fatal(err)
	}
	shot, err := store.Write(t.Context(), "saves", saveID, strings.NewReader("shot-bytes"), 1024)
	if err != nil {
		t.Fatal(err)
	}
	if err = f.Repository.Transaction(t.Context(), func(tx *persistence.Repository) error {
		if insertErr := tx.InsertMedia(t.Context(), f.Game.ID, model.Media{
			ID: uuid.NewString(), Kind: "cover", StorageKey: media.Key,
			SHA256: media.SHA256, SizeBytes: media.Size, MediaType: "image/png",
		}, now); insertErr != nil {
			return insertErr
		}
		if biosErr := tx.WriteBios(t.Context(), model.BiosFile{
			ID: uuid.NewString(), RequirementKey: "firmware/test.bin", Filename: "test.bin",
			StorageKey: bios.Key, SHA256: bios.SHA256, SizeBytes: bios.Size,
		}, now); biosErr != nil {
			return biosErr
		}
		return tx.WriteSave(t.Context(), model.Save{
			ID: saveID, UserID: f.Principal.User.ID, Game: model.Game{ID: f.Game.ID},
			Kind: "checkpoint", Name: "Active save", LastCommitID: uuid.NewString(),
			StorageKey: save.Key, PayloadHash: save.SHA256, SizeBytes: save.Size, ScreenshotKey: shot.Key,
		}, now, true)
	}); err != nil {
		t.Fatal(err)
	}
	return activeDurableFixture{
		repo: f.Repository, store: store, gameFile: gameFile, originInfo: originInfo,
		media: media, bios: bios, save: save, screenshot: shot,
	}
}
