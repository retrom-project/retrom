//go:build integration

package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/andybalholm/brotli"
	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/runtimeclient"
	"retrom/internal/service/accounts"
	"retrom/internal/service/backup"
	"retrom/internal/service/library"
	"retrom/internal/service/runs"
	"retrom/internal/storage"
	"retrom/internal/testsupport"
)

type translationTestEnv struct {
	fixture     testsupport.Fixture
	store       *storage.Store
	runtime     *runtimeclient.Client
	server      *Server
	handler     http.Handler
	admin       model.User
	member      model.User
	softpalGame model.PreparedGame
	softpalDir  string
	nowMs       int64
}

func setupTranslationEnv(t *testing.T) *translationTestEnv {
	t.Helper()
	f := testsupport.Library(t)
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	nesStored, err := store.Write(t.Context(), "games", f.Game.ID, strings.NewReader("NES"), 1024)
	if err != nil {
		t.Fatal(err)
	}
	f.Game.ContentHash = nesStored.SHA256
	f.Game.Files[0].StorageKey = nesStored.Key
	f.Game.Files[0].SizeBytes = nesStored.Size
	f.Game.Files[0].SHA256 = nesStored.SHA256
	f.Publish(t)

	member := model.User{
		ID: uuid.NewString(), Username: "member", DisplayName: "Member", Role: "user", Status: "active",
	}
	if err = f.Repository.CreateUser(t.Context(), member, "test-hash", 1000); err != nil {
		t.Fatal(err)
	}
	for _, user := range []model.User{f.Principal.User, member} {
		if err = f.Repository.CreateSession(
			t.Context(), uuid.NewString(), user.ID, "tr-"+user.ID, 1000,
		); err != nil {
			t.Fatal(err)
		}
	}

	softpalDir := uuid.NewString()
	softpalGameID := uuid.NewString()
	pkgStored, err := store.Write(t.Context(), "games", softpalGameID, strings.NewReader("SOFTPAL-ZIP-V1"), 1024)
	if err != nil {
		t.Fatal(err)
	}
	softpalGame := model.PreparedGame{
		ID:          softpalGameID,
		ContentHash: pkgStored.SHA256,
		Input: model.GameInput{
			PlatformInstanceID: softpalDir,
			Title:              "Sample SoftPAL VN",
			RuntimeConfig: json.RawMessage(`{"content":{"kind":"FILE_TREE","rootPath":""},` +
				`"cores":{"softpal":{"options":{}}}}`),
			TagIDs: []string{},
		},
		Files: []model.GameFile{{
			ID: uuid.NewString(), LogicalKey: "archive.zip", Role: "PACKAGE",
			StorageKey: pkgStored.Key, SizeBytes: pkgStored.Size, SHA256: pkgStored.SHA256,
		}},
	}
	err = f.Repository.Transaction(t.Context(), func(tx *persistence.Repository) error {
		if writeErr := tx.WriteDirectory(t.Context(), softpalDir, model.DirectoryInput{
			PlatformID: "softpal", Name: "SoftPAL", Slug: "softpal",
			DefaultCoreID: "softpal", CoreIDs: []string{"softpal"}, Enabled: true,
		}, 1000, true); writeErr != nil {
			return writeErr
		}
		if createErr := tx.CreateGame(t.Context(), f.Principal.User.ID, softpalGame, 1000); createErr != nil {
			return createErr
		}
		return tx.TransitionGame(t.Context(), softpalGame.ID, "pending_review", "published", 1, 1000)
	})
	if err != nil {
		t.Fatal(err)
	}

	client := translationRuntimeFixture(t)
	env := &translationTestEnv{
		fixture: f, store: store, runtime: client,
		admin: f.Principal.User, member: member,
		softpalGame: softpalGame, softpalDir: softpalDir, nowMs: 2000,
	}
	nowFn := func() time.Time { return time.UnixMilli(env.nowMs) }
	s := &Server{
		CookieName: "test_session",
		Origin:     "http://retrom.test",
		Accounts:   &accounts.Service{Repository: f.Repository, Now: nowFn},
		Library:    &library.Service{Repository: f.Repository, Runtime: client, Storage: store, Now: nowFn},
		Runs:       &runs.Service{Repository: f.Repository, Runtime: client, Storage: store, Origin: "http://retrom.test", Now: nowFn},
		Runtime:    client,
		Storage:    store,
	}
	handler, err := s.Handler()
	if err != nil {
		t.Fatal(err)
	}
	env.server = s
	env.handler = handler
	return env
}

func (e *translationTestEnv) send(
	t *testing.T, method, path, body, contentType, userID string, validCSRF bool,
) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequestWithContext(t.Context(), method, path, strings.NewReader(body))
	r.Header.Set("Origin", e.server.Origin)
	if contentType != "" {
		r.Header.Set("Content-Type", contentType)
	}
	if userID != "" {
		token := "tr-" + userID
		r.AddCookie(&http.Cookie{Name: e.server.CookieName, Value: token})
		if validCSRF {
			r.Header.Set("X-Retrom-Csrf", csrf(token))
		}
	}
	w := httptest.NewRecorder()
	e.handler.ServeHTTP(w, r)
	return w
}

func (e *translationTestEnv) uploadMultipart(
	t *testing.T, gameID, name, language, activate, payload, userID string, validCSRF bool,
) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	_ = writer.WriteField("name", name)
	if language != "" {
		_ = writer.WriteField("language", language)
	}
	if activate != "" {
		_ = writer.WriteField("activate", activate)
	}
	part, err := writer.CreateFormFile("file", "zh.json")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = part.Write([]byte(payload)); err != nil {
		t.Fatal(err)
	}
	if err = writer.Close(); err != nil {
		t.Fatal(err)
	}
	return e.send(t, http.MethodPost, "/api/v1/admin/games/"+gameID+"/translations",
		buf.String(), writer.FormDataContentType(), userID, validCSRF)
}

func TestTranslationsFullLifecycleRunDeliveryAndCleanup(t *testing.T) {
	t.Parallel()
	env := setupTranslationEnv(t)
	base := "/api/v1/admin/games/" + env.softpalGame.ID + "/translations"

	assertTranslationAuthAndUnsupported(t, env, base)
	uploaded := assertUploadAndDownload(t, env, base)
	assertPrewarmedAndLazyRebuildTextHook(t, env, uploaded.Translation)
	assertRunReceivesTranslationBlob(t, env, uploaded.Translation)
	assertToggleActiveTranslation(t, env, base, uploaded.Translation.ID)
	assertBackupAndOwnershipProtection(t, env, uploaded.Translation)
	assertDeleteRetiresFiles(t, env, base, uploaded.Translation.ID)
}

func TestTranslationsRPGMakerEngineSwitchIsolation(t *testing.T) {
	t.Parallel()
	env := setupTranslationEnv(t)
	rpgGame := createRPGMakerTestGame(t, env)
	base := "/api/v1/admin/games/" + rpgGame.ID + "/translations"
	mvID := uploadRPGMakerTranslation(t, env, rpgGame.ID, "MV 简中", "zh-Hans", "rpgmaker-mv", "开始游戏")

	switchRPGMakerEngine(t, env, rpgGame, "RPGMZ")
	assertRPGMakerEngineSwitchRejected(t, env, base, mvID)

	mzID := uploadRPGMakerTranslation(t, env, rpgGame.ID, "MZ 简中", "", "rpgmaker-mz", "新游戏")
	assertRPGMakerMZActive(t, env, base, mzID)
}

func createRPGMakerTestGame(t *testing.T, env *translationTestEnv) model.PreparedGame {
	t.Helper()
	rpgDir := uuid.NewString()
	rpgGameID := uuid.NewString()
	pkgStored, err := env.store.Write(t.Context(), "games", rpgGameID, strings.NewReader("RPG-ZIP-V1"), 1024)
	if err != nil {
		t.Fatal(err)
	}
	rpgGame := model.PreparedGame{
		ID: rpgGameID, ContentHash: pkgStored.SHA256,
		Input: model.GameInput{
			PlatformInstanceID: rpgDir, Title: "Sample RPG",
			RuntimeConfig: json.RawMessage(`{"content":{"kind":"RPG_MAKER_PROJECT","engine":"RPGMV"},"cores":{"rpgmaker":{"options":{}}}}`),
			TagIDs:        []string{},
		},
		Files: []model.GameFile{{
			ID: uuid.NewString(), LogicalKey: "archive.zip", Role: "PACKAGE",
			StorageKey: pkgStored.Key, SizeBytes: pkgStored.Size, SHA256: pkgStored.SHA256,
		}},
	}
	err = env.fixture.Repository.Transaction(t.Context(), func(tx *persistence.Repository) error {
		if writeErr := tx.WriteDirectory(t.Context(), rpgDir, model.DirectoryInput{
			PlatformID: "rpgmaker", Name: "RPG Maker", Slug: "rpgmaker",
			DefaultCoreID: "rpgmaker", CoreIDs: []string{"rpgmaker"}, Enabled: true,
		}, 1000, true); writeErr != nil {
			return writeErr
		}
		if createErr := tx.CreateGame(t.Context(), env.admin.ID, rpgGame, 1000); createErr != nil {
			return createErr
		}
		return tx.TransitionGame(t.Context(), rpgGame.ID, "pending_review", "published", 1, 1000)
	})
	if err != nil {
		t.Fatal(err)
	}
	return rpgGame
}

func uploadRPGMakerTranslation(
	t *testing.T, env *translationTestEnv, gameID, name, language, engine, translated string,
) string {
	t.Helper()
	payload := `{"schemaVersion":1,"format":"retrom-vn-translation-v1","engine":"` + engine +
		`","files":[{"path":"data/System.json","entries":[{"id":"1","kind":"ui","original":"New Game","translation":"` +
		translated + `","origHash":"01234567"}]}],"speakers":{}}`
	w := env.uploadMultipart(t, gameID, name, language, "true", payload, env.admin.ID, true)
	var uploaded model.TranslationUploadResult
	if w.Code != http.StatusCreated || json.Unmarshal(w.Body.Bytes(), &uploaded) != nil || uploaded.Translation.Engine != engine {
		t.Fatalf("upload %s status=%d result=%+v body=%s", engine, w.Code, uploaded, w.Body)
	}
	return uploaded.Translation.ID
}

func switchRPGMakerEngine(t *testing.T, env *translationTestEnv, rpgGame model.PreparedGame, engine string) {
	t.Helper()
	err := env.fixture.Repository.Transaction(t.Context(), func(tx *persistence.Repository) error {
		updated := rpgGame.Input
		updated.Version = 2
		updated.RuntimeConfig = json.RawMessage(`{"content":{"kind":"RPG_MAKER_PROJECT","engine":"` + engine + `"},"cores":{"rpgmaker":{"options":{}}}}`)
		return tx.UpdateGame(t.Context(), rpgGame.ID, env.admin.ID, "published", updated, 3000)
	})
	if err != nil {
		t.Fatal(err)
	}
}

func assertRPGMakerEngineSwitchRejected(t *testing.T, env *translationTestEnv, base, mvID string) {
	t.Helper()
	list := env.send(t, http.MethodGet, base+"?coreId=rpgmaker", "", "", env.admin.ID, false)
	var state model.GameTranslationsState
	if list.Code != http.StatusOK || json.Unmarshal(list.Body.Bytes(), &state) != nil {
		t.Fatalf("after engine switch status=%d body=%s", list.Code, list.Body)
	}
	if !state.Supported || state.Engine != "rpgmaker-mz" || len(state.Items) != 0 || state.ActiveTranslationID != nil {
		t.Fatalf("after engine switch state=%+v", state)
	}
	reject := env.send(t, http.MethodPost, base+"/active", `{"translationId":"`+mvID+`"}`,
		"application/json", env.admin.ID, true)
	if reject.Code != http.StatusBadRequest {
		t.Fatalf("activating mismatched MV translation on MZ game status=%d want=400 body=%s", reject.Code, reject.Body)
	}
}

func assertRPGMakerMZActive(t *testing.T, env *translationTestEnv, base, mzID string) {
	t.Helper()
	list := env.send(t, http.MethodGet, base+"?coreId=rpgmaker", "", "", env.admin.ID, false)
	var state model.GameTranslationsState
	if list.Code != http.StatusOK || json.Unmarshal(list.Body.Bytes(), &state) != nil {
		t.Fatalf("after MZ upload status=%d body=%s", list.Code, list.Body)
	}
	if len(state.Items) != 1 || state.Items[0].ID != mzID ||
		state.ActiveTranslationID == nil || *state.ActiveTranslationID != mzID {
		t.Fatalf("after MZ upload state=%+v", state)
	}
}

func assertTranslationAuthAndUnsupported(t *testing.T, env *translationTestEnv, base string) {
	t.Helper()
	if got := env.send(t, http.MethodGet, base, "", "", "", false).Code; got != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status=%d want=401", got)
	}
	if got := env.send(t, http.MethodGet, base, "", "", env.member.ID, false).Code; got != http.StatusForbidden {
		t.Fatalf("member status=%d want=403", got)
	}
	if got := env.send(t, http.MethodPost, base+"/active", `{"translationId":null}`,
		"application/json", env.admin.ID, false).Code; got != http.StatusForbidden {
		t.Fatalf("missing csrf status=%d want=403", got)
	}
	nesBase := "/api/v1/admin/games/" + env.fixture.Game.ID + "/translations"
	w := env.send(t, http.MethodGet, nesBase, "", "", env.admin.ID, false)
	var nesState model.GameTranslationsState
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &nesState) != nil || nesState.Supported {
		t.Fatalf("unsupported game state=%+v status=%d body=%s", nesState, w.Code, w.Body)
	}
	w = env.uploadMultipart(t, env.fixture.Game.ID, "NES", "zh-Hans", "true", `{"a":"b"}`, env.admin.ID, true)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "RUNTIME_TRANSLATION_UNSUPPORTED") {
		t.Fatalf("unsupported upload status=%d body=%s", w.Code, w.Body)
	}
}

func assertUploadAndDownload(t *testing.T, env *translationTestEnv, base string) model.TranslationUploadResult {
	t.Helper()
	payload := `{"schemaVersion":1,"format":"retrom-vn-translation-v1","engine":"softpal","files":[{"path":"TEXT.DAT","entries":[{"id":"1","kind":"ui","original":"Hello","translation":"你好世界","origHash":"01234567"}]}],"speakers":{"Hero":"主角"}}`
	w := env.uploadMultipart(t, env.softpalGame.ID, "简中 AI 翻译", "zh-Hans", "true", payload, env.admin.ID, true)
	var result model.TranslationUploadResult
	if w.Code != http.StatusCreated || json.Unmarshal(w.Body.Bytes(), &result) != nil {
		t.Fatalf("upload status=%d body=%s", w.Code, w.Body)
	}
	if !result.Translation.Enabled || result.Translation.Name != "简中 AI 翻译" ||
		result.Report.TranslatedEntries != 1 || result.Report.AutoFixedEntries != 1 {
		t.Fatalf("unexpected upload result=%+v", result)
	}
	dl := env.send(t, http.MethodGet, base+"/"+result.Translation.ID+"/download", "", "", env.admin.ID, false)
	if dl.Code != http.StatusOK || !strings.Contains(dl.Body.String(), "你好世界") {
		t.Fatalf("download translation status=%d body=%s", dl.Code, dl.Body)
	}
	brReq := httptest.NewRequestWithContext(t.Context(), http.MethodGet, base+"/"+result.Translation.ID+"/download", http.NoBody)
	brReq.Header.Set("Origin", env.server.Origin)
	brReq.Header.Set("Accept-Encoding", "br, gzip")
	brReq.AddCookie(&http.Cookie{Name: env.server.CookieName, Value: "tr-" + env.admin.ID})
	brRec := httptest.NewRecorder()
	env.handler.ServeHTTP(brRec, brReq)
	if brRec.Code != http.StatusOK || brRec.Header().Get("Content-Encoding") != "br" ||
		brRec.Header().Get("Vary") != "Accept-Encoding" {
		t.Fatalf("compressed download status=%d headers=%v", brRec.Code, brRec.Header())
	}
	decoded, err := io.ReadAll(brotli.NewReader(bytes.NewReader(brRec.Body.Bytes())))
	if err != nil || !bytes.Equal(decoded, dl.Body.Bytes()) {
		t.Fatalf("compressed download payload mismatch: err=%v", err)
	}
	stored, err := env.fixture.Repository.GameTranslation(t.Context(), env.softpalGame.ID, result.Translation.ID)
	if err != nil {
		t.Fatal(err)
	}
	result.Translation.StorageKey = stored.StorageKey
	return result
}

func assertPrewarmedAndLazyRebuildTextHook(t *testing.T, env *translationTestEnv, active model.GameTranslation) {
	t.Helper()
	rthkKey, err := model.TranslationCacheKey(model.TranslationTextHookVariant, active.SHA256)
	if err != nil {
		t.Fatal(err)
	}
	rthkBrKey, err := model.TranslationCacheKey(model.TranslationTextHookBrVariant, active.SHA256)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{rthkKey, rthkBrKey} {
		abs, absErr := env.store.Absolute(key)
		if absErr != nil {
			t.Fatal(absErr)
		}
		if _, statErr := os.Stat(abs); statErr != nil {
			t.Fatalf("expected pre-warmed cache file %s: %v", key, statErr)
		}
	}
	// Deleting cached .rthk must transparently rebuild on demand via compile-translation-hook.
	if err = env.store.Remove(rthkKey); err != nil {
		t.Fatal(err)
	}
	rebuilt, err := env.store.EnsureTranslationTextHook(t.Context(), active.StorageKey, active.SHA256,
		func(ctx context.Context, srcAbs, dstAbs string) error {
			_, compileErr := env.runtime.CompileTranslationHook(ctx, srcAbs, dstAbs)
			return compileErr
		})
	if err != nil || rebuilt.Key != rthkKey || rebuilt.Size == 0 || rebuilt.SHA256 == "" {
		t.Fatalf("lazy rebuild failed: file=%+v err=%v", rebuilt, err)
	}
}

func assertRunReceivesTranslationBlob(t *testing.T, env *translationTestEnv, active model.GameTranslation) {
	t.Helper()
	detail, err := env.fixture.Repository.GameRuntimeDetail(t.Context(), env.member.ID, env.softpalGame.ID, "published")
	if err != nil {
		t.Fatal(err)
	}
	directory, err := env.fixture.Repository.Directory(t.Context(), env.softpalDir)
	if err != nil {
		t.Fatal(err)
	}
	rthk, err := env.store.EnsureTranslationTextHook(t.Context(), active.StorageKey, active.SHA256,
		func(ctx context.Context, srcAbs, dstAbs string) error {
			_, compileErr := env.runtime.CompileTranslationHook(ctx, srcAbs, dstAbs)
			return compileErr
		})
	if err != nil {
		t.Fatal(err)
	}
	withTranslation := prepareRunEnvelope(t, env, detail, directory)
	if withTranslation.ROMHash != env.softpalGame.ContentHash {
		t.Fatalf("romHash changed with translation: got=%s want=%s", withTranslation.ROMHash, env.softpalGame.ContentHash)
	}
	if !hasTranslationResource(withTranslation.Resources, rthk.SHA256) {
		t.Fatalf("envelope missing role=translation .rthk resource: %+v", withTranslation.Resources)
	}
}

func assertToggleActiveTranslation(t *testing.T, env *translationTestEnv, base, translationID string) {
	t.Helper()
	w := env.send(t, http.MethodPost, base+"/active", `{"translationId":null}`, "application/json", env.admin.ID, true)
	var state model.GameTranslationsState
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &state) != nil || state.ActiveTranslationID != nil {
		t.Fatalf("disable status=%d state=%+v body=%s", w.Code, state, w.Body)
	}
	detail, err := env.fixture.Repository.GameRuntimeDetail(t.Context(), env.member.ID, env.softpalGame.ID, "published")
	if err != nil {
		t.Fatal(err)
	}
	directory, err := env.fixture.Repository.Directory(t.Context(), env.softpalDir)
	if err != nil {
		t.Fatal(err)
	}
	withoutTranslation := prepareRunEnvelope(t, env, detail, directory)
	if hasTranslationResource(withoutTranslation.Resources, "") {
		t.Fatalf("disabled translation still attached: %+v", withoutTranslation.Resources)
	}
	w = env.send(t, http.MethodPost, base+"/active", `{"translationId":"`+translationID+`"}`, "application/json", env.admin.ID, true)
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &state) != nil ||
		state.ActiveTranslationID == nil || *state.ActiveTranslationID != translationID {
		t.Fatalf("reenable status=%d state=%+v", w.Code, state)
	}
}

func assertBackupAndOwnershipProtection(t *testing.T, env *translationTestEnv, active model.GameTranslation) {
	t.Helper()
	rthkKey, err := model.TranslationCacheKey(model.TranslationTextHookVariant, active.SHA256)
	if err != nil {
		t.Fatal(err)
	}
	rthkBrKey, err := model.TranslationCacheKey(model.TranslationTextHookBrVariant, active.SHA256)
	if err != nil {
		t.Fatal(err)
	}
	jsonBrKey, err := model.TranslationCacheKey(model.TranslationJSONBrVariant, active.SHA256)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{active.StorageKey, rthkKey, rthkBrKey, rthkBrKey + ".skip", jsonBrKey} {
		owned, ownErr := env.fixture.Repository.OwnsFile(t.Context(), key)
		if ownErr != nil || !owned {
			t.Fatalf("OwnsFile(%q) owned=%t err=%v", key, owned, ownErr)
		}
	}
	unknownKey, err := model.TranslationCacheKey(model.TranslationTextHookVariant, strings.Repeat("e", 64))
	if err != nil {
		t.Fatal(err)
	}
	if owned, ownErr := env.fixture.Repository.OwnsFile(t.Context(), unknownKey); ownErr != nil || owned {
		t.Fatalf("OwnsFile(%q) owned=%t err=%v want false", unknownKey, owned, ownErr)
	}
	svc := &backup.Service{Repository: env.fixture.Repository, Storage: env.store}
	report, err := svc.Verify(t.Context(), "", true)
	if err != nil || !report.OK || report.CheckedFiles < 3 {
		t.Fatalf("backup verify ok=%t checked=%d err=%v issues=%+v", report.OK, report.CheckedFiles, err, report.Issues)
	}
}

func assertDeleteRetiresFiles(t *testing.T, env *translationTestEnv, base, translationID string) {
	t.Helper()
	del := env.send(t, http.MethodDelete, base+"/"+translationID, "", "", env.admin.ID, true)
	if del.Code != http.StatusNoContent {
		t.Fatalf("delete status=%d body=%s", del.Code, del.Body)
	}
	retired, err := env.fixture.Repository.RetiredFiles(t.Context(), 100000)
	if err != nil {
		t.Fatal(err)
	}
	foundTranslation := false
	for _, item := range retired {
		if item.Table == "game_translation_tab" && item.ID == translationID {
			foundTranslation = true
		}
	}
	if !foundTranslation {
		t.Fatalf("retired files missing translation retired=%+v", retired)
	}
}

type decodedEnvelope struct {
	ROMHash   string
	Resources []struct {
		Role   string `json:"role"`
		Kind   string `json:"kind"`
		SHA256 string `json:"sha256"`
		URL    string `json:"url"`
	}
}

func prepareRunEnvelope(
	t *testing.T, env *translationTestEnv, detail model.GameDetail, directory model.Directory,
) decodedEnvelope {
	t.Helper()
	var translationInput *runtimeclient.TranslationInput
	var rthkSHA string
	active, err := env.fixture.Repository.ActiveGameTranslation(t.Context(), detail.Game.ID)
	if err == nil && active.CoreID == directory.DefaultCoreID {
		rthk, ensureErr := env.store.EnsureTranslationTextHook(t.Context(), active.StorageKey, active.SHA256,
			func(ctx context.Context, srcAbs, dstAbs string) error {
				_, compileErr := env.runtime.CompileTranslationHook(ctx, srcAbs, dstAbs)
				return compileErr
			})
		if ensureErr != nil {
			t.Fatal(ensureErr)
		}
		rthkSHA = rthk.SHA256
		translationInput = &runtimeclient.TranslationInput{
			LogicalKey: "translations/" + active.ID + ".rthk",
			SizeBytes:  rthk.Size,
			SHA256:     rthk.SHA256,
		}
	}
	prepared, err := env.runtime.PrepareWithTranslation(
		t.Context(), directory, detail.RuntimeConfig, detail.ContentFiles, "", nil, translationInput,
	)
	if err != nil {
		t.Fatal(err)
	}
	out := decodedEnvelope{ROMHash: prepared.ROMHash}
	for _, res := range prepared.Resources {
		sha := ""
		if res.Role == "translation" {
			sha = rthkSHA
		}
		out.Resources = append(out.Resources, struct {
			Role   string `json:"role"`
			Kind   string `json:"kind"`
			SHA256 string `json:"sha256"`
			URL    string `json:"url"`
		}{Role: res.Role, Kind: res.Kind, SHA256: sha})
	}
	return out
}

func hasTranslationResource(resources []struct {
	Role   string `json:"role"`
	Kind   string `json:"kind"`
	SHA256 string `json:"sha256"`
	URL    string `json:"url"`
}, wantSHA string,
) bool {
	for _, res := range resources {
		if res.Role == "translation" && res.Kind == "ROM_BLOB" {
			return wantSHA == "" || res.SHA256 == wantSHA
		}
	}
	return false
}

func translationRuntimeFixture(t *testing.T) *runtimeclient.Client {
	t.Helper()
	root := t.TempDir()
	writeTrFile(t, root, "dist/runtime/index.js", []byte("test runtime tool entry"))
	writeTrFile(t, root, "scripts/runtime-cli.mjs", []byte(translationRuntimeWorker))
	fp := hex.EncodeToString(make([]byte, 32))
	provider := runtimeclient.Provider{
		ProviderID: "retrom-runtime", ProviderVersion: "test",
		BundleSHA256: fp, ModuleSHA256: fp, InstallationPath: "retrom-runtime/" + fp,
	}
	installed := filepath.Join(root, "providers/installed", provider.InstallationPath)
	files := map[string][]byte{
		"provider.json": []byte(`{"providerId":"retrom-runtime","targets":[{"id":"softpal"},{"id":"fceumm"},{"id":"rpgmaker-mv"},{"id":"rpgmaker-mz"}]}`),
		"runtime-fingerprints.json": []byte(`{"targets":{"softpal":{"fingerprint":"` + fp + `"},"fceumm":{"fingerprint":"` + fp + `"},` +
			`"rpgmaker-mv":{"fingerprint":"` + fp + `"},"rpgmaker-mz":{"fingerprint":"` + fp + `"}}}`),
	}
	entries := make([]map[string]any, 0, len(files))
	for name, raw := range files {
		writeTrFile(t, installed, name, raw)
		hash := sha256.Sum256(raw)
		entries = append(entries, map[string]any{"path": name, "sha256": hex.EncodeToString(hash[:]), "sizeBytes": len(raw)})
	}
	writeTrJSON(t, installed, "integrity.json", map[string]any{"files": entries})
	writeTrJSON(t, root, "providers/active.json", map[string]any{"providers": []runtimeclient.Provider{provider}})
	client, err := runtimeclient.Open(t.Context(), root, "python3", filepath.Join(root, "providers"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	return client
}

func writeTrJSON(t *testing.T, root, name string, value any) {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	writeTrFile(t, root, name, raw)
}

func writeTrFile(t *testing.T, root, name string, raw []byte) {
	t.Helper()
	full := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Dir(full), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, raw, 0o600); err != nil {
		t.Fatal(err)
	}
}

const translationRuntimeWorker = `import hashlib, json, pathlib, sys
for line in sys.stdin:
    req = json.loads(line)
    cmd, val = req['command'], req['input']
    if cmd == 'catalog':
        result = {
            'cores': [
                {'id': 'softpal', 'displayName': 'SoftPAL', 'platformIds': ['softpal']},
                {'id': 'rpgmaker', 'displayName': 'RPG Maker', 'platformIds': ['rpgmaker']},
                {'id': 'fceumm', 'displayName': 'FCEUmm', 'platformIds': ['nes']},
            ],
            'platforms': [
                {'id': 'softpal', 'displayName': 'SoftPAL'},
                {'id': 'rpgmaker', 'displayName': 'RPG Maker'},
                {'id': 'nes', 'displayName': 'NES'},
            ],
            'bindings': [
                {'platformIds': ['softpal'], 'coreId': 'softpal', 'providerId': 'retrom-runtime', 'targetId': 'softpal', 'contentKinds': ['FILE_TREE']},
                {'platformIds': ['rpgmaker'], 'coreId': 'rpgmaker', 'providerId': 'retrom-runtime', 'targetId': 'rpgmaker-mv', 'contentKinds': ['RPG_MAKER_PROJECT'], 'engine': 'RPGMV'},
                {'platformIds': ['rpgmaker'], 'coreId': 'rpgmaker', 'providerId': 'retrom-runtime', 'targetId': 'rpgmaker-mz', 'contentKinds': ['RPG_MAKER_PROJECT'], 'engine': 'RPGMZ'},
                {'platformIds': ['nes'], 'coreId': 'fceumm', 'providerId': 'retrom-runtime', 'targetId': 'fceumm', 'contentKinds': ['SINGLE_FILE']},
            ],
            'providers': [{
                'providerId': 'retrom-runtime',
                'targets': [
                    {'id': 'softpal', 'inputs': [
                        {'role': 'game', 'kind': 'FILE_TREE', 'cardinality': 'ONE'},
                        {'role': 'translation', 'kind': 'ROM_BLOB', 'cardinality': 'ONE', 'optional': True},
                    ]},
                    {'id': 'rpgmaker-mv', 'inputs': [
                        {'role': 'game', 'kind': 'ISOLATED_WEB', 'cardinality': 'ONE'},
                        {'role': 'translation', 'kind': 'ROM_BLOB', 'cardinality': 'ONE', 'optional': True},
                    ]},
                    {'id': 'rpgmaker-mz', 'inputs': [
                        {'role': 'game', 'kind': 'ISOLATED_WEB', 'cardinality': 'ONE'},
                        {'role': 'translation', 'kind': 'ROM_BLOB', 'cardinality': 'ONE', 'optional': True},
                    ]},
                    {'id': 'fceumm', 'inputs': [
                        {'role': 'game', 'kind': 'ROM_BLOB', 'cardinality': 'ONE'},
                    ]},
                ],
            }],
            'biosRequirements': [],
        }
    elif cmd == 'validate-translation-pack':
        uploaded = json.loads(pathlib.Path(val['uploadPath']).read_text(encoding='utf-8'))
        raw = json.dumps(uploaded, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        pathlib.Path(val['outputPath']).write_bytes(raw)
        runtime_meta = None
        if val.get('runtimeOutputPath') and val['engine'] != 'tyranoscript':
            hook = b'RTXTTHK1' + (b'hook-entry-payload-' * 16) + raw
            pathlib.Path(val['runtimeOutputPath']).write_bytes(hook)
            runtime_meta = {
                'format': 'rtxtthk1',
                'sizeBytes': len(hook),
                'sha256': hashlib.sha256(hook).hexdigest(),
            }
        result = {
            'format': 'retrom-vn-translation-v1',
            'engine': val['engine'],
            'sizeBytes': len(raw),
            'sha256': hashlib.sha256(raw).hexdigest(),
            'stats': {'files': 1, 'entries': 1, 'speakers': 1},
            'report': {
                'inputMode': 'structured', 'totalEntries': 1, 'translatedEntries': 1,
                'autoFixedEntries': 1, 'totalSpeakers': 1, 'translatedSpeakers': 1,
                'warningCount': 0, 'warnings': [],
            },
            'runtime': runtime_meta,
        }
    elif cmd == 'compile-translation-hook':
        raw = pathlib.Path(val['inputPath']).read_bytes()
        hook = b'RTXTTHK1' + (b'hook-entry-payload-' * 16) + raw
        pathlib.Path(val['outputPath']).write_bytes(hook)
        result = {
            'format': 'rtxtthk1',
            'sizeBytes': len(hook),
            'sha256': hashlib.sha256(hook).hexdigest(),
        }
    elif cmd == 'prepare':
        core = val.get('coreId') or val['directory']['defaultCoreId']
        resources = [{'role': 'game', 'kind': 'FILE_TREE', 'ordinal': 0, 'files': [val['files'][0]['logicalKey']]}]
        if val.get('translation'):
            resources.append({'role': 'translation', 'kind': 'ROM_BLOB', 'ordinal': 0, 'files': [val['translation']['logicalKey']]})
        result = {
            'coreId': core, 'providerId': 'retrom-runtime', 'targetId': core,
            'coreFingerprint': val['fingerprints']['retrom-runtime/' + core],
            'romHash': val['files'][0]['sha256'], 'config': {'content': val['config']['content']},
            'targetOptions': {}, 'capabilities': {}, 'resources': resources, 'biosRequirements': [],
            'checkpoint': {'writeFormat': 'state', 'readFormats': ['state'], 'maxBytes': 1024, 'semantics': 'INSTANT'},
        }
    else:
        raise RuntimeError('unexpected command ' + cmd)
    print(json.dumps({'id': req['id'], 'ok': True, 'result': result}), flush=True)
`
