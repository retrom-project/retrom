//go:build integration

package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/service/accounts"
	"retrom/internal/service/inputprofiles"
	"retrom/internal/testsupport"
)

type inputProfileTestEnv struct {
	fixture testsupport.Fixture
	handler http.Handler
	origin  string
	cookie  string
	tokenA  string
	tokenB  string
}

func setupInputProfileHTTP(t *testing.T) *inputProfileTestEnv {
	t.Helper()
	f := testsupport.Library(t)
	f.Publish(t)

	member := model.User{
		ID: uuid.NewString(), Username: "player2", DisplayName: "Player 2", Role: "user", Status: "active",
	}
	if err := f.Repository.CreateUser(t.Context(), member, "test-hash", 1000); err != nil {
		t.Fatal(err)
	}
	tokenA := "ip-a-" + f.Principal.User.ID
	tokenB := "ip-b-" + member.ID
	for _, pair := range []struct{ userID, token string }{{f.Principal.User.ID, tokenA}, {member.ID, tokenB}} {
		if err := f.Repository.CreateSession(t.Context(), uuid.NewString(), pair.userID, pair.token, 1000); err != nil {
			t.Fatal(err)
		}
	}

	catalog := func(_ context.Context) (model.Catalog, error) {
		return model.Catalog{Cores: []model.Core{{ID: "fceumm", Name: "NES (FCEUmm)"}}}, nil
	}
	now := func() time.Time { return time.UnixMilli(5000) }
	srv := &Server{
		Accounts:      &accounts.Service{Repository: f.Repository, Now: now},
		InputProfiles: &inputprofiles.Service{Repository: f.Repository, Catalog: catalog, Now: now},
		Origin:        "http://retrom.test",
		CookieName:    "retrom_session",
	}
	handler, err := srv.Handler()
	if err != nil {
		t.Fatal(err)
	}
	return &inputProfileTestEnv{
		fixture: f, handler: handler, origin: srv.Origin, cookie: srv.CookieName, tokenA: tokenA, tokenB: tokenB,
	}
}

func (e *inputProfileTestEnv) request(t *testing.T, method, target, token string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var reader *bytes.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(raw)
	} else {
		reader = bytes.NewReader(nil)
	}
	r := httptest.NewRequestWithContext(t.Context(), method, target, reader)
	r.Header.Set("Origin", e.origin)
	if body != nil {
		r.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		r.AddCookie(&http.Cookie{Name: e.cookie, Value: token})
		r.Header.Set("X-Retrom-Csrf", csrf(token))
	}
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, r)
	return rec
}

func TestInputProfilesHTTPUpsertValidationAndCAS(t *testing.T) {
	t.Parallel()
	env := setupInputProfileHTTP(t)

	putGlobal := env.request(t, http.MethodPut, "/api/v1/input-profiles/global/default", env.tokenA, map[string]any{
		"bindings": map[string]any{
			"ports": map[string]any{"0": map[string]any{"keyboard": map[string]any{"south": []string{"KeyP"}}}},
		},
		"expectedVersion": 0,
	})
	assertHTTPStatus(t, putGlobal, http.StatusOK)

	conflict := env.request(t, http.MethodPut, "/api/v1/input-profiles/global/default", env.tokenA, map[string]any{
		"bindings":        map[string]any{"ports": map[string]any{}},
		"expectedVersion": 0,
	})
	assertHTTPStatus(t, conflict, http.StatusConflict)

	badCore := env.request(t, http.MethodPut, "/api/v1/input-profiles/core/nonexistent_core", env.tokenA, map[string]any{
		"bindings": map[string]any{"ports": map[string]any{}},
	})
	assertHTTPStatus(t, badCore, http.StatusNotFound)

	badAction := env.request(t, http.MethodPut, "/api/v1/input-profiles/global/default", env.tokenA, map[string]any{
		"bindings": map[string]any{
			"ports": map[string]any{"0": map[string]any{"keyboard": map[string]any{"bad_action": []string{"KeyA"}}}},
		},
	})
	assertHTTPStatus(t, badAction, http.StatusBadRequest)
}

func TestInputProfilesHTTPEffectiveListAndDelete(t *testing.T) {
	t.Parallel()
	env := setupInputProfileHTTP(t)
	gameID := env.fixture.Game.ID

	assertHTTPStatus(t, env.request(t, http.MethodPut, "/api/v1/input-profiles/global/default", env.tokenA, map[string]any{
		"bindings": map[string]any{"ports": map[string]any{"0": map[string]any{"keyboard": map[string]any{"south": []string{"KeyP"}}}}},
	}), http.StatusOK)
	assertHTTPStatus(t, env.request(t, http.MethodPut, "/api/v1/input-profiles/core/fceumm", env.tokenA, map[string]any{
		"bindings": map[string]any{"ports": map[string]any{"1": map[string]any{"keyboard": map[string]any{"south": []string{"Numpad1"}}}}},
	}), http.StatusOK)
	assertHTTPStatus(t, env.request(t, http.MethodPut, "/api/v1/input-profiles/game/"+gameID, env.tokenA, map[string]any{
		"bindings": map[string]any{"ports": map[string]any{"0": map[string]any{"keyboard": map[string]any{"east": []string{}}}}},
	}), http.StatusOK)

	effA := env.request(t, http.MethodGet, "/api/v1/input-profiles/effective?coreId=fceumm&gameId="+gameID, env.tokenA, nil)
	assertHTTPStatus(t, effA, http.StatusOK)
	var effective model.EffectiveInputProfiles
	if err := json.Unmarshal(effA.Body.Bytes(), &effective); err != nil {
		t.Fatal(err)
	}
	if effective.Global == nil || effective.Core == nil || effective.Game == nil || effective.Core.CoreName != "NES (FCEUmm)" {
		t.Fatalf("unexpected effective A: %+v", effective)
	}

	effB := env.request(t, http.MethodGet, "/api/v1/input-profiles/effective?coreId=fceumm&gameId="+gameID, env.tokenB, nil)
	assertHTTPStatus(t, effB, http.StatusOK)
	var effectiveB model.EffectiveInputProfiles
	if err := json.Unmarshal(effB.Body.Bytes(), &effectiveB); err != nil {
		t.Fatal(err)
	}
	if effectiveB.Global != nil || effectiveB.Core != nil || effectiveB.Game != nil {
		t.Fatalf("expected empty effective for B: %+v", effectiveB)
	}

	listCore := env.request(t, http.MethodGet, "/api/v1/input-profiles?scope=core", env.tokenA, nil)
	assertHTTPStatus(t, listCore, http.StatusOK)
	var listRes model.List[model.UserInputProfile]
	if err := json.Unmarshal(listCore.Body.Bytes(), &listRes); err != nil {
		t.Fatal(err)
	}
	if len(listRes.Items) != 1 || listRes.Items[0].ScopeKey != "fceumm" {
		t.Fatalf("unexpected list core: %+v", listRes)
	}

	del := env.request(t, http.MethodDelete, "/api/v1/input-profiles/game/"+gameID, env.tokenA, nil)
	assertHTTPStatus(t, del, http.StatusNoContent)
}

func assertHTTPStatus(t *testing.T, rec *httptest.ResponseRecorder, want int) {
	t.Helper()
	if rec.Code != want {
		t.Fatalf("status=%d want=%d body=%s", rec.Code, want, rec.Body.String())
	}
}
