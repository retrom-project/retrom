//go:build integration

package search_test

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/service/applogs"
	"retrom/internal/service/search"
	"retrom/internal/testsupport"
)

func seedPublishedGame(
	t *testing.T,
	f testsupport.Fixture,
	title, dev, genre, desc string,
	year int64,
	tagIDs []string,
	publish bool,
) string {
	t.Helper()
	gameID := uuid.NewString()
	var yearPtr *int64
	if year > 0 {
		y := year
		yearPtr = &y
	}
	if tagIDs == nil {
		tagIDs = []string{}
	}
	g := model.PreparedGame{
		ID:          gameID,
		ContentHash: "hash-" + gameID,
		Input: model.GameInput{
			PlatformInstanceID: f.DirectoryID,
			Title:              title,
			Description:        desc,
			Developer:          dev,
			Publisher:          dev,
			Genre:              genre,
			ReleaseYear:        yearPtr,
			TagIDs:             tagIDs,
			RuntimeConfig:      json.RawMessage(`{"content":{"kind":"SINGLE_FILE","entryFile":"rom.nes"}}`),
		},
		Files: []model.GameFile{{
			ID:         uuid.NewString(),
			LogicalKey: "rom.nes",
			Role:       "ROM",
			StorageKey: "unused-" + gameID,
			SizeBytes:  3,
			SHA256:     "hash-" + gameID,
		}},
	}
	err := f.Repository.Transaction(t.Context(), func(tx *persistence.Repository) error {
		if createErr := tx.CreateGame(t.Context(), f.Principal.User.ID, g, 1000); createErr != nil {
			return createErr
		}
		if publish {
			return tx.TransitionGame(t.Context(), gameID, "pending_review", "published", 1, 1000)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return gameID
}

func seedTag(t *testing.T, f testsupport.Fixture, name string, nsfw bool) string {
	t.Helper()
	tagID := uuid.NewString()
	if err := f.Repository.WriteTag(t.Context(), tagID, f.Principal.User.ID, name, &nsfw, 0, 1000); err != nil {
		t.Fatal(err)
	}
	return tagID
}

func TestPersistenceMultiTagExcludeTagPendingSearchAndT30Isolation(t *testing.T) {
	t.Parallel()
	f := testsupport.Library(t)
	ctx := t.Context()

	tagAction := seedTag(t, f, "动作", false)
	tagCoop := seedTag(t, f, "双人", false)
	tagHack := seedTag(t, f, "Hack", false)
	tagDeleted := seedTag(t, f, "旧标签", false)
	if err := f.Repository.DeleteTag(ctx, tagDeleted, f.Principal.User.ID, 1, 2000); err != nil {
		t.Fatal(err)
	}

	gOrig := seedPublishedGame(t, f, "合金弹头", "Nazca", "横版射击", "原版 Metal Slug。", 1996,
		[]string{tagAction, tagCoop}, true)
	seedPublishedGame(t, f, "合金弹头 无敌版", "Nazca", "横版射击", "改版无敌。", 1996,
		[]string{tagAction, tagCoop, tagHack}, true)
	seedPublishedGame(t, f, "恶魔城", "Konami", "动作冒险", "单人探索。", 1997,
		[]string{tagAction}, true)
	gPending := seedPublishedGame(t, f, "未审机甲传说", "Capcom", "策略", "待审核作品描述包含独特暗号。", 1998,
		[]string{tagAction}, false)

	assertMultiTagAndDeletedTagChecks(t, f, gOrig, tagAction, tagCoop, tagHack, tagDeleted)
	assertPendingSearchAndT30Isolation(t, f, gPending)
}

func assertMultiTagAndDeletedTagChecks(
	t *testing.T,
	f testsupport.Fixture,
	wantGameID, tagAction, tagCoop, tagHack, tagDeleted string,
) {
	t.Helper()
	ctx := t.Context()
	page, err := f.Repository.Games(ctx, f.Principal.User.ID, "published", model.Query{
		Limit: 20, TagID: tagAction, TagIDs: []string{tagCoop}, ExcludeTagIDs: []string{tagHack}, IncludeNSFW: true,
	})
	if err != nil || page.Total != 1 || len(page.Items) != 1 || page.Items[0].ID != wantGameID {
		t.Fatalf("multi-tag+exclude got total=%d items=%+v err=%v", page.Total, page.Items, err)
	}
	for _, q := range []model.Query{
		{Limit: 20, TagIDs: []string{tagDeleted}, IncludeNSFW: true},
		{Limit: 20, ExcludeTagIDs: []string{tagDeleted}, IncludeNSFW: true},
	} {
		if _, err = f.Repository.Games(ctx, f.Principal.User.ID, "published", q); !errors.Is(err, model.ErrNotFound) {
			t.Fatalf("deleted tag err = %v, want ErrNotFound", err)
		}
	}
}

func assertPendingSearchAndT30Isolation(t *testing.T, f testsupport.Fixture, gPending string) {
	t.Helper()
	ctx := t.Context()
	pendingPage, err := f.Repository.Games(ctx, f.Principal.User.ID, "pending_review", model.Query{
		Limit: 20, Search: "Capcom 獨特暗號 動作", IncludeNSFW: true,
	})
	if err != nil || pendingPage.Total != 1 || len(pendingPage.Items) != 1 || pendingPage.Items[0].ID != gPending {
		t.Fatalf("pending search got total=%d items=%+v err=%v", pendingPage.Total, pendingPage.Items, err)
	}

	mgr := search.NewManager(f.Repository, nil, nil, time.Now, true)
	if err = mgr.LoadPersistedState(ctx); err != nil {
		t.Fatal(err)
	}
	if caps := mgr.Capabilities(ctx); caps.TotalPublished != 3 {
		t.Fatalf("TotalPublished = %d, want 3", caps.TotalPublished)
	}
	res, err := mgr.SearchGames(ctx, f.Principal, model.Query{Limit: 20, Search: "独特暗号", IncludeNSFW: true})
	if err != nil || res.Total != 0 || len(res.Items) != 0 {
		t.Fatalf("pending_review leaked into search: total=%d err=%v", res.Total, err)
	}
}

type mockEmbeddingServer struct {
	server         *httptest.Server
	seenDimsField  atomic.Int32
	contextRejects atomic.Int32
	embedCalls     atomic.Int32
	authMu         sync.Mutex
	lastAuth       string
}

func newMockEmbeddingServer(t *testing.T) *mockEmbeddingServer {
	t.Helper()
	m := &mockEmbeddingServer{}
	m.server = httptest.NewServer(http.HandlerFunc(m.handle))
	t.Cleanup(m.server.Close)
	return m
}

func (m *mockEmbeddingServer) lastAuthorization() string {
	m.authMu.Lock()
	defer m.authMu.Unlock()
	return m.lastAuth
}

func (m *mockEmbeddingServer) handle(w http.ResponseWriter, r *http.Request) {
	m.embedCalls.Add(1)
	m.authMu.Lock()
	m.lastAuth = r.Header.Get("Authorization")
	m.authMu.Unlock()
	var req struct {
		Model      string   `json:"model"`
		Input      []string `json:"input"`
		Dimensions *int     `json:"dimensions"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	if req.Dimensions != nil {
		m.seenDimsField.Add(1)
	}
	for _, text := range req.Input {
		if utf8.RuneCountInString(text) > 750 {
			m.contextRejects.Add(1)
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":{"message":"maximum context length exceeded"}}`))
			return
		}
	}
	type datum struct {
		Index     int       `json:"index"`
		Embedding []float64 `json:"embedding"`
	}
	data := make([]datum, len(req.Input))
	for i, text := range req.Input {
		data[i] = datum{Index: i, Embedding: mockVectorForText(text)}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"data": data})
}

func mockVectorForText(text string) []float64 {
	switch {
	case strings.Contains(text, "合金弹头") || strings.Contains(text, "Metal Slug") || strings.Contains(text, "像素横版射击"):
		return []float64{0.98, 0.15, 0.05, 0.0}
	case strings.Contains(text, "魂斗罗"):
		return []float64{0.92, 0.35, 0.05, 0.0}
	case strings.Contains(text, "超长简介史诗"):
		return []float64{0.1, 0.95, 0.2, 0.0}
	case strings.Contains(text, "暗夜秘闻"):
		return []float64{0.95, 0.2, 0.05, 0.0}
	default:
		return []float64{0.1, 0.1, 0.9, 0.1}
	}
}

func TestWorkerEmbeddingAdaptiveShrinkHybridSimilarAndAdminLifecycle(t *testing.T) {
	t.Parallel()
	f := testsupport.Library(t)
	ctx := t.Context()

	tagAction := seedTag(t, f, "动作", false)
	tagNSFW := seedTag(t, f, "成人向", true)
	tagHack := seedTag(t, f, "Hack", false)

	gSlug := seedPublishedGame(t, f, "合金弹头", "Nazca", "横版射击",
		"像素横版过关射击游戏，外文名 Metal Slug。", 1996, []string{tagAction}, true)
	gContra := seedPublishedGame(t, f, "魂斗罗", "Konami", "横版射击",
		"经典双人横版射击动作游戏。", 1987, []string{tagAction}, true)
	gLong := seedPublishedGame(t, f, "超长简介史诗", "Capcom", "角色扮演",
		strings.Repeat("这是一段非常长的经典像素角色扮演游戏简介。", 50), 1995, []string{tagAction}, true)
	gNSFW := seedPublishedGame(t, f, "暗夜秘闻", "Studio", "冒险",
		"成人向剧情作品。", 2001, []string{tagNSFW}, true)
	gHack := seedPublishedGame(t, f, "合金弹头 无限命改版", "Nazca", "横版射击",
		"改版。", 1996, []string{tagAction, tagHack}, true)

	mock := newMockEmbeddingServer(t)
	logsSvc := &applogs.Service{Repository: f.Repository, Now: time.Now}
	mgr := search.NewManager(f.Repository, nil, logsSvc, time.Now, true)
	if err := mgr.LoadPersistedState(ctx); err != nil {
		t.Fatal(err)
	}

	assertConfigTestAndSave(t, mgr, f.Principal.User.ID, mock)
	assertWorkerSyncAndAdaptiveShrink(t, mgr, logsSvc, mock, gLong)
	assertHybridSearch(t, mgr, f.Principal, gSlug, gContra, gNSFW)
	assertSimilarAndDebug(t, mgr, f.Principal, gSlug, gNSFW, gHack)
	assertReindexDeleteAndPurge(t, mgr, f.Repository, f.Principal.User.ID)
}

func assertConfigTestAndSave(
	t *testing.T,
	mgr *search.Manager,
	adminID string,
	mock *mockEmbeddingServer,
) {
	t.Helper()
	ctx := t.Context()
	testRes, err := mgr.TestEmbedding(ctx, model.EmbeddingTestRequest{
		BaseURL: mock.server.URL + "/v1", APIKey: "secret-test-key-1234", Model: "@cf/baai/bge-m3",
	})
	if err != nil || !testRes.OK || testRes.Dimensions != 4 || mock.seenDimsField.Load() != 0 {
		t.Fatalf("TestEmbedding = %+v err=%v dimsSent=%d", testRes, err, mock.seenDimsField.Load())
	}
	status, err := mgr.SaveConfig(ctx, adminID, model.EmbeddingProviderConfig{
		Enabled: true, BaseURL: mock.server.URL + "/v1", APIKey: "secret-test-key-1234", Model: "@cf/baai/bge-m3",
	})
	if err != nil || !status.Configured || status.Config.APIKeyMasked != "secr****1234" {
		t.Fatalf("SaveConfig status = %+v err=%v", status, err)
	}
	status, err = mgr.SaveConfig(ctx, adminID, model.EmbeddingProviderConfig{
		Enabled: true, BaseURL: mock.server.URL + "/v1", APIKey: "", Model: "@cf/baai/bge-m3",
	})
	if err != nil || !status.Config.HasAPIKey || status.Config.APIKeyMasked != "secr****1234" {
		t.Fatalf("empty apiKey did not preserve secret: %+v err=%v", status, err)
	}
}

func assertWorkerSyncAndAdaptiveShrink(
	t *testing.T,
	mgr *search.Manager,
	logsSvc *applogs.Service,
	mock *mockEmbeddingServer,
	gLong string,
) {
	t.Helper()
	ctx := t.Context()
	mgr.RunSyncPassOnce(ctx)
	status, err := mgr.Status(ctx)
	if err != nil || status.Stats.ReadyCount != 5 || status.Stats.FailedCount != 0 ||
		status.Stats.DetectedDimensions != 4 || !status.SemanticAvailable {
		t.Fatalf("post-sync status = %+v err=%v", status, err)
	}
	if mock.contextRejects.Load() == 0 {
		t.Fatal("expected adaptive shrink path on gLong")
	}
	logPage, err := logsSvc.List(ctx, model.AppLogQuery{Catalog: model.AppLogCatalogSearch, Limit: 20})
	if err != nil {
		t.Fatal(err)
	}
	foundWarn := slices.ContainsFunc(logPage.Items, func(entry model.AppLogEntry) bool {
		return entry.Catalog == model.AppLogCatalogSearch &&
			entry.Level == model.AppLogLevelWarn &&
			entry.EventCode == "embedding_context_shrunk" &&
			entry.TargetKey == gLong
	})
	if !foundWarn {
		t.Fatalf("missing embedding_context_shrunk search app log for %s: %+v", gLong, logPage.Items)
	}
	before := mock.contextRejects.Load()
	mgr.RunSyncPassOnce(ctx)
	if mock.contextRejects.Load() != before {
		t.Fatal("second sync pass re-triggered shrink on already-indexed long game")
	}
}

func assertHybridSearch(
	t *testing.T,
	mgr *search.Manager,
	p model.Principal,
	gSlug, gContra, gNSFW string,
) {
	t.Helper()
	hybPage, err := mgr.SearchGames(t.Context(), p, model.Query{
		Limit: 10, Search: "像素横版射击", SearchMode: model.SearchModeHybrid, IncludeNSFW: false,
	})
	if err != nil || hybPage.SearchMeta == nil || hybPage.SearchMeta.EffectiveMode != model.SearchModeHybrid ||
		hybPage.SearchMeta.Degraded {
		t.Fatalf("hybrid page meta = %+v err=%v", hybPage.SearchMeta, err)
	}
	gotIDs := make([]string, len(hybPage.Items))
	for i, item := range hybPage.Items {
		gotIDs[i] = item.ID
	}
	if !slices.Contains(gotIDs, gSlug) || !slices.Contains(gotIDs, gContra) || slices.Contains(gotIDs, gNSFW) {
		t.Fatalf("unexpected hybrid results: %v", gotIDs)
	}
}

func assertSimilarAndDebug(
	t *testing.T,
	mgr *search.Manager,
	p model.Principal,
	gSlug, gNSFW, gHack string,
) {
	t.Helper()
	ctx := t.Context()
	simRes, err := mgr.Similar(ctx, p, gSlug, 10, true)
	if err != nil || simRes.Source != model.SimilarSourceSemantic {
		t.Fatalf("Similar = %+v err=%v", simRes, err)
	}
	for _, item := range simRes.Items {
		if item.ID == gHack || item.ID == gNSFW || item.ID == gSlug {
			t.Fatalf("unexpected similar item %s", item.ID)
		}
	}
	if _, err = mgr.Similar(ctx, p, gNSFW, 10, true); !errors.Is(err, model.ErrNotFound) {
		t.Fatalf("Similar on NSFW target err=%v, want ErrNotFound", err)
	}
	dbg, err := mgr.Debug(ctx, model.SearchDebugRequest{Query: "像素横版射击", Limit: 5})
	if err != nil || dbg.SemanticDegraded || len(dbg.Semantic) == 0 || len(dbg.Hybrid) == 0 {
		t.Fatalf("Debug = %+v err=%v", dbg, err)
	}
}

func assertReindexDeleteAndPurge(
	t *testing.T,
	mgr *search.Manager,
	repo *persistence.Repository,
	adminID string,
) {
	t.Helper()
	ctx := t.Context()
	status, err := mgr.Reindex(ctx, adminID, true)
	if err != nil || status.Control.Generation != 1 || status.Stats.StaleCount != 5 {
		t.Fatalf("Reindex(force) = %+v err=%v", status, err)
	}
	status, err = mgr.DeleteConfig(ctx)
	if err != nil || status.Configured || status.SemanticAvailable {
		t.Fatalf("DeleteConfig = %+v err=%v", status, err)
	}
	if states, loadErr := repo.LoadEmbeddingStates(ctx); loadErr != nil || len(states) != 5 {
		t.Fatalf("DeleteConfig should preserve rows: len=%d err=%v", len(states), loadErr)
	}
	if _, err = mgr.Purge(ctx); err != nil {
		t.Fatal(err)
	}
	if states, loadErr := repo.LoadEmbeddingStates(ctx); loadErr != nil || len(states) != 0 {
		t.Fatalf("Purge should empty rows: len=%d err=%v", len(states), loadErr)
	}
}

func TestAuthoritativeHydrationBlocksStaleSnapshotNSFWAndWithdrawnGames(t *testing.T) {
	t.Parallel()
	f := testsupport.Library(t)
	ctx := t.Context()

	tagNSFW := seedTag(t, f, "成人向", true)
	gKeep := seedPublishedGame(t, f, "星际战士 经典", "Dev", "射击", "普通游戏", 1995, nil, true)
	gWillBecomeNSFW := seedPublishedGame(t, f, "星际战士 隐藏", "Dev", "射击", "稍后变NSFW", 1995, nil, true)
	gWillWithdraw := seedPublishedGame(t, f, "星际战士 撤回", "Dev", "射击", "稍后撤回", 1995, nil, true)

	mgr := search.NewManager(f.Repository, nil, nil, time.Now, true)
	if err := mgr.LoadPersistedState(ctx); err != nil {
		t.Fatal(err)
	}

	if err := f.Repository.TransitionGame(ctx, gWillWithdraw, "published", "pending_review", 2, 2000); err != nil {
		t.Fatal(err)
	}
	if err := f.Repository.Execute(ctx,
		`INSERT INTO game_tag_tab(game_id,tag_id,assigned_by_user_id,created_at_ms) VALUES($1,$2,$3,2000)`,
		gWillBecomeNSFW, tagNSFW, f.Principal.User.ID); err != nil {
		t.Fatal(err)
	}

	page, err := mgr.SearchGames(ctx, f.Principal, model.Query{Limit: 20, Search: "星际战士", IncludeNSFW: false})
	if err != nil || len(page.Items) != 1 || page.Items[0].ID != gKeep {
		t.Fatalf("authoritative hydration leaked stale games: %+v err=%v", page.Items, err)
	}

	extraIDs := make([]string, 0, 100)
	for range 100 {
		extraIDs = append(extraIDs, seedPublishedGame(t, f, "深空奇兵 副本", "Dev", "射击", "批量空页", 1996, nil, true))
	}
	if err = mgr.NotifyFullRefresh(ctx); err != nil {
		t.Fatal(err)
	}
	for _, id := range extraIDs {
		if err = f.Repository.Execute(ctx,
			`INSERT INTO game_tag_tab(game_id,tag_id,assigned_by_user_id,created_at_ms) VALUES($1,$2,$3,2000)`,
			id, tagNSFW, f.Principal.User.ID); err != nil {
			t.Fatal(err)
		}
	}
	emptyPage, err := mgr.SearchGames(ctx, f.Principal, model.Query{Limit: 20, Search: "深空奇兵", IncludeNSFW: false})
	if err != nil || len(emptyPage.Items) != 0 {
		t.Fatalf("expected 0 items after 3 empty rounds, got %d err=%v", len(emptyPage.Items), err)
	}
}

func TestSearchTablesAndKVExcludedFromBackupSnapshot(t *testing.T) {
	t.Parallel()
	f := testsupport.Library(t)
	ctx := t.Context()

	gID := seedPublishedGame(t, f, "备份排除测试", "Capcom", "动作", "简介", 1994, nil, true)
	if _, err := persistence.SetKV(ctx, f.Repository, model.KVSearchEmbeddingConfig,
		model.EmbeddingProviderConfig{Enabled: true, BaseURL: "https://example.com/v1", Model: "bge-m3"},
		f.Principal.User.ID, 1000); err != nil {
		t.Fatal(err)
	}
	if err := f.Repository.UpsertGameEmbeddings(ctx, []model.GameEmbedding{{
		GameID: gID, Model: "bge-m3", Dimensions: 4, Encoding: model.EmbeddingEncodingF16LE,
		SourceHash: "abc", Vector: []byte{0, 0, 0, 0, 0, 0, 0, 0},
		Status: model.EmbeddingStatusReady, CreatedAtMs: 1000, UpdatedAtMs: 1000,
	}}); err != nil {
		t.Fatal(err)
	}

	games, _, err := f.Repository.SnapshotGamesPage(ctx, "", 100)
	if err != nil || len(games) != 1 || games[0].ID != gID {
		t.Fatalf("unexpected snapshot games: %+v err=%v", games, err)
	}
	encoded, err := json.Marshal(games[0])
	if err != nil || strings.Contains(string(encoded), "embedding") || strings.Contains(string(encoded), "bge-m3") {
		t.Fatalf("embedding data leaked into backup snapshot: %s err=%v", encoded, err)
	}
}

func TestEmbeddingConfigEditImmutabilityAndDeleteReconfigure(t *testing.T) {
	t.Parallel()
	f := testsupport.Library(t)
	ctx := t.Context()

	tagAction := seedTag(t, f, "动作", false)
	seedPublishedGame(t, f, "合金弹头", "Nazca", "横版射击", "像素横版射击 Metal Slug。", 1996, []string{tagAction}, true)
	seedPublishedGame(t, f, "魂斗罗", "Konami", "横版射击", "经典双人横版射击。", 1987, []string{tagAction}, true)

	mockPrimary := newMockEmbeddingServer(t)
	mockMirror := newMockEmbeddingServer(t)
	mgr := search.NewManager(f.Repository, nil, nil, time.Now, true)
	if err := mgr.LoadPersistedState(ctx); err != nil {
		t.Fatal(err)
	}

	assertInitialConfigSync(t, mgr, f.Principal.User.ID, mockPrimary)
	assertMutableEditNoReindexAndProbe(t, mgr, f.Principal.User.ID, mockPrimary, mockMirror)
	assertImmutableEditsRejectedAndStateIntact(t, mgr, f, mockMirror)
	assertDeleteResetsAndAllowsFreshReconfigure(t, mgr, f.Principal.User.ID, mockPrimary)
}

func assertInitialConfigSync(
	t *testing.T,
	mgr *search.Manager,
	adminID string,
	mockPrimary *mockEmbeddingServer,
) {
	t.Helper()
	ctx := t.Context()

	status, err := mgr.SaveConfig(ctx, adminID, model.EmbeddingProviderConfig{
		Enabled:        true,
		BaseURL:        mockPrimary.server.URL + "/v1",
		APIKey:         "secret-init-1234",
		Model:          "@cf/baai/bge-m3",
		Dimensions:     0,
		MaxInputRunes:  1400,
		BatchSize:      32,
		Concurrency:    2,
		QueryTimeoutMs: 3000,
		MinSimilarity:  0.35,
	})
	if err != nil || !status.Configured || status.Config.APIKeyMasked != "secr****1234" {
		t.Fatalf("initial SaveConfig = %+v err=%v", status, err)
	}
	mgr.RunSyncPassOnce(ctx)
	status, err = mgr.Status(ctx)
	if err != nil || status.Stats.ReadyCount != 2 || !status.SemanticAvailable {
		t.Fatalf("post-sync status = %+v err=%v", status, err)
	}
}

func assertMutableEditNoReindexAndProbe(
	t *testing.T,
	mgr *search.Manager,
	adminID string,
	mockPrimary, mockMirror *mockEmbeddingServer,
) {
	t.Helper()
	ctx := t.Context()

	primaryCallsBefore := mockPrimary.embedCalls.Load()
	mirrorCallsBefore := mockMirror.embedCalls.Load()
	status, err := mgr.SaveConfig(ctx, adminID, model.EmbeddingProviderConfig{
		Enabled:        true,
		BaseURL:        mockMirror.server.URL + "/v1",
		APIKey:         "",
		Model:          "@cf/baai/bge-m3",
		Dimensions:     0,
		MaxInputRunes:  1400,
		BatchSize:      16,
		Concurrency:    4,
		QueryTimeoutMs: 5000,
		MinSimilarity:  0.42,
	})
	if err != nil {
		t.Fatalf("mutable SaveConfig failed: %v", err)
	}
	wantCfg := model.EmbeddingConfigView{
		Enabled:        true,
		BaseURL:        mockMirror.server.URL + "/v1",
		HasAPIKey:      true,
		APIKeyMasked:   "secr****1234",
		Model:          "@cf/baai/bge-m3",
		Dimensions:     0,
		MaxInputRunes:  1400,
		BatchSize:      16,
		Concurrency:    4,
		QueryTimeoutMs: 5000,
		MinSimilarity:  0.42,
	}
	if status.Config != wantCfg || status.Stats.ReadyCount != 2 ||
		status.Stats.StaleCount != 0 || status.Control.Generation != 0 {
		t.Fatalf("unexpected status after mutable edit: got=%+v wantCfg=%+v", status, wantCfg)
	}

	mgr.RunSyncPassOnce(ctx)
	if mockPrimary.embedCalls.Load() != primaryCallsBefore || mockMirror.embedCalls.Load() != mirrorCallsBefore {
		t.Fatalf("mutable edit triggered unexpected reindex: primary=%d->%d mirror=%d->%d",
			primaryCallsBefore, mockPrimary.embedCalls.Load(), mirrorCallsBefore, mockMirror.embedCalls.Load())
	}

	probe, err := mgr.TestEmbedding(ctx, model.EmbeddingTestRequest{
		BaseURL: mockMirror.server.URL + "/v1",
		Model:   "@cf/baai/bge-m3",
	})
	if err != nil || !probe.OK || mockMirror.lastAuthorization() != "Bearer secret-init-1234" {
		t.Fatalf("edit TestEmbedding = %+v auth=%q err=%v", probe, mockMirror.lastAuthorization(), err)
	}
}

func assertImmutableEditsRejectedAndStateIntact(
	t *testing.T,
	mgr *search.Manager,
	f testsupport.Fixture,
	mockMirror *mockEmbeddingServer,
) {
	t.Helper()
	ctx := t.Context()
	baseEdit := model.EmbeddingProviderConfig{
		Enabled:        true,
		BaseURL:        mockMirror.server.URL + "/v1",
		Model:          "@cf/baai/bge-m3",
		Dimensions:     0,
		MaxInputRunes:  1400,
		BatchSize:      16,
		Concurrency:    4,
		QueryTimeoutMs: 5000,
		MinSimilarity:  0.42,
	}

	modelEdit := baseEdit
	modelEdit.Model = "bge-m3-other"
	dimsEdit := baseEdit
	dimsEdit.Dimensions = 1024
	runesEdit := baseEdit
	runesEdit.MaxInputRunes = 2000

	for name, attempt := range map[string]model.EmbeddingProviderConfig{
		"model":         modelEdit,
		"dimensions":    dimsEdit,
		"maxInputRunes": runesEdit,
	} {
		if _, err := mgr.SaveConfig(ctx, f.Principal.User.ID, attempt); !errors.Is(err, search.ErrEmbeddingConfigImmutable) {
			t.Fatalf("immutable edit %s err = %v, want ErrEmbeddingConfigImmutable", name, err)
		}
	}

	reloaded := search.NewManager(f.Repository, nil, nil, time.Now, true)
	if err := reloaded.LoadPersistedState(ctx); err != nil {
		t.Fatal(err)
	}
	st, err := reloaded.Status(ctx)
	if err != nil || !st.Configured || st.Config.Model != "@cf/baai/bge-m3" ||
		st.Config.Dimensions != 0 || st.Config.MaxInputRunes != 1400 || st.Config.BatchSize != 16 {
		t.Fatalf("persisted config mutated after rejected edits: %+v err=%v", st, err)
	}
}

func assertDeleteResetsAndAllowsFreshReconfigure(
	t *testing.T,
	mgr *search.Manager,
	adminID string,
	mockPrimary *mockEmbeddingServer,
) {
	t.Helper()
	ctx := t.Context()

	deleted, err := mgr.DeleteConfig(ctx)
	if err != nil {
		t.Fatalf("DeleteConfig failed: %v", err)
	}
	assertResetUnconfiguredStatus(t, mgr, deleted)

	reconf, err := mgr.SaveConfig(ctx, adminID, model.EmbeddingProviderConfig{
		Enabled:        false,
		BaseURL:        mockPrimary.server.URL + "/v1",
		APIKey:         "",
		Model:          "alt-embed-v2",
		Dimensions:     128,
		MaxInputRunes:  2000,
		BatchSize:      8,
		Concurrency:    1,
		QueryTimeoutMs: 4000,
		MinSimilarity:  0.5,
	})
	if err != nil {
		t.Fatalf("reconfigure after delete failed: %v", err)
	}
	wantReconfCfg := model.EmbeddingConfigView{
		Enabled:        false,
		BaseURL:        mockPrimary.server.URL + "/v1",
		HasAPIKey:      false,
		APIKeyMasked:   "",
		Model:          "alt-embed-v2",
		Dimensions:     128,
		MaxInputRunes:  2000,
		BatchSize:      8,
		Concurrency:    1,
		QueryTimeoutMs: 4000,
		MinSimilarity:  0.5,
	}
	if !reconf.Configured || reconf.SemanticAvailable || reconf.Config != wantReconfCfg {
		t.Fatalf("unexpected reconfigured status: got=%+v wantCfg=%+v", reconf, wantReconfCfg)
	}
	assertExplicitDimensionsAndRunesImmutable(t, mgr, adminID, mockPrimary.server.URL+"/v1")
}

func assertResetUnconfiguredStatus(t *testing.T, mgr *search.Manager, deleted model.AdminSearchStatus) {
	t.Helper()
	wantCfg := model.DefaultEmbeddingProviderConfig().RedactedView()
	if deleted.Configured || deleted.SemanticAvailable || deleted.Config != wantCfg ||
		deleted.Stats.ReadyCount != 0 || deleted.Stats.DetectedDimensions != 0 ||
		deleted.Stats.LastSyncedAtMs != nil {
		t.Fatalf("DeleteConfig did not reset cleanly: %+v", deleted)
	}
	if caps := mgr.Capabilities(t.Context()); caps.SemanticAvailable || caps.IndexedCount != 0 {
		t.Fatalf("Capabilities after DeleteConfig = %+v", caps)
	}
}

func assertExplicitDimensionsAndRunesImmutable(t *testing.T, mgr *search.Manager, adminID, baseURL string) {
	t.Helper()
	ctx := t.Context()
	for name, attempt := range map[string]model.EmbeddingProviderConfig{
		"reset_dims_to_zero": {
			Enabled: true, BaseURL: baseURL, Model: "alt-embed-v2", Dimensions: 0, MaxInputRunes: 2000,
		},
		"omit_custom_max_input_runes": {
			Enabled: true, BaseURL: baseURL, Model: "alt-embed-v2", Dimensions: 128, MaxInputRunes: 0,
		},
	} {
		if _, err := mgr.SaveConfig(ctx, adminID, attempt); !errors.Is(err, search.ErrEmbeddingConfigImmutable) {
			t.Fatalf("%s err = %v, want ErrEmbeddingConfigImmutable", name, err)
		}
	}
	updated, err := mgr.SaveConfig(ctx, adminID, model.EmbeddingProviderConfig{
		Enabled: true, BaseURL: baseURL, Model: "alt-embed-v2",
		Dimensions: 128, MaxInputRunes: 2000, BatchSize: 20, Concurrency: 2,
		QueryTimeoutMs: 4500, MinSimilarity: 0.45,
	})
	if err != nil || !updated.Config.Enabled || updated.Config.BatchSize != 20 {
		t.Fatalf("mutable update after reconfigure = %+v err=%v", updated, err)
	}
}

func TestWorkerEmbeddingFailuresPersistedToSearchAppLogsWithDedupAndRedaction(t *testing.T) {
	t.Parallel()
	f := testsupport.Library(t)
	ctx := t.Context()

	const secretKey = "sk-embed-leak-probe-secret-7788"
	gameIDs := []string{
		seedPublishedGame(t, f, "失败测试游戏甲", "Dev", "动作", "简介甲", 1995, nil, true),
		seedPublishedGame(t, f, "失败测试游戏乙", "Dev", "动作", "简介乙", 1996, nil, true),
		seedPublishedGame(t, f, "失败测试游戏丙", "Dev", "动作", "简介丙", 1997, nil, true),
	}

	var mode atomic.Int32
	failingSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if mode.Load() == 0 {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":"invalid Authorization: Bearer ` + secretKey + ` api_key=` + secretKey + `"}`))
			return
		}
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":{"message":"maximum context length exceeded"}}`))
	}))
	t.Cleanup(failingSrv.Close)

	now := time.Date(2027, 1, 2, 12, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }
	logsSvc := &applogs.Service{Repository: f.Repository, Now: clock}
	mgr := search.NewManager(f.Repository, nil, logsSvc, clock, true)
	if err := mgr.LoadPersistedState(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := mgr.SaveConfig(ctx, f.Principal.User.ID, model.EmbeddingProviderConfig{
		Enabled: true, BaseURL: failingSrv.URL + "/v1", APIKey: secretKey,
		Model: "@cf/baai/bge-m3", BatchSize: 2, Concurrency: 1,
	}); err != nil {
		t.Fatal(err)
	}

	assertAuthFailuresFoldedAndRedacted(t, mgr, logsSvc, f.Principal.User.ID, secretKey)
	mode.Store(1)
	assertContextFailuresPerGameAndSummary(t, mgr, logsSvc, f.Principal.User.ID, gameIDs)
}

func assertAuthFailuresFoldedAndRedacted(
	t *testing.T,
	mgr *search.Manager,
	logsSvc *applogs.Service,
	adminID, secretKey string,
) {
	t.Helper()
	ctx := t.Context()

	mgr.RunSyncPassOnce(ctx)
	status, err := mgr.Status(ctx)
	if err != nil || status.Stats.FailedCount != 3 || status.Stats.ReadyCount != 0 {
		t.Fatalf("expected 3 failed embeddings, got %+v err=%v", status.Stats, err)
	}
	if _, err = mgr.Reindex(ctx, adminID, false); err != nil {
		t.Fatal(err)
	}
	mgr.RunSyncPassOnce(ctx)

	page, err := logsSvc.List(ctx, model.AppLogQuery{Catalog: model.AppLogCatalogSearch, Limit: 20})
	if err != nil {
		t.Fatal(err)
	}
	var sawBatch, sawItem bool
	for _, entry := range page.Items {
		assertSearchErrorEntrySanitized(t, entry, secretKey)
		if entry.EventCode == "embedding_batch_failed" && entry.RepeatCount == 2 {
			sawBatch = true
		}
		if entry.EventCode == "embedding_item_failed" && entry.RepeatCount == 2 {
			sawItem = true
		}
	}
	if !sawBatch || !sawItem {
		t.Fatalf("expected folded batch & single-item failure logs (repeat=2), got %+v", page.Items)
	}
}

func assertSearchErrorEntrySanitized(t *testing.T, entry model.AppLogEntry, secretKey string) {
	t.Helper()
	if entry.Catalog != model.AppLogCatalogSearch || entry.Level != model.AppLogLevelError {
		t.Fatalf("unexpected log entry metadata: %+v", entry)
	}
	if strings.Contains(entry.Summary, secretKey) || strings.Contains(entry.Detail, secretKey) {
		t.Fatalf("secret leaked into search app log: %+v", entry)
	}
	if !strings.Contains(entry.Detail, "model=@cf/baai/bge-m3") {
		t.Fatalf("missing model metadata in detail: %+v", entry)
	}
}

func assertContextFailuresPerGameAndSummary(
	t *testing.T,
	mgr *search.Manager,
	logsSvc *applogs.Service,
	adminID string,
	gameIDs []string,
) {
	t.Helper()
	ctx := t.Context()

	if _, err := mgr.Reindex(ctx, adminID, false); err != nil {
		t.Fatal(err)
	}
	mgr.RunSyncPassOnce(ctx)

	ctxPage, err := logsSvc.List(ctx, model.AppLogQuery{
		Catalog: model.AppLogCatalogSearch, Search: "上下文长度", Limit: 20,
	})
	if err != nil || len(ctxPage.Items) != len(gameIDs) {
		t.Fatalf("expected %d per-game context-length failure logs, got len=%d err=%v",
			len(gameIDs), len(ctxPage.Items), err)
	}
	gotTargets := make([]string, len(ctxPage.Items))
	for i, item := range ctxPage.Items {
		gotTargets[i] = item.TargetKey
	}
	for _, id := range gameIDs {
		if !slices.Contains(gotTargets, id) {
			t.Fatalf("missing context-length failure log for game %s in %v", id, gotTargets)
		}
	}

	summary, err := logsSvc.RecentSummary(ctx, 60)
	if err != nil {
		t.Fatal(err)
	}
	foundSummary := slices.ContainsFunc(summary.Items, func(item model.AppLogCatalogSummary) bool {
		return item.Catalog == model.AppLogCatalogSearch && item.ErrorCount >= 5
	})
	if !foundSummary {
		t.Fatalf("missing search catalog in RecentSummary: %+v", summary.Items)
	}
}

type recordingEmbeddingServer struct {
	server  *httptest.Server
	mu      sync.Mutex
	batches [][]string
}

func newRecordingEmbeddingServer(t *testing.T, vecFn func(string) []float64) *recordingEmbeddingServer {
	t.Helper()
	rec := &recordingEmbeddingServer{}
	rec.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Input []string `json:"input"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		rec.mu.Lock()
		rec.batches = append(rec.batches, slices.Clone(req.Input))
		rec.mu.Unlock()

		type datum struct {
			Index     int       `json:"index"`
			Embedding []float64 `json:"embedding"`
		}
		data := make([]datum, len(req.Input))
		for i, text := range req.Input {
			data[i] = datum{Index: i, Embedding: vecFn(text)}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"data": data})
	}))
	t.Cleanup(rec.server.Close)
	return rec
}

func (r *recordingEmbeddingServer) drainBatches() [][]string {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := r.batches
	r.batches = nil
	return out
}

func TestIncrementalReindexRefreshesOutOfBandSQLEdits(t *testing.T) {
	t.Parallel()
	f := testsupport.Library(t)
	ctx := t.Context()

	const (
		oldDesc       = "初期原始舰队巡逻简介。"
		newDesc       = "包含全新量子星门跃迁探索剧情。"
		untouchedDesc = "海底探测器深潜冒险简介。"
	)
	gEdited := seedPublishedGame(t, f, "星际巡航", "StudioA", "太空射击", oldDesc, 1995, nil, true)
	gUntouched := seedPublishedGame(t, f, "深海潜行", "StudioB", "潜艇模拟", untouchedDesc, 1998, nil, true)

	rec := newRecordingEmbeddingServer(t, outOfBandTestVector)
	mgr := search.NewManager(f.Repository, nil, nil, time.Now, true)
	if err := mgr.LoadPersistedState(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := mgr.SaveConfig(ctx, f.Principal.User.ID, model.EmbeddingProviderConfig{
		Enabled: true, BaseURL: rec.server.URL + "/v1", APIKey: "secret-key-1234", Model: "@cf/baai/bge-m3",
	}); err != nil {
		t.Fatal(err)
	}

	mgr.RunSyncPassOnce(ctx)
	status, err := mgr.Status(ctx)
	if err != nil || status.Stats.ReadyCount != 2 || status.Stats.StaleCount != 0 || !status.SemanticAvailable {
		t.Fatalf("initial sync status = %+v err=%v", status, err)
	}
	rec.drainBatches()

	// Update ONLY gEdited directly via raw SQL, bypassing library.Service.
	if err = f.Repository.Execute(ctx, `UPDATE game_tab SET description = $1 WHERE id = $2`, newDesc, gEdited); err != nil {
		t.Fatal(err)
	}

	status, err = mgr.Reindex(ctx, f.Principal.User.ID, false)
	if err != nil || status.Control.Generation != 0 || status.Stats.ReadyCount != 1 || status.Stats.StaleCount != 1 {
		t.Fatalf("post-Reindex(force=false) status = %+v err=%v", status, err)
	}

	mgr.RunSyncPassOnce(ctx)
	assertOnlyEditedGameReembedded(t, rec.drainBatches(), newDesc)
	assertPostIncrementalReindexSearch(t, mgr, f.Principal, gEdited, gUntouched, newDesc)
}

func outOfBandTestVector(text string) []float64 {
	switch {
	case strings.Contains(text, "量子星门跃迁") || strings.Contains(text, "虫洞超光速航行"):
		return []float64{0.99, 0.14, 0.0, 0.0}
	case strings.Contains(text, "初期原始舰队"):
		return []float64{0.0, 0.99, 0.14, 0.0}
	case strings.Contains(text, "海底探测器"):
		return []float64{0.0, 0.0, 0.99, 0.14}
	default:
		return []float64{0.0, 0.0, 0.0, 1.0}
	}
}

func assertOnlyEditedGameReembedded(t *testing.T, batches [][]string, wantDesc string) {
	t.Helper()
	var items []string
	for _, batch := range batches {
		items = append(items, batch...)
	}
	if len(batches) != 1 || len(items) != 1 {
		t.Fatalf("expected 1 embed call with 1 item, got calls=%d items=%d (%v)", len(batches), len(items), items)
	}
	if !strings.Contains(items[0], "星际巡航") || !strings.Contains(items[0], wantDesc) {
		t.Fatalf("re-embedded text missing updated game content: %q", items[0])
	}
	if strings.Contains(items[0], "深海潜行") {
		t.Fatalf("untouched game should not be re-embedded: %q", items[0])
	}
}

func assertPostIncrementalReindexSearch(
	t *testing.T,
	mgr *search.Manager,
	p model.Principal,
	gEdited, gUntouched, newDesc string,
) {
	t.Helper()
	ctx := t.Context()

	status, err := mgr.Status(ctx)
	if err != nil || status.Stats.ReadyCount != 2 || status.Stats.StaleCount != 0 || status.Stats.PendingCount != 0 {
		t.Fatalf("post-sync status = %+v err=%v", status, err)
	}

	lexGame := assertSingleSearchHit(t, mgr, p, "量子星门跃迁", model.SearchModeLexical, gEdited)
	if lexGame.Description != newDesc {
		t.Fatalf("lexical hit description = %q, want %q", lexGame.Description, newDesc)
	}
	assertSingleSearchHit(t, mgr, p, "虫洞超光速航行", model.SearchModeSemantic, gEdited)
	assertSingleSearchHit(t, mgr, p, "虫洞超光速航行", model.SearchModeHybrid, gEdited)
	assertSingleSearchHit(t, mgr, p, "海底探测器", model.SearchModeSemantic, gUntouched)

	stalePage, err := mgr.SearchGames(ctx, p, model.Query{
		Limit: 10, Search: "初期原始舰队", SearchMode: model.SearchModeSemantic, IncludeNSFW: true,
	})
	if err != nil || len(stalePage.Items) != 0 {
		t.Fatalf("old vector should no longer match semantic search: items=%+v err=%v", stalePage.Items, err)
	}
}

func assertSingleSearchHit(
	t *testing.T,
	mgr *search.Manager,
	p model.Principal,
	query, mode, wantID string,
) model.Game {
	t.Helper()
	page, err := mgr.SearchGames(t.Context(), p, model.Query{
		Limit: 10, Search: query, SearchMode: mode, IncludeNSFW: true,
	})
	if err != nil {
		t.Fatalf("search(%q, %s) err = %v", query, mode, err)
	}
	if page.SearchMeta == nil || page.SearchMeta.EffectiveMode != mode || page.SearchMeta.Degraded {
		t.Fatalf("search(%q, %s) meta = %+v", query, mode, page.SearchMeta)
	}
	if len(page.Items) != 1 || page.Items[0].ID != wantID {
		t.Fatalf("search(%q, %s) items = %+v, want [%s]", query, mode, page.Items, wantID)
	}
	return page.Items[0]
}
