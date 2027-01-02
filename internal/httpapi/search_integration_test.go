//go:build integration

package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/service/accounts"
	"retrom/internal/service/applogs"
	"retrom/internal/service/directory"
	"retrom/internal/service/favorites"
	"retrom/internal/service/library"
	"retrom/internal/service/saves"
	"retrom/internal/service/search"
	"retrom/internal/service/tags"
	"retrom/internal/testsupport"
)

const (
	testSearchAdminToken = "search-admin-token"
	testSearchUserToken  = "search-user-token"
)

type searchHTTPHarness struct {
	handler http.Handler
	server  *Server
	fixture testsupport.Fixture
	now     time.Time
}

type seededHTTPFixtures struct {
	tagActID   string
	tagHackID  string
	gSlugID    string
	gHackID    string
	gNSFWID    string
	gPendingID string
}

func newSearchHTTPHarness(t *testing.T) searchHTTPHarness {
	t.Helper()
	f := testsupport.Library(t)
	now := time.Date(2027, 1, 2, 12, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }

	regularUserID := uuid.NewString()
	err := f.Repository.Transaction(t.Context(), func(tx *persistence.Repository) error {
		if createErr := tx.CreateUser(t.Context(), model.User{
			ID: regularUserID, Username: "player1", DisplayName: "Player One",
			Role: "user", Status: "active",
		}, "hash", now.UnixMilli()); createErr != nil {
			return createErr
		}
		if sessErr := tx.CreateSession(
			t.Context(), uuid.NewString(), f.Principal.User.ID, testSearchAdminToken, now.UnixMilli(),
		); sessErr != nil {
			return sessErr
		}
		return tx.CreateSession(
			t.Context(), uuid.NewString(), regularUserID, testSearchUserToken, now.UnixMilli(),
		)
	})
	if err != nil {
		t.Fatal(err)
	}

	appLogSvc := &applogs.Service{Repository: f.Repository, Now: clock}
	searchMgr := search.NewManager(f.Repository, nil, appLogSvc, clock, true)
	if err = searchMgr.LoadPersistedState(t.Context()); err != nil {
		t.Fatal(err)
	}

	s := &Server{
		CookieName: "retrom_session",
		Origin:     "https://retrom.example",
		Accounts:   &accounts.Service{Repository: f.Repository, Now: clock},
		Directory: &directory.Service{
			Repository: f.Repository, Now: clock,
			OnCatalogChange: func(ctx context.Context) { _ = searchMgr.NotifyFullRefresh(ctx) },
		},
		Tags: &tags.Service{
			Repository: f.Repository, Now: clock,
			OnCatalogChange: func(ctx context.Context) { _ = searchMgr.NotifyFullRefresh(ctx) },
		},
		Library: &library.Service{
			Repository: f.Repository, Now: clock,
			OnGameChange: func(ctx context.Context, ids ...string) { _ = searchMgr.NotifyGames(ctx, ids...) },
		},
		Favorites: &favorites.Service{Repository: f.Repository, Now: clock},
		Saves:     &saves.Service{Repository: f.Repository, Now: clock},
		Search:    searchMgr,
		AppLogs:   appLogSvc,
	}
	handler, err := s.Handler()
	if err != nil {
		t.Fatal(err)
	}
	return searchHTTPHarness{handler: handler, server: s, fixture: f, now: now}
}

func (h searchHTTPHarness) call(
	t *testing.T,
	method, path, body, token string,
	withCSRF bool,
) (int, string) {
	t.Helper()
	req := httptest.NewRequestWithContext(t.Context(), method, "https://retrom.example"+path, strings.NewReader(body))
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if method != http.MethodGet && method != http.MethodHead {
		req.Header.Set("Origin", "https://retrom.example")
	}
	if token != "" {
		req.AddCookie(&http.Cookie{Name: "retrom_session", Value: token})
		if withCSRF {
			req.Header.Set("X-Retrom-Csrf", csrf(token))
		}
	}
	rec := httptest.NewRecorder()
	h.handler.ServeHTTP(rec, req)
	return rec.Code, rec.Body.String()
}

func seedSearchHTTPFixtures(t *testing.T, h searchHTTPHarness) seededHTTPFixtures {
	t.Helper()
	ctx := t.Context()
	tagActID, tagHackID, tagNSFWID := uuid.NewString(), uuid.NewString(), uuid.NewString()
	nsfwFalse, nsfwTrue := false, true
	for _, item := range []struct {
		id, name string
		nsfw     *bool
	}{
		{tagActID, "动作", &nsfwFalse},
		{tagHackID, "Hack", &nsfwFalse},
		{tagNSFWID, "成人向", &nsfwTrue},
	} {
		if err := h.fixture.Repository.WriteTag(
			ctx, item.id, h.fixture.Principal.User.ID, item.name, item.nsfw, 0, h.now.UnixMilli(),
		); err != nil {
			t.Fatal(err)
		}
	}
	gSlugID := insertHTTPGame(t, h, "合金弹头", "Nazca", "像素横版射击 Metal Slug", []string{tagActID}, true)
	gHackID := insertHTTPGame(t, h, "合金弹头 无敌版", "Nazca", "改版无敌", []string{tagActID, tagHackID}, true)
	insertHTTPGame(t, h, "魂斗罗", "Konami", "经典横版射击", []string{tagActID}, true)
	gNSFWID := insertHTTPGame(t, h, "暗夜秘闻", "Studio", "成人向作品", []string{tagNSFWID}, true)
	gPendingID := insertHTTPGame(t, h, "待审合金", "Nazca", "未发布", []string{tagActID}, false)
	if err := h.server.Search.NotifyFullRefresh(ctx); err != nil {
		t.Fatal(err)
	}
	return seededHTTPFixtures{
		tagActID: tagActID, tagHackID: tagHackID,
		gSlugID: gSlugID, gHackID: gHackID, gNSFWID: gNSFWID, gPendingID: gPendingID,
	}
}

func TestHTTPSearchRoutesContractAuthDegradationAndAdminEndpoints(t *testing.T) {
	t.Parallel()
	h := newSearchHTTPHarness(t)
	fx := seedSearchHTTPFixtures(t, h)

	assertPublicSearchHTTPEndpoints(t, h, fx)
	assertAdminSearchHTTPLifecycle(t, h)
}

func assertPublicSearchHTTPEndpoints(t *testing.T, h searchHTTPHarness, fx seededHTTPFixtures) {
	t.Helper()
	code, body := h.call(t, http.MethodGet, "/api/v1/search/capabilities", "", testSearchUserToken, false)
	var caps model.SearchCapabilities
	if code != http.StatusOK || json.Unmarshal([]byte(body), &caps) != nil ||
		caps.SemanticAvailable || caps.TotalPublished != 4 {
		t.Fatalf("capabilities status=%d body=%s", code, body)
	}
	if code, _ = h.call(t, http.MethodGet, "/api/v1/admin/search/status", "", testSearchUserToken, false); code != http.StatusForbidden {
		t.Fatalf("non-admin status expected 403, got %d", code)
	}

	qPath := "/api/v1/games?q=" + url.QueryEscape("合金弹头") +
		"&tagIds=" + fx.tagActID + "&excludeTagIds=" + fx.tagHackID + "&searchMode=hybrid&sort=relevance"
	code, body = h.call(t, http.MethodGet, qPath, "", testSearchUserToken, false)
	var gamePage model.Page[model.Game]
	if code != http.StatusOK || json.Unmarshal([]byte(body), &gamePage) != nil {
		t.Fatalf("games hybrid degraded status=%d body=%s", code, body)
	}
	if gamePage.Total != 1 || len(gamePage.Items) != 1 || gamePage.Items[0].ID != fx.gSlugID ||
		gamePage.SearchMeta == nil || !gamePage.SearchMeta.Degraded ||
		gamePage.SearchMeta.EffectiveMode != model.SearchModeLexical {
		t.Fatalf("unexpected degraded hybrid page: total=%d meta=%+v", gamePage.Total, gamePage.SearchMeta)
	}

	lettersPath := "/api/v1/games/letters?q=" + url.QueryEscape("合金弹头") +
		"&tagIds=" + fx.tagActID + "&excludeTagIds=" + fx.tagHackID
	if code, body = h.call(t, http.MethodGet, lettersPath, "", testSearchUserToken, false); code != http.StatusOK {
		t.Fatalf("games/letters status=%d body=%s", code, body)
	}

	assertSimilarHTTPEndpoints(t, h, fx)
}

func assertSimilarHTTPEndpoints(t *testing.T, h searchHTTPHarness, fx seededHTTPFixtures) {
	t.Helper()
	code, body := h.call(t, http.MethodGet, "/api/v1/games/"+fx.gSlugID+"/similar?limit=5&excludeHack=true",
		"", testSearchUserToken, false)
	var simResp model.SimilarGamesResponse
	if code != http.StatusOK || json.Unmarshal([]byte(body), &simResp) != nil ||
		simResp.Source != model.SimilarSourceMetadata {
		t.Fatalf("similar status=%d body=%s", code, body)
	}
	for _, item := range simResp.Items {
		if item.ID == fx.gHackID || item.ID == fx.gNSFWID {
			t.Fatalf("similar leaked excluded item %s", item.ID)
		}
	}
	if code, _ = h.call(t, http.MethodGet, "/api/v1/games/"+fx.gNSFWID+"/similar", "", testSearchUserToken, false); code != http.StatusNotFound {
		t.Fatalf("similar NSFW expected 404, got %d", code)
	}
	if code, _ = h.call(t, http.MethodGet, "/api/v1/games/"+fx.gPendingID+"/similar", "", testSearchAdminToken, false); code != http.StatusNotFound {
		t.Fatalf("similar pending_review expected 404, got %d", code)
	}
}

func assertAdminSearchHTTPLifecycle(t *testing.T, h searchHTTPHarness) {
	t.Helper()
	ctx := t.Context()
	var (
		embedCalls atomic.Int32
		authMu     sync.Mutex
		lastAuth   string
	)
	mockEmbed := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		embedCalls.Add(1)
		authMu.Lock()
		lastAuth = r.Header.Get("Authorization")
		authMu.Unlock()
		var req struct {
			Input []string `json:"input"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		data := make([]map[string]any, len(req.Input))
		for i := range req.Input {
			data[i] = map[string]any{"index": i, "embedding": []float64{0.9, 0.4, 0.1, 0.0}}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"data": data})
	}))
	defer mockEmbed.Close()

	if code, _ := h.call(t, http.MethodPost, "/api/v1/admin/search/embedding/reindex", "", testSearchAdminToken, true); code != http.StatusConflict {
		t.Fatalf("unconfigured reindex expected 409, got %d", code)
	}

	assertHTTPContains(t, h, http.MethodPost, "/api/v1/admin/search/embedding/test",
		`{"baseUrl":"`+mockEmbed.URL+`/v1","model":"bge-m3"}`, testSearchAdminToken, true, `"ok":true`, `"dimensions":4`)
	code, body := h.call(t, http.MethodPut, "/api/v1/admin/search/embedding/config",
		`{"enabled":true,"baseUrl":"`+mockEmbed.URL+`/v1","apiKey":"sk-secret-value-abcd","model":"bge-m3"}`,
		testSearchAdminToken, true)
	if code != http.StatusOK || strings.Contains(body, "sk-secret-value-abcd") ||
		!strings.Contains(body, `"hasApiKey":true`) || strings.Contains(body, `"recentFailures"`) {
		t.Fatalf("save config status=%d body=%s", code, body)
	}
	h.server.Search.RunSyncPassOnce(ctx)
	assertHTTPContains(t, h, http.MethodGet, "/api/v1/admin/logs?catalog=search", "", testSearchAdminToken, false,
		`"items":[]`)

	assertAdminSearchHTTPMutableAndImmutableEdits(t, h, mockEmbed.URL+"/v1", &embedCalls, &authMu, &lastAuth)

	assertHTTPContains(t, h, http.MethodGet, "/api/v1/search/capabilities", "", testSearchUserToken, false, `"semanticAvailable":true`)
	assertHTTPContains(t, h, http.MethodPatch, "/api/v1/admin/search/embedding/control", `{"indexingEnabled":false}`, testSearchAdminToken, true, `"indexingEnabled":false`)
	assertHTTPContains(t, h, http.MethodPost, "/api/v1/admin/search/embedding/reindex", "", testSearchAdminToken, true, `"indexingEnabled":true`)
	assertHTTPContains(t, h, http.MethodPost, "/api/v1/admin/search/embedding/reindex", `{"force":true}`, testSearchAdminToken, true, `"generation":1`)
	h.server.Search.RunSyncPassOnce(ctx)

	assertHTTPContains(t, h, http.MethodPost, "/api/v1/admin/search/debug",
		`{"q":"合金弹头","platformInstanceId":null,"limit":5}`, testSearchAdminToken, true, `"semanticDegraded":false`)
	assertHTTPContains(t, h, http.MethodPost, "/api/v1/admin/search/embedding/purge", "", testSearchAdminToken, true, `"readyCount":0`)
	assertHTTPContains(t, h, http.MethodDelete, "/api/v1/admin/search/embedding/config", "", testSearchAdminToken, true,
		`"configured":false`, `"semanticAvailable":false`, `"hasApiKey":false`)

	assertAdminSearchHTTPReconfigureAfterDelete(t, h, mockEmbed.URL+"/v1")
}

func assertAdminSearchHTTPMutableAndImmutableEdits(
	t *testing.T,
	h searchHTTPHarness,
	baseURL string,
	embedCalls *atomic.Int32,
	authMu *sync.Mutex,
	lastAuth *string,
) {
	t.Helper()
	// Edit-mode TestEmbedding with empty apiKey reuses saved secret for the same baseUrl.
	assertHTTPContains(t, h, http.MethodPost, "/api/v1/admin/search/embedding/test",
		`{"baseUrl":"`+baseURL+`","model":"bge-m3"}`, testSearchAdminToken, true, `"ok":true`, `"dimensions":4`)
	authMu.Lock()
	gotAuth := *lastAuth
	authMu.Unlock()
	if gotAuth != "Bearer sk-secret-value-abcd" {
		t.Fatalf("expected saved API key reused on edit probe, got auth=%q", gotAuth)
	}

	// Mutable update must succeed without triggering reindex or dropping saved apiKey.
	callsBefore := embedCalls.Load()
	assertHTTPContains(t, h, http.MethodPut, "/api/v1/admin/search/embedding/config",
		`{"enabled":true,"baseUrl":"`+baseURL+`","model":"bge-m3","dimensions":0,"maxInputRunes":1400,"batchSize":16,"concurrency":3,"queryTimeoutMs":5000,"minSimilarity":0.45}`,
		testSearchAdminToken, true,
		`"hasApiKey":true`, `"batchSize":16`, `"concurrency":3`, `"queryTimeoutMs":5000`, `"minSimilarity":0.45`,
		`"readyCount":4`, `"staleCount":0`, `"generation":0`)
	h.server.Search.RunSyncPassOnce(t.Context())
	if embedCalls.Load() != callsBefore {
		t.Fatalf("mutable HTTP edit triggered unexpected reindex: calls %d -> %d", callsBefore, embedCalls.Load())
	}

	// Immutable field changes must be rejected with 409 EMBEDDING_CONFIG_IMMUTABLE.
	for name, payload := range map[string]string{
		"model":         `{"enabled":true,"baseUrl":"` + baseURL + `","model":"other-model","dimensions":0,"maxInputRunes":1400}`,
		"dimensions":    `{"enabled":true,"baseUrl":"` + baseURL + `","model":"bge-m3","dimensions":1024,"maxInputRunes":1400}`,
		"maxInputRunes": `{"enabled":true,"baseUrl":"` + baseURL + `","model":"bge-m3","dimensions":0,"maxInputRunes":2000}`,
	} {
		code, body := h.call(t, http.MethodPut, "/api/v1/admin/search/embedding/config", payload, testSearchAdminToken, true)
		if code != http.StatusConflict || !strings.Contains(body, `"code":"EMBEDDING_CONFIG_IMMUTABLE"`) {
			t.Fatalf("immutable HTTP edit %s expected 409 EMBEDDING_CONFIG_IMMUTABLE, got status=%d body=%s", name, code, body)
		}
	}
}

func assertAdminSearchHTTPReconfigureAfterDelete(t *testing.T, h searchHTTPHarness, baseURL string) {
	t.Helper()
	// After DELETE, PUT allows setting new model, explicit dimensions, and maxInputRunes freely.
	assertHTTPContains(t, h, http.MethodPut, "/api/v1/admin/search/embedding/config",
		`{"enabled":false,"baseUrl":"`+baseURL+`","model":"bge-m3-v2","dimensions":128,"maxInputRunes":2000,"batchSize":12}`,
		testSearchAdminToken, true,
		`"configured":true`, `"semanticAvailable":false`, `"hasApiKey":false`,
		`"model":"bge-m3-v2"`, `"dimensions":128`, `"maxInputRunes":2000`, `"batchSize":12`)

	// Once reconfigured with explicit dimensions=128 & maxInputRunes=2000, omitting them is rejected with 409.
	for name, payload := range map[string]string{
		"omit_dimensions":    `{"enabled":false,"baseUrl":"` + baseURL + `","model":"bge-m3-v2","maxInputRunes":2000}`,
		"omit_maxInputRunes": `{"enabled":false,"baseUrl":"` + baseURL + `","model":"bge-m3-v2","dimensions":128}`,
	} {
		code, body := h.call(t, http.MethodPut, "/api/v1/admin/search/embedding/config", payload, testSearchAdminToken, true)
		if code != http.StatusConflict || !strings.Contains(body, `"code":"EMBEDDING_CONFIG_IMMUTABLE"`) {
			t.Fatalf("post-reconfigure immutable HTTP edit %s expected 409 EMBEDDING_CONFIG_IMMUTABLE, got status=%d body=%s", name, code, body)
		}
	}
}

func assertHTTPContains(
	t *testing.T,
	h searchHTTPHarness,
	method, path, payload, token string,
	withCSRF bool,
	needles ...string,
) {
	t.Helper()
	code, body := h.call(t, method, path, payload, token, withCSRF)
	if code != http.StatusOK {
		t.Fatalf("%s %s status=%d body=%s", method, path, code, body)
	}
	for _, needle := range needles {
		if !strings.Contains(body, needle) {
			t.Fatalf("%s %s missing %q in %s", method, path, needle, body)
		}
	}
}

func insertHTTPGame(
	t *testing.T,
	h searchHTTPHarness,
	title, dev, desc string,
	tagIDs []string,
	publish bool,
) string {
	t.Helper()
	gameID := uuid.NewString()
	g := model.PreparedGame{
		ID:          gameID,
		ContentHash: "http-hash-" + gameID,
		Input: model.GameInput{
			PlatformInstanceID: h.fixture.DirectoryID,
			Title:              title,
			Developer:          dev,
			Description:        desc,
			TagIDs:             tagIDs,
			RuntimeConfig:      json.RawMessage(`{"content":{"kind":"SINGLE_FILE","entryFile":"rom.nes"}}`),
		},
		Files: []model.GameFile{{
			ID:         uuid.NewString(),
			LogicalKey: "rom.nes",
			Role:       "ROM",
			StorageKey: "unused-" + gameID,
			SizeBytes:  3,
			SHA256:     "http-hash-" + gameID,
		}},
	}
	err := h.fixture.Repository.Transaction(t.Context(), func(tx *persistence.Repository) error {
		if createErr := tx.CreateGame(t.Context(), h.fixture.Principal.User.ID, g, h.now.UnixMilli()); createErr != nil {
			return createErr
		}
		if publish {
			return tx.TransitionGame(t.Context(), gameID, "pending_review", "published", 1, h.now.UnixMilli())
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return gameID
}
