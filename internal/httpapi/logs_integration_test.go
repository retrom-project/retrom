//go:build integration

package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/remotestore"
	"retrom/internal/service/accounts"
	"retrom/internal/service/applogs"
	"retrom/internal/service/backup"
	"retrom/internal/storage"
	"retrom/internal/testsupport"
)

var errSimulatedS3Down = fmt.Errorf("dial tcp 127.0.0.1:19455: connect: connection refused: %w",
	remotestore.ErrRemoteUnavailable)

type failingRemoteStore struct{}

func (failingRemoteStore) PutObject(context.Context, string, io.Reader, int64) (string, error) {
	return "", errSimulatedS3Down
}

func (failingRemoteStore) GetObject(context.Context, string) (io.ReadCloser, int64, error) {
	return nil, 0, errSimulatedS3Down
}

func (failingRemoteStore) HeadObject(context.Context, string) (remotestore.ObjectInfo, error) {
	return remotestore.ObjectInfo{}, errSimulatedS3Down
}

func (failingRemoteStore) DeleteObject(context.Context, string) error {
	return errSimulatedS3Down
}

func (failingRemoteStore) ListObjects(context.Context, string) ([]remotestore.ObjectInfo, error) {
	return nil, errSimulatedS3Down
}

func TestAdminLogsHTTPAuthBackupPersistenceAndSummary(t *testing.T) {
	f := testsupport.Library(t)
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	stored, err := store.Write(t.Context(), "games", f.Game.ID, strings.NewReader("ROM-BYTES"), 1024)
	if err != nil {
		t.Fatal(err)
	}
	f.Game.ContentHash = stored.SHA256
	f.Game.Files[0].StorageKey = stored.Key
	f.Game.Files[0].SizeBytes = stored.Size
	f.Game.Files[0].SHA256 = stored.SHA256
	f.Publish(t)

	adminTok, memberTok := seedAdminAndMemberTokens(t, f.Repository, f.Principal.User.ID)
	nowFn := func() time.Time { return time.UnixMilli(1900000000000) }
	logSvc := &applogs.Service{Repository: f.Repository, Now: nowFn}
	cfg := testHTTPBackupConfig(t)
	cfg.ChunkSizeBytes = 16 * 1024 * 1024
	mgr := backup.NewManager(cfg, f.Repository, store, failingRemoteStore{}, nowFn)
	mgr.BaseCtx = t.Context()
	mgr.Logs = logSvc
	t.Cleanup(mgr.Wait)

	srv := &Server{
		Accounts:   &accounts.Service{Repository: f.Repository, Now: func() time.Time { return time.UnixMilli(2000) }},
		Storage:    store,
		Backup:     mgr,
		AppLogs:    logSvc,
		Origin:     "http://localhost:4000",
		CookieName: "retrom_session",
	}
	handler, err := srv.Handler()
	if err != nil {
		t.Fatal(err)
	}

	assertLogsAuthAndValidation(t, handler, adminTok, memberTok)
	assertBackupFailureRecordedAndVisibleInLogsAPI(t, handler, mgr, adminTok, stored.Key)
	assertUnreachableSnapshotsReturns503AndLogs(t, handler, adminTok)
}

func seedAdminAndMemberTokens(t *testing.T, repo *persistence.Repository, adminID string) (string, string) {
	t.Helper()
	member := model.User{
		ID: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", Username: "logmember",
		DisplayName: "Log Member", Role: "user", Status: "active",
	}
	if err := repo.CreateUser(t.Context(), member, "test-hash", 1000); err != nil {
		t.Fatal(err)
	}
	adminTok := "log-admin-" + adminID
	memberTok := "log-member-" + member.ID
	if err := repo.CreateSession(
		t.Context(), "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", adminID, adminTok, 1000,
	); err != nil {
		t.Fatal(err)
	}
	if err := repo.CreateSession(
		t.Context(), "cccccccc-cccc-cccc-cccc-cccccccccccc", member.ID, memberTok, 1000,
	); err != nil {
		t.Fatal(err)
	}
	return adminTok, memberTok
}

func assertLogsAuthAndValidation(t *testing.T, h http.Handler, adminTok, memberTok string) {
	t.Helper()
	for _, path := range []string{"/api/v1/admin/logs", "/api/v1/admin/logs/summary"} {
		if rec := doBackupReq(t, h, http.MethodGet, path, "", "", nil); rec.Code != 401 {
			t.Fatalf("%s expected 401, got %d", path, rec.Code)
		}
		if rec := doBackupReq(t, h, http.MethodGet, path, memberTok, "", nil); rec.Code != 403 {
			t.Fatalf("%s expected 403 for member, got %d", path, rec.Code)
		}
	}
	for _, bad := range []string{
		"/api/v1/admin/logs?catalog=bogus",
		"/api/v1/admin/logs?offset=2000",
		"/api/v1/admin/logs/summary?windowMinutes=0",
	} {
		if rec := doBackupReq(t, h, http.MethodGet, bad, adminTok, "", nil); rec.Code != 400 {
			t.Fatalf("%s expected 400, got %d body=%s", bad, rec.Code, rec.Body.String())
		}
	}
}

func assertBackupFailureRecordedAndVisibleInLogsAPI(t *testing.T, h http.Handler,
	mgr *backup.Manager, adminTok, gameKey string,
) {
	t.Helper()
	// Sync cycle fails uploading the ROM to the unreachable S3 endpoint.
	_ = mgr.RunSyncCycle(t.Context())
	assertBackupLogSummary(t, h, adminTok)
	assertBackupLogListAndPauseReset(t, h, adminTok, gameKey)
}

func assertBackupLogSummary(t *testing.T, h http.Handler, adminTok string) {
	t.Helper()
	sumRec := doBackupReq(t, h, http.MethodGet, "/api/v1/admin/logs/summary", adminTok, "", nil)
	var sumResp model.AppLogSummaryResponse
	if sumRec.Code != 200 || json.Unmarshal(sumRec.Body.Bytes(), &sumResp) != nil {
		t.Fatalf("unexpected logs summary: code=%d body=%s", sumRec.Code, sumRec.Body.String())
	}
	if sumResp.WindowMinutes != 60 || len(sumResp.Items) != 1 ||
		sumResp.Items[0].Catalog != model.AppLogCatalogBackup || sumResp.Items[0].ErrorCount < 1 {
		t.Fatalf("unexpected logs summary payload: %+v", sumResp)
	}
}

func assertBackupLogListAndPauseReset(t *testing.T, h http.Handler, adminTok, gameKey string) {
	t.Helper()
	listRec := doBackupReq(t, h, http.MethodGet,
		"/api/v1/admin/logs?catalog=backup&level=error&q=connection%20refused", adminTok, "", nil)
	var page model.AppLogPage
	if listRec.Code != 200 || json.Unmarshal(listRec.Body.Bytes(), &page) != nil || len(page.Items) < 1 {
		t.Fatalf("unexpected logs list: code=%d page=%+v body=%s", listRec.Code, page, listRec.Body.String())
	}
	entry := page.Items[0]
	if entry.Catalog != model.AppLogCatalogBackup || entry.EventCode != "upload_failed" ||
		entry.TargetKey != gameKey || !strings.Contains(entry.Detail, "connection refused") {
		t.Fatalf("unexpected recorded backup log entry: %+v", entry)
	}
	// Pausing sync clears stale in-memory lastSyncError while persisted logs remain queryable.
	ctrlRec := doBackupReq(t, h, http.MethodPatch, "/api/v1/admin/backup/control",
		adminTok, "application/json", strings.NewReader(`{"syncEnabled":false}`))
	var st model.BackupStatusResponse
	if ctrlRec.Code != 200 || json.Unmarshal(ctrlRec.Body.Bytes(), &st) != nil || st.LastSyncError != "" {
		t.Fatalf("expected cleared lastSyncError after pause, code=%d st=%+v", ctrlRec.Code, st)
	}
}

func assertUnreachableSnapshotsReturns503AndLogs(t *testing.T, h http.Handler, adminTok string) {
	t.Helper()
	snapRec := doBackupReq(t, h, http.MethodGet, "/api/v1/admin/backup/snapshots", adminTok, "", nil)
	if snapRec.Code != 503 || !strings.Contains(snapRec.Body.String(), "BACKUP_REMOTE_UNAVAILABLE") {
		t.Fatalf("expected 503 BACKUP_REMOTE_UNAVAILABLE for unreachable S3 snapshots, got %d body=%s",
			snapRec.Code, snapRec.Body.String())
	}
	listRec := doBackupReq(t, h, http.MethodGet,
		"/api/v1/admin/logs?catalog=backup&q=snapshot_list_failed", adminTok, "", nil)
	var page model.AppLogPage
	if listRec.Code != 200 || json.Unmarshal(listRec.Body.Bytes(), &page) != nil || len(page.Items) != 1 {
		t.Fatalf("expected persisted snapshot_list_failed log, code=%d page=%+v body=%s",
			listRec.Code, page, listRec.Body.String())
	}
}
