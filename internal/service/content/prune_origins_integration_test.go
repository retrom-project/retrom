//go:build integration

package content

import (
	"errors"
	"fmt"
	"os"
	"path"
	"reflect"
	"strings"
	"testing"
	"time"

	"retrom/internal/model"
	"retrom/internal/persistence"
	filemaintenance "retrom/internal/service/files"
	"retrom/internal/storage"
	"retrom/internal/testsupport"

	"github.com/google/uuid"
)

func TestPruneOriginsDryRunAndApplyReclaimsDiskAndPreservesGameFacts(t *testing.T) {
	for _, withFingerprint := range []bool{false, true} {
		t.Run(map[bool]string{false: "clear ext_info", true: "preserve fingerprint"}[withFingerprint], func(t *testing.T) {
			runPruneOriginsLifecycleCase(t, withFingerprint)
		})
	}
}

func runPruneOriginsLifecycleCase(t *testing.T, withFingerprint bool) {
	t.Helper()
	s, f, originKey, originSize := pruneOriginFixture(t, withFingerprint)
	before, err := s.Repository.ContentSnapshot(t.Context(), f.Game.ID)
	if err != nil {
		t.Fatal(err)
	}
	assertPrunePreviewUnchanged(t, s, f.Game.ID, originKey, originSize, before)

	applied, err := s.PruneOrigins(t.Context(), f.Game.ID, true)
	if err != nil || applied.Status != "pruned" || applied.OriginFiles != 1 ||
		applied.OriginBytes != originSize || applied.ReclaimedBytes != originSize {
		t.Fatalf("apply=%+v err=%v", applied, err)
	}
	assertOriginAbsent(t, s.Storage, originKey)
	assertEmptyOriginDirsRemoved(t, s.Storage, f.Game.ID)

	after, err := s.Repository.ContentSnapshot(t.Context(), f.Game.ID)
	if err != nil {
		t.Fatal(err)
	}
	assertGamePreservedAfterPrune(t, s, before, after, withFingerprint)

	rerun, err := s.PruneOrigins(t.Context(), f.Game.ID, true)
	if err != nil || rerun.Status != "no_origin" || rerun.OriginFiles != 0 || rerun.ReclaimedBytes != 0 {
		t.Fatalf("rerun=%+v err=%v", rerun, err)
	}
}

func assertPrunePreviewUnchanged(t *testing.T, s *Service, gameID, originKey string,
	originSize int64, before persistence.ContentSnapshot,
) {
	t.Helper()
	preview, err := s.PruneOrigins(t.Context(), gameID, false)
	if err != nil || preview.Status != "candidate" || preview.OriginFiles != 1 ||
		preview.OriginBytes != originSize || preview.ReclaimedBytes != 0 {
		t.Fatalf("preview=%+v err=%v", preview, err)
	}
	afterPreview, err := s.Repository.ContentSnapshot(t.Context(), gameID)
	if err != nil || !reflect.DeepEqual(before, afterPreview) {
		t.Fatal("dry-run modified game state")
	}
	assertOriginPresent(t, s.Storage, originKey)
}

func TestPruneOriginsBatchPaginationAndLimit(t *testing.T) {
	s, f, _, originSize := pruneOriginFixture(t, false)
	seedPruneBatchGames(t, s, f)

	dryResults := collectPruneBatch(t, s, 10, false)
	if len(dryResults) != 2 {
		t.Fatalf("dry-run candidates=%+v want=2", dryResults)
	}
	for _, res := range dryResults {
		if res.Status != "candidate" || res.OriginBytes != originSize {
			t.Fatalf("unexpected dry-run row=%+v", res)
		}
	}

	firstBatch := collectPruneBatch(t, s, 1, true)
	secondBatch := collectPruneBatch(t, s, 10, true)
	if len(firstBatch) != 1 || firstBatch[0].Status != "pruned" ||
		len(secondBatch) != 1 || secondBatch[0].Status != "pruned" ||
		firstBatch[0].GameID == secondBatch[0].GameID {
		t.Fatalf("unexpected apply batches: first=%+v second=%+v", firstBatch, secondBatch)
	}
	if emptyBatch := collectPruneBatch(t, s, 10, true); len(emptyBatch) != 0 {
		t.Fatalf("remaining batch=%+v", emptyBatch)
	}
}

func seedPruneBatchGames(t *testing.T, s *Service, f testsupport.Fixture) {
	t.Helper()
	for i := range 2 {
		game := f.Game
		game.ID = uuid.NewString()
		game.ContentHash = fmt.Sprintf("prune-origin-%d", i)
		pkg, err := s.Storage.Write(t.Context(), "games", game.ID, strings.NewReader("pkg"), 1024)
		if err != nil {
			t.Fatal(err)
		}
		file := model.GameFile{
			ID: uuid.NewString(), Role: "content", LogicalKey: "startup.tjs",
			StorageKey: pkg.Key, SHA256: pkg.SHA256, SizeBytes: pkg.Size,
		}
		if i == 0 {
			file.ExtInfo.ConversionInfo = packTestOriginal(t, s.Storage, game.ID, file.ID)
		}
		game.Files = []model.GameFile{file}
		if err = s.Repository.CreateGame(t.Context(), f.Principal.User.ID, game, 1000); err != nil {
			t.Fatal(err)
		}
	}
}

func collectPruneBatch(t *testing.T, s *Service, limit int, apply bool) []PruneOriginResult {
	t.Helper()
	var results []PruneOriginResult
	if err := s.PruneOriginsBatch(t.Context(), "", limit, apply, func(res PruneOriginResult) error {
		results = append(results, res)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return results
}

func TestPruneOriginsMissingDiskFileClearsMetadata(t *testing.T) {
	s, f, originKey, _ := pruneOriginFixture(t, false)
	if err := s.Storage.Remove(originKey); err != nil {
		t.Fatal(err)
	}
	preview, err := s.PruneOrigins(t.Context(), f.Game.ID, false)
	if err != nil || preview.Status != "candidate" || preview.OriginFiles != 1 ||
		preview.MissingFiles != 1 || preview.OriginBytes != 0 {
		t.Fatalf("missing preview=%+v err=%v", preview, err)
	}
	applied, err := s.PruneOrigins(t.Context(), f.Game.ID, true)
	if err != nil || applied.Status != "pruned" || applied.OriginFiles != 1 ||
		applied.MissingFiles != 1 || applied.ReclaimedBytes != 0 {
		t.Fatalf("missing apply=%+v err=%v", applied, err)
	}
	files, err := s.Repository.GameFiles(t.Context(), f.Game.ID)
	if err != nil || len(files) != 1 || files[0].ExtInfo.ConversionInfo != nil {
		t.Fatalf("metadata not cleared: %+v err=%v", files, err)
	}
}

func TestPruneOriginsRejectsSymlinkAndStaleSnapshot(t *testing.T) {
	s, f, originKey, _ := pruneOriginFixture(t, false)
	stale, err := s.Repository.OriginGameSnapshot(t.Context(), f.Game.ID)
	if err != nil {
		t.Fatal(err)
	}
	stale.Version++
	err = s.Repository.Transaction(t.Context(), func(tx *persistence.Repository) error {
		return tx.ClearOriginMetadata(t.Context(), stale, originOwners(stale.Files), 6000)
	})
	if !errors.Is(err, model.ErrConflict) {
		t.Fatalf("stale snapshot accepted: %v", err)
	}

	absOrigin, err := s.Storage.Absolute(originKey)
	if err != nil {
		t.Fatal(err)
	}
	outside := path.Join(t.TempDir(), "do-not-delete")
	if err = os.WriteFile(outside, []byte("precious"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err = os.Remove(absOrigin); err != nil {
		t.Fatal(err)
	}
	if err = os.Symlink(outside, absOrigin); err != nil {
		t.Fatal(err)
	}
	if _, err = s.PruneOrigins(t.Context(), f.Game.ID, true); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("symlink attachment accepted: %v", err)
	}
	if _, statErr := os.Stat(outside); statErr != nil {
		t.Fatalf("symlink target was touched: %v", statErr)
	}
	files, err := s.Repository.GameFiles(t.Context(), f.Game.ID)
	if err != nil || files[0].ExtInfo.ConversionInfo == nil {
		t.Fatalf("metadata cleared despite symlink rejection: %+v err=%v", files, err)
	}
}

func TestPruneOriginsDiskRemovalFailureBecomesReclaimableOrphan(t *testing.T) {
	s, f, originKey, _ := pruneOriginFixture(t, false)
	parent, err := s.Storage.Absolute(path.Dir(originKey))
	if err != nil {
		t.Fatal(err)
	}
	if err = os.Chmod(parent, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if chmodErr := os.Chmod(parent, 0o700); chmodErr != nil && !errors.Is(chmodErr, os.ErrNotExist) {
			t.Error(chmodErr)
		}
	})
	if _, err = s.PruneOrigins(t.Context(), f.Game.ID, true); err == nil {
		t.Fatal("disk removal error was hidden")
	}
	files, err := s.Repository.GameFiles(t.Context(), f.Game.ID)
	if err != nil || files[0].ExtInfo.ConversionInfo != nil {
		t.Fatalf("metadata should be cleared before disk removal: %+v err=%v", files, err)
	}
	if err = os.Chmod(parent, 0o700); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	absOrigin, err := s.Storage.Absolute(originKey)
	if err != nil {
		t.Fatal(err)
	}
	oldTime := now.Add(-48 * time.Hour)
	if err = os.Chtimes(absOrigin, oldTime, oldTime); err != nil {
		t.Fatal(err)
	}
	cleaner := &filemaintenance.Service{
		Repository: s.Repository, Storage: s.Storage,
		Now: func() time.Time { return now }, Grace: 24 * time.Hour,
	}
	for range 8 {
		if err = cleaner.Sweep(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	assertOriginAbsent(t, s.Storage, originKey)
	assertOriginPresent(t, s.Storage, files[0].StorageKey)
}

func pruneOriginFixture(t *testing.T, withFingerprint bool) (*Service, testsupport.Fixture, string, int64) {
	t.Helper()
	s, f := packFixture(t)
	if _, err := s.PackExisting(t.Context(), f.Game.ID, true); err != nil {
		t.Fatal(err)
	}
	snapshot, err := s.Repository.ContentSnapshot(t.Context(), f.Game.ID)
	if err != nil {
		t.Fatal(err)
	}
	pkg := snapshot.Files[0]
	conversion := packTestOriginal(t, s.Storage, f.Game.ID, pkg.ID)
	if withFingerprint {
		conversion.Fingerprint = strings.Repeat("b", 64)
	}
	pkg.ExtInfo.ConversionInfo = conversion
	if err = s.Repository.Execute(t.Context(), "UPDATE game_file_tab SET ext_info=$2 WHERE id=$1", pkg.ID, pkg.ExtInfo); err != nil {
		t.Fatal(err)
	}
	return s, f, conversion.OriginInfo.StorageKey, conversion.OriginInfo.SizeBytes
}

func assertGamePreservedAfterPrune(t *testing.T, s *Service, before, after persistence.ContentSnapshot,
	withFingerprint bool,
) {
	t.Helper()
	assertSnapshotCoreUnchanged(t, before, after)
	assertPrunedExtInfo(t, after.Files[0].ExtInfo.ConversionInfo, withFingerprint)
	members, err := s.Repository.ContentFiles(t.Context(), after.Files)
	if err != nil || len(members) != 3 {
		t.Fatalf("runtime package members damaged: %d err=%v", len(members), err)
	}
	if err = s.Storage.ValidatePackageDirectory(t.Context(), after.Files[0], members); err != nil {
		t.Fatalf("runtime package validation failed: %v", err)
	}
}

func assertSnapshotCoreUnchanged(t *testing.T, before, after persistence.ContentSnapshot) {
	t.Helper()
	sameGame := after.Version == before.Version && after.Status == before.Status &&
		after.ContentHash == before.ContentHash && string(after.Config) == string(before.Config)
	sameFile := len(after.Files) == 1 && after.Files[0].ID == before.Files[0].ID &&
		after.Files[0].StorageKey == before.Files[0].StorageKey
	if !sameGame || !sameFile {
		t.Fatalf("prune altered game facts: before=%+v after=%+v", before, after)
	}
}

func assertPrunedExtInfo(t *testing.T, conversion *model.GameFileConversionInfo, withFingerprint bool) {
	t.Helper()
	if !withFingerprint {
		if conversion != nil {
			t.Fatalf("ext_info not cleared: %+v", conversion)
		}
		return
	}
	if conversion == nil || conversion.OriginInfo != nil || conversion.Fingerprint != strings.Repeat("b", 64) {
		t.Fatalf("fingerprint not preserved cleanly: %+v", conversion)
	}
}

func assertOriginPresent(t *testing.T, store *storage.Store, key string) {
	t.Helper()
	f, err := store.Read(key)
	if err != nil {
		t.Fatalf("expected file %s present: %v", key, err)
	}
	if err = f.Close(); err != nil {
		t.Fatal(err)
	}
}

func assertOriginAbsent(t *testing.T, store *storage.Store, key string) {
	t.Helper()
	f, err := store.Read(key)
	if f != nil {
		_ = f.Close()
	}
	if !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected file %s removed, err=%v", key, err)
	}
}

func assertEmptyOriginDirsRemoved(t *testing.T, store *storage.Store, gameID string) {
	t.Helper()
	dir, err := store.Absolute("games/" + gameID + "/origins")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(dir); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("empty origins directory remained: %v", err)
	}
}
