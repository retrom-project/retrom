//go:build integration

package httpapi

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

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
	runtimeRoot string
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

	client, runtimeRoot := translationRuntimeFixture(t)
	env := &translationTestEnv{
		fixture: f, store: store, runtime: client, runtimeRoot: runtimeRoot,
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

func (e *translationTestEnv) patchMultipart(
	t *testing.T, gameID, translationID, payload, userID string, validCSRF bool,
) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	part, err := writer.CreateFormFile("file", "patch.json")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = part.Write([]byte(payload)); err != nil {
		t.Fatal(err)
	}
	if err = writer.Close(); err != nil {
		t.Fatal(err)
	}
	return e.send(t, http.MethodPost, "/api/v1/admin/games/"+gameID+"/translations/"+translationID+"/patch",
		buf.String(), writer.FormDataContentType(), userID, validCSRF)
}

func TestTranslationsFullLifecycleRunDeliveryAndCleanup(t *testing.T) {
	t.Parallel()
	env := setupTranslationEnv(t)
	base := "/api/v1/admin/games/" + env.softpalGame.ID + "/translations"

	assertTranslationAuthAndUnsupported(t, env, base)

	source := assertExtractAndSourceDownload(t, env, base)
	uploaded := assertUploadAndDownload(t, env, base)
	updated := assertDeltaPatchAndInlineIssues(t, env, base, uploaded.Translation.ID)
	assertRunReceivesTranslationBlob(t, env, updated)
	assertToggleActiveTranslation(t, env, base, updated.ID)
	assertBackupAndOwnershipProtection(t, env, source.StorageKey, updated.StorageKey)
	assertContentReplacementStales(t, env, base, updated.ID)
	assertDeleteRetiresFiles(t, env, base, updated.ID)
}

func assertTranslationAuthAndUnsupported(t *testing.T, env *translationTestEnv, base string) {
	t.Helper()
	if got := env.send(t, http.MethodGet, base, "", "", "", false).Code; got != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status=%d want=401", got)
	}
	if got := env.send(t, http.MethodGet, base, "", "", env.member.ID, false).Code; got != http.StatusForbidden {
		t.Fatalf("member status=%d want=403", got)
	}
	if got := env.send(t, http.MethodPost, base+"/extract", `{}`, "application/json", env.admin.ID, false).Code; got != http.StatusForbidden {
		t.Fatalf("missing csrf status=%d want=403", got)
	}
	nesBase := "/api/v1/admin/games/" + env.fixture.Game.ID + "/translations"
	w := env.send(t, http.MethodGet, nesBase, "", "", env.admin.ID, false)
	var nesState model.GameTranslationsState
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &nesState) != nil || nesState.Supported {
		t.Fatalf("unsupported game state=%+v status=%d body=%s", nesState, w.Code, w.Body)
	}
	w = env.send(t, http.MethodPost, nesBase+"/extract", `{}`, "application/json", env.admin.ID, true)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "RUNTIME_TRANSLATION_UNSUPPORTED") {
		t.Fatalf("unsupported extract status=%d body=%s", w.Code, w.Body)
	}
}

func assertExtractAndSourceDownload(t *testing.T, env *translationTestEnv, base string) model.TranslationSource {
	t.Helper()
	w := env.send(t, http.MethodGet, base, "", "", env.admin.ID, false)
	var state model.GameTranslationsState
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &state) != nil {
		t.Fatalf("initial state status=%d body=%s", w.Code, w.Body)
	}
	if !state.Supported || state.Source != nil {
		t.Fatalf("unexpected initial state=%+v", state)
	}
	assertExtractionCaching(t, env, base)
	dl := env.send(t, http.MethodGet, base+"/source", "", "", env.admin.ID, false)
	if dl.Code != http.StatusOK || !strings.Contains(dl.Header().Get("Content-Disposition"), "attachment;") {
		t.Fatalf("source download status=%d headers=%v", dl.Code, dl.Header())
	}
	if !strings.Contains(dl.Body.String(), `"retrom-vn-translation-v1"`) {
		t.Fatalf("source download body=%s", dl.Body)
	}
	tokDL := env.send(t, http.MethodGet, base+"/source?mode=tokenized", "", "", env.admin.ID, false)
	if tokDL.Code != http.StatusOK || !strings.Contains(tokDL.Body.String(), `"tokenized": true`) {
		t.Fatalf("tokenized source download status=%d body=%s", tokDL.Code, tokDL.Body)
	}
	stored, err := env.fixture.Repository.GameTranslationSource(t.Context(), env.softpalGame.ID, "softpal")
	if err != nil {
		t.Fatal(err)
	}
	return stored
}

func assertExtractionCaching(t *testing.T, env *translationTestEnv, base string) {
	t.Helper()
	counterPath := filepath.Join(env.runtimeRoot, "extract-count.txt")
	w := env.send(t, http.MethodPost, base+"/extract", `{}`, "application/json", env.admin.ID, true)
	var extracted model.TranslationSource
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &extracted) != nil {
		t.Fatalf("extract status=%d body=%s", w.Code, w.Body)
	}
	if extracted.EntryCount != 2 || extracted.SpeakerCount != 1 || readCounter(t, counterPath) != 1 {
		t.Fatalf("extract=%+v calls=%d", extracted, readCounter(t, counterPath))
	}
	w = env.send(t, http.MethodPost, base+"/extract", `{}`, "application/json", env.admin.ID, true)
	if w.Code != http.StatusOK || readCounter(t, counterPath) != 1 {
		t.Fatalf("cached extract status=%d calls=%d", w.Code, readCounter(t, counterPath))
	}
	w = env.send(t, http.MethodPost, base+"/extract", `{"force":true}`, "application/json", env.admin.ID, true)
	if w.Code != http.StatusOK || readCounter(t, counterPath) != 2 {
		t.Fatalf("forced extract status=%d calls=%d", w.Code, readCounter(t, counterPath))
	}
}

func assertUploadAndDownload(t *testing.T, env *translationTestEnv, base string) model.TranslationUploadResult {
	t.Helper()
	payload := `{"schema":"retrom-vn-translation-v1","engine":"softpal","entries":{"TEXT.DAT":{"1":"你好世界"}},"speakers":{"Hero":"主角"}}`
	w := env.uploadMultipart(t, env.softpalGame.ID, "简中 AI 翻译", "zh-Hans", "true", payload, env.admin.ID, true)
	var result model.TranslationUploadResult
	if w.Code != http.StatusCreated || json.Unmarshal(w.Body.Bytes(), &result) != nil {
		t.Fatalf("upload status=%d body=%s", w.Code, w.Body)
	}
	if !result.Translation.Enabled || result.Translation.Name != "简中 AI 翻译" ||
		result.Report.TranslatedEntries != 1 || result.Report.WarningCount != 1 ||
		result.Translation.AutoFixedEntries != 1 || result.Translation.IssueCount != 1 ||
		result.Translation.UntranslatedEntries != 1 {
		t.Fatalf("unexpected upload result=%+v", result)
	}
	dl := env.send(t, http.MethodGet, base+"/"+result.Translation.ID+"/download", "", "", env.admin.ID, false)
	if dl.Code != http.StatusOK || !strings.Contains(dl.Body.String(), "你好世界") {
		t.Fatalf("download translation status=%d body=%s", dl.Code, dl.Body)
	}
	stored, err := env.fixture.Repository.GameTranslation(t.Context(), env.softpalGame.ID, result.Translation.ID, env.softpalGame.ContentHash)
	if err != nil {
		t.Fatal(err)
	}
	result.Translation.StorageKey = stored.StorageKey
	return result
}

func assertDeltaPatchAndInlineIssues(
	t *testing.T, env *translationTestEnv, base, translationID string,
) model.GameTranslation {
	t.Helper()
	assertDeltaExportAndPatch(t, env, base, translationID)
	return assertInlineIssueFixes(t, env, base, translationID)
}

func assertDeltaExportAndPatch(t *testing.T, env *translationTestEnv, base, translationID string) {
	t.Helper()
	delta := env.send(t, http.MethodGet, base+"/"+translationID+"/delta?scope=pending&mode=tokenized", "", "", env.admin.ID, false)
	if delta.Code != http.StatusOK ||
		!strings.Contains(delta.Body.String(), `"deltaScope": "pending"`) ||
		!strings.Contains(delta.Body.String(), `"tokenized": true`) {
		t.Fatalf("delta export status=%d body=%s", delta.Code, delta.Body)
	}
	issuesRes := env.send(t, http.MethodGet, base+"/"+translationID+"/issues?page=1&pageSize=10", "", "", env.admin.ID, false)
	var page model.TranslationIssuesPage
	if issuesRes.Code != http.StatusOK || json.Unmarshal(issuesRes.Body.Bytes(), &page) != nil ||
		page.Total != 1 || len(page.Items) != 1 || page.Items[0].ID != "2" {
		t.Fatalf("issues list status=%d page=%+v body=%s", issuesRes.Code, page, issuesRes.Body)
	}
	patchRes := env.patchMultipart(t, env.softpalGame.ID, translationID, `{"World[r]":"世界"}`, env.admin.ID, true)
	var patched model.TranslationUploadResult
	if patchRes.Code != http.StatusOK || json.Unmarshal(patchRes.Body.Bytes(), &patched) != nil ||
		patched.Translation.Version != 2 || patched.Translation.IssueCount != 1 {
		t.Fatalf("patch status=%d result=%+v body=%s", patchRes.Code, patched, patchRes.Body)
	}
}

func assertInlineIssueFixes(
	t *testing.T, env *translationTestEnv, base, translationID string,
) model.GameTranslation {
	t.Helper()
	inlineBody := `{"edits":[{"file":"TEXT.DAT","id":"2","translation":"世界[r]"}]}`
	inlineRes := env.send(t, http.MethodPatch, base+"/"+translationID+"/issues", inlineBody, "application/json", env.admin.ID, true)
	var fixed model.TranslationUploadResult
	if inlineRes.Code != http.StatusOK || json.Unmarshal(inlineRes.Body.Bytes(), &fixed) != nil ||
		fixed.Translation.Version != 3 || fixed.Translation.IssueCount != 0 || fixed.Translation.TranslatedEntries != 2 {
		t.Fatalf("inline fix status=%d result=%+v body=%s", inlineRes.Code, fixed, inlineRes.Body)
	}
	afterIssues := env.send(t, http.MethodGet, base+"/"+translationID+"/issues", "", "", env.admin.ID, false)
	var emptyPage model.TranslationIssuesPage
	if afterIssues.Code != http.StatusOK || json.Unmarshal(afterIssues.Body.Bytes(), &emptyPage) != nil ||
		emptyPage.Total != 0 || len(emptyPage.Items) != 0 {
		t.Fatalf("post-fix issues status=%d page=%+v body=%s", afterIssues.Code, emptyPage, afterIssues.Body)
	}
	stored, err := env.fixture.Repository.GameTranslation(t.Context(), env.softpalGame.ID, translationID, env.softpalGame.ContentHash)
	if err != nil {
		t.Fatal(err)
	}
	return stored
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
	withTranslation := prepareRunEnvelope(t, env, detail, directory)
	if withTranslation.ROMHash != env.softpalGame.ContentHash {
		t.Fatalf("romHash changed with translation: got=%s want=%s", withTranslation.ROMHash, env.softpalGame.ContentHash)
	}
	if !hasTranslationResource(withTranslation.Resources, active.SHA256) {
		t.Fatalf("envelope missing role=translation resource: %+v", withTranslation.Resources)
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
	if withoutTranslation.ROMHash != env.softpalGame.ContentHash {
		t.Fatalf("romHash drifted without translation: %s", withoutTranslation.ROMHash)
	}
	w = env.send(t, http.MethodPost, base+"/active", `{"translationId":"`+translationID+`"}`, "application/json", env.admin.ID, true)
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &state) != nil ||
		state.ActiveTranslationID == nil || *state.ActiveTranslationID != translationID {
		t.Fatalf("reenable status=%d state=%+v", w.Code, state)
	}
}

func assertBackupAndOwnershipProtection(t *testing.T, env *translationTestEnv, sourceKey, translationKey string) {
	t.Helper()
	for _, key := range []string{sourceKey, translationKey} {
		owned, err := env.fixture.Repository.OwnsFile(t.Context(), key)
		if err != nil || !owned {
			t.Fatalf("OwnsFile(%q) owned=%t err=%v", key, owned, err)
		}
	}
	svc := &backup.Service{Repository: env.fixture.Repository, Storage: env.store}
	report, err := svc.Verify(t.Context(), "", true)
	if err != nil || !report.OK || report.CheckedFiles < 4 {
		t.Fatalf("backup verify ok=%t checked=%d err=%v issues=%+v", report.OK, report.CheckedFiles, err, report.Issues)
	}
}

func assertContentReplacementStales(t *testing.T, env *translationTestEnv, base, translationID string) {
	t.Helper()
	newPkg, err := env.store.Write(t.Context(), "games", env.softpalGame.ID, strings.NewReader("SOFTPAL-ZIP-V2"), 1024)
	if err != nil {
		t.Fatal(err)
	}
	replaced := model.PreparedGame{
		ID:          env.softpalGame.ID,
		ContentHash: newPkg.SHA256,
		Input: model.GameInput{
			Version:       2,
			RuntimeConfig: json.RawMessage(`{"content":{"kind":"FILE_TREE","rootPath":""},"cores":{"softpal":{"options":{}}}}`),
		},
		Files: []model.GameFile{{
			ID: uuid.NewString(), LogicalKey: "archive.zip", Role: "PACKAGE",
			StorageKey: newPkg.Key, SizeBytes: newPkg.Size, SHA256: newPkg.SHA256,
		}},
	}
	err = env.fixture.Repository.Transaction(t.Context(), func(tx *persistence.Repository) error {
		return tx.ReplaceFiles(t.Context(), env.softpalGame.ID, replaced, 3000)
	})
	if err != nil {
		t.Fatal(err)
	}
	w := env.send(t, http.MethodGet, base, "", "", env.admin.ID, false)
	var state model.GameTranslationsState
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &state) != nil {
		t.Fatalf("post-replace state status=%d body=%s", w.Code, w.Body)
	}
	if state.Source != nil || state.ActiveTranslationID != nil || len(state.Items) != 1 || !state.Items[0].Stale {
		t.Fatalf("expected stale deactivated translation and cleared source: %+v", state)
	}
	w = env.send(t, http.MethodPost, base+"/active", `{"translationId":"`+translationID+`"}`, "application/json", env.admin.ID, true)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "RUNTIME_TRANSLATION_SOURCE_MISMATCH") {
		t.Fatalf("stale activation status=%d body=%s", w.Code, w.Body)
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
	foundTranslation, foundSource := false, false
	for _, item := range retired {
		if item.Table == "game_translation_tab" && item.ID == translationID {
			foundTranslation = true
		}
		if item.Table == "game_translation_source_tab" {
			foundSource = true
		}
	}
	if !foundTranslation || !foundSource {
		t.Fatalf("retired files missing translation=%t source=%t retired=%+v", foundTranslation, foundSource, retired)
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
	var activeTranslation *model.GameTranslation
	active, err := env.fixture.Repository.ActiveGameTranslation(t.Context(), detail.Game.ID)
	if err == nil && active.SourceDigest == detail.Game.ContentHash && active.CoreID == directory.DefaultCoreID {
		activeTranslation = &active
		translationInput = &runtimeclient.TranslationInput{
			LogicalKey: "translations/" + active.ID + ".json",
			SizeBytes:  active.SizeBytes,
			SHA256:     active.SHA256,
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
		if res.Role == "translation" && activeTranslation != nil {
			sha = activeTranslation.SHA256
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

func readCounter(t *testing.T, path string) int {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		return 0
	}
	var n int
	if err = json.Unmarshal(raw, &n); err != nil {
		t.Fatal(err)
	}
	return n
}

func translationRuntimeFixture(t *testing.T) (*runtimeclient.Client, string) {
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
		"provider.json":             []byte(`{"providerId":"retrom-runtime","targets":[{"id":"softpal"},{"id":"fceumm"}]}`),
		"runtime-fingerprints.json": []byte(`{"targets":{"softpal":{"fingerprint":"` + fp + `"},"fceumm":{"fingerprint":"` + fp + `"}}}`),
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
	return client, root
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
root = pathlib.Path(__file__).resolve().parent.parent
count_file = root / 'extract-count.txt'
for line in sys.stdin:
    req = json.loads(line)
    cmd, val = req['command'], req['input']
    if cmd == 'catalog':
        result = {
            'cores': [
                {'id': 'softpal', 'displayName': 'SoftPAL', 'platformIds': ['softpal']},
                {'id': 'fceumm', 'displayName': 'FCEUmm', 'platformIds': ['nes']},
            ],
            'platforms': [{'id': 'softpal', 'displayName': 'SoftPAL'}, {'id': 'nes', 'displayName': 'NES'}],
            'bindings': [
                {'platformIds': ['softpal'], 'coreId': 'softpal', 'providerId': 'retrom-runtime', 'targetId': 'softpal', 'contentKinds': ['FILE_TREE']},
                {'platformIds': ['nes'], 'coreId': 'fceumm', 'providerId': 'retrom-runtime', 'targetId': 'fceumm', 'contentKinds': ['SINGLE_FILE']},
            ],
            'providers': [{
                'providerId': 'retrom-runtime',
                'targets': [
                    {'id': 'softpal', 'inputs': [
                        {'role': 'game', 'kind': 'FILE_TREE', 'cardinality': 'ONE'},
                        {'role': 'translation', 'kind': 'ROM_BLOB', 'cardinality': 'ONE', 'optional': True},
                    ]},
                    {'id': 'fceumm', 'inputs': [
                        {'role': 'game', 'kind': 'ROM_BLOB', 'cardinality': 'ONE'},
                    ]},
                ],
            }],
            'biosRequirements': [],
        }
    elif cmd == 'extract-text':
        n = json.loads(count_file.read_text()) if count_file.exists() else 0
        count_file.write_text(json.dumps(n + 1))
        doc = {
            'schema': 'retrom-vn-translation-v1', 'engine': 'softpal', 'extractorVersion': 1,
            'sourceDigest': 'src-digest', 'stats': {'files': 1, 'entries': 2, 'speakers': 1},
            'speakers': {'Hero': ''}, 'files': {'TEXT.DAT': [
                {'id': '1', 'kind': 'dialogue', 'speaker': 'Hero', 'original': 'Hello', 'translation': ''},
                {'id': '2', 'kind': 'dialogue', 'original': 'World[r]', 'translation': ''},
            ]},
        }
        pathlib.Path(val['outputPath']).write_text(json.dumps(doc), encoding='utf-8')
        result = {'engine': 'softpal', 'extractorVersion': 1, 'sourceDigest': 'src-digest', 'stats': doc['stats']}
    elif cmd == 'export-translation-source':
        doc = json.loads(pathlib.Path(val['sourcePath']).read_text(encoding='utf-8'))
        doc['tokenized'] = bool(val.get('tokenized'))
        raw = json.dumps(doc, ensure_ascii=False).encode('utf-8')
        pathlib.Path(val['outputPath']).write_bytes(raw)
        result = {'sizeBytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()}
    elif cmd == 'export-translation-delta':
        delta = {
            'schemaVersion': 1, 'format': 'retrom-vn-translation-v1', 'engine': 'softpal',
            'deltaScope': val.get('scope', 'pending'), 'tokenized': bool(val.get('tokenized')),
            'stats': {'files': 1, 'entries': 1, 'speakers': 0}, 'speakers': {},
            'files': [{'path': 'TEXT.DAT', 'entries': [{'id': '2', 'original': 'World⟦T1⟧', 'translation': ''}]}],
        }
        raw = json.dumps(delta, ensure_ascii=False).encode('utf-8')
        pathlib.Path(val['outputPath']).write_bytes(raw)
        result = {'sizeBytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest(), 'entryCount': 1}
    elif cmd == 'validate-translation':
        issue = {
            'code': 'TAG_MISMATCH', 'file': 'TEXT.DAT', 'id': '2',
            'original': 'World[r]', 'rejectedTranslation': '世界', 'tags': ['[r]'],
            'message': 'demo warning',
        }
        if val.get('inlineEdits'):
            payload = {'schema': 'retrom-vn-translation-v1', 'engine': 'softpal', 'entries': {'TEXT.DAT': {'1': '你好世界', '2': '世界[r]'}}}
            pathlib.Path(val['outputPath']).write_text(json.dumps(payload, ensure_ascii=False), encoding='utf-8')
            result = {
                'engine': 'softpal',
                'issues': [],
                'report': {
                    'inputMode': 'structured', 'totalEntries': 2, 'translatedEntries': 2,
                    'untranslatedEntries': 0, 'autoFixedEntries': 0,
                    'totalSpeakers': 1, 'translatedSpeakers': 1, 'unmatchedEntries': 0, 'hashMismatches': 0,
                    'warningCount': 0, 'warnings': [],
                },
            }
        else:
            uploaded = json.loads(pathlib.Path(val['uploadPath']).read_text(encoding='utf-8'))
            pathlib.Path(val['outputPath']).write_text(json.dumps(uploaded, ensure_ascii=False), encoding='utf-8')
            result = {
                'engine': 'softpal',
                'issues': [issue],
                'report': {
                    'inputMode': 'structured', 'totalEntries': 2, 'translatedEntries': 1,
                    'untranslatedEntries': 1, 'autoFixedEntries': 1,
                    'totalSpeakers': 1, 'translatedSpeakers': 1, 'unmatchedEntries': 0, 'hashMismatches': 0,
                    'warningCount': 1, 'warnings': [issue],
                },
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
