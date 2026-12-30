//go:build integration

package httpapi

import (
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"retrom/internal/format/backupcrypto"
	"retrom/internal/model"
	"retrom/internal/remotestore"
	"retrom/internal/service/accounts"
	"retrom/internal/service/backup"
	"retrom/internal/storage"
	"retrom/internal/testsupport"
)

type backupHTTPFixture struct {
	gameKey   string
	store     *storage.Store
	mgr       *backup.Manager
	handler   http.Handler
	adminTok  string
	memberTok string
}

func testHTTPBackupConfig(t *testing.T) model.BackupConfig {
	t.Helper()
	master, err := backupcrypto.ParseMasterKey("fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210")
	if err != nil {
		t.Fatal(err)
	}
	return model.BackupConfig{
		Enabled: true, S3Configured: true, SyncEnabled: true,
		Endpoint: "http://127.0.0.1:9000", Region: "auto",
		Bucket: "retrom-http-test", AccessKeyID: "ak", SecretAccessKey: "sk",
		Prefix: "retrom", ForcePathStyle: true, MasterKey: master, KeyID: backupcrypto.KeyID(master),
		ChunkSizeBytes: 64 * 1024, SyncInterval: 5 * time.Minute, Concurrency: 2,
		SnapshotIntervalDays: 7, SnapshotKeep: 5, GCGraceDays: 30,
	}
}

func setupBackupHTTPFixture(t *testing.T, remote remotestore.Store, enabled bool) backupHTTPFixture {
	t.Helper()
	f := testsupport.Library(t)
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	stored, err := store.Write(t.Context(), "games", f.Game.ID, strings.NewReader("NES-ROM-DATA-FOR-BACKUP"), 1024)
	if err != nil {
		t.Fatal(err)
	}
	f.Game.ContentHash = stored.SHA256
	f.Game.Files[0].StorageKey = stored.Key
	f.Game.Files[0].SizeBytes = stored.Size
	f.Game.Files[0].SHA256 = stored.SHA256
	f.Publish(t)

	member := model.User{
		ID: uuid.NewString(), Username: "backupmember", DisplayName: "Member", Role: "user", Status: "active",
	}
	if err = f.Repository.CreateUser(t.Context(), member, "test-hash", 1000); err != nil {
		t.Fatal(err)
	}
	adminTok := "bk-admin-" + f.Principal.User.ID
	memberTok := "bk-member-" + member.ID
	if err = f.Repository.CreateSession(t.Context(), uuid.NewString(), f.Principal.User.ID, adminTok, 1000); err != nil {
		t.Fatal(err)
	}
	if err = f.Repository.CreateSession(t.Context(), uuid.NewString(), member.ID, memberTok, 1000); err != nil {
		t.Fatal(err)
	}

	var cfg model.BackupConfig
	if enabled {
		cfg = testHTTPBackupConfig(t)
	}
	mgr := backup.NewManager(cfg, f.Repository, store, remote, func() time.Time { return time.UnixMilli(2000000000000) })
	mgr.BaseCtx = t.Context()
	t.Cleanup(mgr.Wait)

	srv := &Server{
		Accounts:   &accounts.Service{Repository: f.Repository, Now: func() time.Time { return time.UnixMilli(2000) }},
		Storage:    store,
		Backup:     mgr,
		Origin:     "http://localhost:4000",
		CookieName: "retrom_session",
	}
	handler, err := srv.Handler()
	if err != nil {
		t.Fatal(err)
	}
	return backupHTTPFixture{
		gameKey: stored.Key, store: store, mgr: mgr, handler: handler,
		adminTok: adminTok, memberTok: memberTok,
	}
}

func setupEmptyBackupHTTPFixture(t *testing.T, remote remotestore.Store) backupHTTPFixture {
	t.Helper()
	repo := testsupport.Database(t)
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	admin := model.User{
		ID: uuid.NewString(), Username: "freshadmin", DisplayName: "Fresh Admin", Role: "admin", Status: "active",
	}
	if err = repo.CreateUser(t.Context(), admin, "test-hash", 1000); err != nil {
		t.Fatal(err)
	}
	adminTok := "fresh-admin-" + admin.ID
	if err = repo.CreateSession(t.Context(), uuid.NewString(), admin.ID, adminTok, 1000); err != nil {
		t.Fatal(err)
	}
	mgr := backup.NewManager(testHTTPBackupConfig(t), repo, store, remote,
		func() time.Time { return time.UnixMilli(2000000000000) })
	mgr.BaseCtx = t.Context()
	t.Cleanup(mgr.Wait)

	srv := &Server{
		Accounts:   &accounts.Service{Repository: repo, Now: func() time.Time { return time.UnixMilli(2000) }},
		Storage:    store,
		Backup:     mgr,
		Origin:     "http://localhost:4000",
		CookieName: "retrom_session",
	}
	handler, err := srv.Handler()
	if err != nil {
		t.Fatal(err)
	}
	return backupHTTPFixture{store: store, mgr: mgr, handler: handler, adminTok: adminTok}
}

func doBackupReq(t *testing.T, h http.Handler, method, target, token, contentType string, body io.Reader,
) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequestWithContext(t.Context(), method, target, body)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if method != http.MethodGet && method != http.MethodHead {
		req.Header.Set("Origin", "http://localhost:4000")
		if token != "" {
			req.Header.Set("X-Retrom-Csrf", csrf(token))
		}
	}
	if token != "" {
		req.AddCookie(&http.Cookie{Name: "retrom_session", Value: token})
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestBackupHTTPAuthDisabledAndEndToEndFlow(t *testing.T) {
	remote := remotestore.NewMemory()
	src := setupBackupHTTPFixture(t, remote, true)

	assertBackupAuthBoundaries(t, src)
	downloaded := assertSyncSnapshotAndDownload(t, src)
	assertUploadPreviewAndRestore(t, remote, src.gameKey, downloaded)
	assertRemoteGCAndObjectWindow(t, src)
	assertDisabledBackupEndpoints(t)
}

func assertBackupAuthBoundaries(t *testing.T, src backupHTTPFixture) {
	t.Helper()
	if rec := doBackupReq(t, src.handler, http.MethodGet, "/api/v1/admin/backup/status", "", "", nil); rec.Code != 401 {
		t.Fatalf("expected 401 unauthenticated, got %d", rec.Code)
	}
	if rec := doBackupReq(t, src.handler, http.MethodGet, "/api/v1/admin/backup/status",
		src.memberTok, "", nil); rec.Code != 403 {
		t.Fatalf("expected 403 for member, got %d", rec.Code)
	}
}

func assertSyncSnapshotAndDownload(t *testing.T, src backupHTTPFixture) []byte {
	t.Helper()
	if err := src.mgr.RunSyncCycle(t.Context()); err != nil {
		t.Fatal(err)
	}
	statusRec := doBackupReq(t, src.handler, http.MethodGet, "/api/v1/admin/backup/status", src.adminTok, "", nil)
	if statusRec.Code != 200 {
		t.Fatalf("status=%d body=%s", statusRec.Code, statusRec.Body.String())
	}
	var statusResp model.BackupStatusResponse
	if err := json.Unmarshal(statusRec.Body.Bytes(), &statusResp); err != nil ||
		!statusResp.Enabled || statusResp.Summary.Synced.Count != 1 || statusResp.LatestSnapshot == nil {
		t.Fatalf("unexpected status: %+v err=%v", statusResp, err)
	}
	objRec := doBackupReq(t, src.handler, http.MethodGet, "/api/v1/admin/backup/objects?status=synced&limit=10",
		src.adminTok, "", nil)
	var objPage model.BackupObjectPage
	if objRec.Code != 200 || json.Unmarshal(objRec.Body.Bytes(), &objPage) != nil ||
		objPage.Total != 1 || objPage.Truncated {
		t.Fatalf("unexpected objects=%d page=%+v", objRec.Code, objPage)
	}
	createSnapRec := doBackupReq(t, src.handler, http.MethodPost, "/api/v1/admin/backup/snapshots",
		src.adminTok, "", nil)
	var snapMeta model.BackupSnapshotMeta
	if createSnapRec.Code != 201 || json.Unmarshal(createSnapRec.Body.Bytes(), &snapMeta) != nil {
		t.Fatalf("create snapshot=%d body=%s", createSnapRec.Code, createSnapRec.Body.String())
	}
	dlRec := doBackupReq(t, src.handler, http.MethodGet,
		"/api/v1/admin/backup/snapshots/"+snapMeta.SnapshotID+"/download", src.adminTok, "", nil)
	if dlRec.Code != 200 || dlRec.Body.Len() == 0 {
		t.Fatalf("download snapshot=%d len=%d", dlRec.Code, dlRec.Body.Len())
	}
	return append([]byte(nil), dlRec.Body.Bytes()...)
}

func assertUploadPreviewAndRestore(t *testing.T, remote remotestore.Store, gameKey string, downloaded []byte) {
	t.Helper()
	dst := setupEmptyBackupHTTPFixture(t, remote)
	var mp bytes.Buffer
	mw := multipart.NewWriter(&mp)
	part, err := mw.CreateFormFile("file", "backup.retrom-snap")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = part.Write(downloaded); err != nil {
		t.Fatal(err)
	}
	_ = mw.Close()

	prevRec := doBackupReq(t, dst.handler, http.MethodPost, "/api/v1/admin/backup/restore/preview-upload",
		dst.adminTok, mw.FormDataContentType(), &mp)
	var preview model.BackupRestorePreview
	if prevRec.Code != 200 || json.Unmarshal(prevRec.Body.Bytes(), &preview) != nil ||
		!preview.KeyMatches || preview.UploadToken == "" || preview.Counts.Games != 1 {
		t.Fatalf("unexpected preview-upload=%d preview=%+v", prevRec.Code, preview)
	}
	startBody, _ := json.Marshal(map[string]any{
		"uploadToken":            preview.UploadToken,
		"skipMissingAttachments": true,
	})
	startRec := doBackupReq(t, dst.handler, http.MethodPost, "/api/v1/admin/backup/restore/start",
		dst.adminTok, "application/json", bytes.NewReader(startBody))
	if startRec.Code != 202 {
		t.Fatalf("restore/start=%d body=%s", startRec.Code, startRec.Body.String())
	}
	dst.mgr.Wait()
	dstStatusRec := doBackupReq(t, dst.handler, http.MethodGet, "/api/v1/admin/backup/status", dst.adminTok, "", nil)
	var dstStatus model.BackupStatusResponse
	if err = json.Unmarshal(dstStatusRec.Body.Bytes(), &dstStatus); err != nil ||
		dstStatus.Task.Status != model.BackupTaskStateCompleted || dstStatus.Task.FailedItems != 0 {
		t.Fatalf("expected completed restore, got %+v err=%v", dstStatus.Task, err)
	}
	if _, err = dst.store.Read(gameKey); err != nil {
		t.Fatalf("expected restored ROM file on dst.store: %v", err)
	}
	assertTaskDismissEndpoint(t, dst)
}

func assertTaskDismissEndpoint(t *testing.T, dst backupHTTPFixture) {
	t.Helper()
	dismissRec := doBackupReq(t, dst.handler, http.MethodPost, "/api/v1/admin/backup/task/dismiss",
		dst.adminTok, "", nil)
	if dismissRec.Code != 204 {
		t.Fatalf("task/dismiss=%d body=%s", dismissRec.Code, dismissRec.Body.String())
	}
	afterDismiss := doBackupReq(t, dst.handler, http.MethodGet, "/api/v1/admin/backup/status", dst.adminTok, "", nil)
	var afterStatus model.BackupStatusResponse
	if err := json.Unmarshal(afterDismiss.Body.Bytes(), &afterStatus); err != nil ||
		afterStatus.Task.Status != model.BackupTaskStateIdle {
		t.Fatalf("expected idle task after dismiss, got %+v err=%v", afterStatus.Task, err)
	}
}

func assertRemoteGCAndObjectWindow(t *testing.T, src backupHTTPFixture) {
	t.Helper()
	gcRec := doBackupReq(t, src.handler, http.MethodPost, "/api/v1/admin/backup/gc",
		src.adminTok, "application/json", strings.NewReader(`{"dryRun":true}`))
	if gcRec.Code != 200 {
		t.Fatalf("gc=%d body=%s", gcRec.Code, gcRec.Body.String())
	}
	overCap := doBackupReq(t, src.handler, http.MethodGet, "/api/v1/admin/backup/objects?offset=2000&limit=30",
		src.adminTok, "", nil)
	if overCap.Code != 400 {
		t.Fatalf("expected 400 for offset >= 2000, got %d body=%s", overCap.Code, overCap.Body.String())
	}
}

func assertDisabledBackupEndpoints(t *testing.T) {
	t.Helper()
	dis := setupBackupHTTPFixture(t, nil, false)
	if rec := doBackupReq(t, dis.handler, http.MethodGet, "/api/v1/admin/backup/status",
		dis.adminTok, "", nil); rec.Code != 200 {
		t.Fatalf("disabled status=%d", rec.Code)
	}
	if rec := doBackupReq(t, dis.handler, http.MethodPost, "/api/v1/admin/backup/sync",
		dis.adminTok, "application/json", strings.NewReader(`{}`)); rec.Code != 503 {
		t.Fatalf("expected 503 for disabled backup sync, got %d", rec.Code)
	}
	assertHTTPKVConfigAndControlEndpoints(t, dis)
}

func assertHTTPKVConfigAndControlEndpoints(t *testing.T, dis backupHTTPFixture) {
	t.Helper()
	mem := remotestore.NewMemory()
	dis.mgr.StoreFactory = func(_ remotestore.S3Config) (remotestore.Store, error) { return mem, nil }
	assertHTTPS3TestAndSave(t, dis)
	assertHTTPBackupConfigAndControl(t, dis)
}

func assertHTTPS3TestAndSave(t *testing.T, dis backupHTTPFixture) {
	t.Helper()
	s3Payload := `{"endpoint":"https://s3.example.com","region":"auto","bucket":"http-kv","prefix":"retrom","forcePathStyle":true,"accessKeyId":"ak1","secretAccessKey":"sk1-hidden"}`
	if rec := doBackupReq(t, dis.handler, http.MethodPut, "/api/v1/admin/backup/s3",
		dis.memberTok, "application/json", strings.NewReader(s3Payload)); rec.Code != 403 {
		t.Fatalf("expected 403 for member PUT /s3, got %d", rec.Code)
	}
	testRec := doBackupReq(t, dis.handler, http.MethodPost, "/api/v1/admin/backup/s3/test",
		dis.adminTok, "application/json", strings.NewReader(s3Payload))
	var testRes model.BackupS3TestResult
	if testRec.Code != 200 || json.Unmarshal(testRec.Body.Bytes(), &testRes) != nil || !testRes.OK {
		t.Fatalf("s3/test=%d body=%s", testRec.Code, testRec.Body.String())
	}
	saveS3Rec := doBackupReq(t, dis.handler, http.MethodPut, "/api/v1/admin/backup/s3",
		dis.adminTok, "application/json", strings.NewReader(s3Payload))
	if saveS3Rec.Code != 200 || strings.Contains(saveS3Rec.Body.String(), "sk1-hidden") {
		t.Fatalf("PUT /s3=%d body=%s", saveS3Rec.Code, saveS3Rec.Body.String())
	}
}

func assertHTTPBackupConfigAndControl(t *testing.T, dis backupHTTPFixture) {
	t.Helper()
	cfgPayload := `{"encryptionKey":"fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210","chunkSizeMiB":128,"syncIntervalSeconds":300,"concurrency":2,"snapshotIntervalDays":7,"snapshotKeep":10,"gcGraceDays":30}`
	saveCfgRec := doBackupReq(t, dis.handler, http.MethodPut, "/api/v1/admin/backup/config",
		dis.adminTok, "application/json", strings.NewReader(cfgPayload))
	var st model.BackupStatusResponse
	if saveCfgRec.Code != 200 || json.Unmarshal(saveCfgRec.Body.Bytes(), &st) != nil ||
		!st.Enabled || st.Sync.Enabled || strings.Contains(saveCfgRec.Body.String(), "fedcba9876543210") {
		t.Fatalf("PUT /config=%d st=%+v body=%s", saveCfgRec.Code, st, saveCfgRec.Body.String())
	}
	if rec := doBackupReq(t, dis.handler, http.MethodPost, "/api/v1/admin/backup/sync",
		dis.adminTok, "application/json", strings.NewReader(`{}`)); rec.Code != 409 {
		t.Fatalf("expected 409 when sync paused, got %d body=%s", rec.Code, rec.Body.String())
	}
	ctrlRec := doBackupReq(t, dis.handler, http.MethodPatch, "/api/v1/admin/backup/control",
		dis.adminTok, "application/json", strings.NewReader(`{"syncEnabled":true,"uploadRateLimitBytesPerSec":5242880}`))
	if ctrlRec.Code != 200 || json.Unmarshal(ctrlRec.Body.Bytes(), &st) != nil ||
		!st.Sync.Enabled || st.UploadRateLimitBytesPerSec != 5242880 {
		t.Fatalf("PATCH /control=%d st=%+v body=%s", ctrlRec.Code, st, ctrlRec.Body.String())
	}
	if rec := doBackupReq(t, dis.handler, http.MethodPost, "/api/v1/admin/backup/sync",
		dis.adminTok, "application/json", strings.NewReader(`{}`)); rec.Code != 200 {
		t.Fatalf("expected 200 sync after enabling, got %d body=%s", rec.Code, rec.Body.String())
	}
	assertHTTPS3ImmutableAndDeleteFlow(t, dis)
}

func assertHTTPS3ImmutableAndDeleteFlow(t *testing.T, dis backupHTTPFixture) {
	t.Helper()
	s3Payload := `{"endpoint":"https://s3.example.com","region":"auto","bucket":"http-kv-2","prefix":"retrom","forcePathStyle":true,"accessKeyId":"ak1","secretAccessKey":"sk1"}`
	if rec := doBackupReq(t, dis.handler, http.MethodPut, "/api/v1/admin/backup/s3",
		dis.adminTok, "application/json", strings.NewReader(s3Payload)); rec.Code != 409 {
		t.Fatalf("expected 409 on PUT /s3 when already configured, got %d body=%s", rec.Code, rec.Body.String())
	}
	if rec := doBackupReq(t, dis.handler, http.MethodDelete, "/api/v1/admin/backup/s3",
		dis.memberTok, "", nil); rec.Code != 403 {
		t.Fatalf("expected 403 for member DELETE /s3, got %d", rec.Code)
	}
	if rec := doBackupReq(t, dis.handler, http.MethodDelete, "/api/v1/admin/backup/s3",
		dis.adminTok, "", nil); rec.Code != 409 {
		t.Fatalf("expected 409 on DELETE /s3 while sync enabled, got %d body=%s", rec.Code, rec.Body.String())
	}
	if rec := doBackupReq(t, dis.handler, http.MethodPatch, "/api/v1/admin/backup/control",
		dis.adminTok, "application/json", strings.NewReader(`{"syncEnabled":false}`)); rec.Code != 200 {
		t.Fatalf("pause before delete failed: %d body=%s", rec.Code, rec.Body.String())
	}
	delRec := doBackupReq(t, dis.handler, http.MethodDelete, "/api/v1/admin/backup/s3", dis.adminTok, "", nil)
	var st model.BackupStatusResponse
	if delRec.Code != 200 || json.Unmarshal(delRec.Body.Bytes(), &st) != nil || st.S3Configured {
		t.Fatalf("expected 200 and s3Configured=false after DELETE /s3, got %d body=%s", delRec.Code, delRec.Body.String())
	}
}

func TestBackupHTTPConcurrentGCAndSnapshotReturn409Busy(t *testing.T) {
	remote := remotestore.NewMemory()
	src := setupBackupHTTPFixture(t, remote, true)
	if err := src.mgr.RunSyncCycle(t.Context()); err != nil {
		t.Fatal(err)
	}

	enteredGC := make(chan struct{})
	releaseGC := make(chan struct{})
	var once sync.Once
	remote.GetHook = func(key string) error {
		if strings.Contains(key, "/snapshots/") {
			once.Do(func() { close(enteredGC) })
			<-releaseGC
		}
		return nil
	}

	gcDone := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		gcDone <- doBackupReq(t, src.handler, http.MethodPost, "/api/v1/admin/backup/gc",
			src.adminTok, "application/json", strings.NewReader(`{"dryRun":false}`))
	}()
	<-enteredGC

	snapRec := doBackupReq(t, src.handler, http.MethodPost, "/api/v1/admin/backup/snapshots",
		src.adminTok, "", nil)
	if snapRec.Code != http.StatusConflict || !strings.Contains(snapRec.Body.String(), "BACKUP_BUSY") {
		t.Fatalf("expected 409 BACKUP_BUSY for concurrent snapshot during GC, got %d body=%s",
			snapRec.Code, snapRec.Body.String())
	}

	close(releaseGC)
	gcRec := <-gcDone
	remote.GetHook = nil
	if gcRec.Code != http.StatusOK {
		t.Fatalf("expected GC to succeed after release, got %d body=%s", gcRec.Code, gcRec.Body.String())
	}
}
