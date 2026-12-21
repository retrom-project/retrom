//go:build integration

package httpapi

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/service/accounts"
	"retrom/internal/service/directory"
	"retrom/internal/service/favorites"
	"retrom/internal/service/library"
	"retrom/internal/service/saves"
	"retrom/internal/service/tags"
	"retrom/internal/testsupport"
)

const testNSFWToken = "nsfw-http-token"

func TestHTTPNSFWPreferencesAndAdminBypass(t *testing.T) {
	t.Parallel()
	f, h, now := newNSFWHTTPHarness(t)
	nsfwGameID := seedNSFWHTTPFixture(t, f, h, now)

	// Default allowNsfw=false: user routes filter NSFW, admin routes see all, detail stays accessible.
	assertHTTPListTotal(t, h, "/api/v1/games", 1)
	assertHTTPListTotal(t, h, "/api/v1/admin/games", 2)
	assertHTTPListTotal(t, h, "/api/v1/tags", 0)
	assertHTTPListTotal(t, h, "/api/v1/admin/tags", 1)
	status, _, body := h.call(t, http.MethodGet, "/api/v1/games/"+nsfwGameID, "", testNSFWToken, false)
	if status != http.StatusOK {
		t.Fatalf("direct detail should not hard-block: status=%d body=%s", status, body)
	}

	assertToggleAllowNSFW(t, h, true)
	assertHTTPListTotal(t, h, "/api/v1/games", 2)
	assertHTTPListTotal(t, h, "/api/v1/tags", 1)

	assertToggleAllowNSFW(t, h, false)
	assertHTTPListTotal(t, h, "/api/v1/games", 1)
	assertHTTPListTotal(t, h, "/api/v1/admin/games", 2)
}

func newNSFWHTTPHarness(t *testing.T) (testsupport.Fixture, sessionRenewalHarness, time.Time) {
	t.Helper()
	f := testsupport.Library(t)
	now := time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)
	if err := f.Repository.CreateSession(
		t.Context(), uuid.NewString(), f.Principal.User.ID, testNSFWToken, now.UnixMilli(),
	); err != nil {
		t.Fatal(err)
	}
	clock := func() time.Time { return now }
	s := &Server{
		CookieName: "retrom_session",
		Origin:     "https://retrom.example",
		Accounts:   &accounts.Service{Repository: f.Repository, Now: clock},
		Directory:  &directory.Service{Repository: f.Repository, Now: clock},
		Tags:       &tags.Service{Repository: f.Repository, Now: clock},
		Library:    &library.Service{Repository: f.Repository, Now: clock},
		Favorites:  &favorites.Service{Repository: f.Repository, Now: clock},
		Saves:      &saves.Service{Repository: f.Repository, Now: clock},
	}
	handler, err := s.Handler()
	if err != nil {
		t.Fatal(err)
	}
	return f, sessionRenewalHarness{handler: handler, server: s, now: &now}, now
}

func seedNSFWHTTPFixture(
	t *testing.T,
	f testsupport.Fixture,
	h sessionRenewalHarness,
	now time.Time,
) string {
	t.Helper()
	status, _, body := h.call(t, http.MethodPost, "/api/v1/admin/tags", `{"name":"R18","nsfw":true}`, testNSFWToken, true)
	if status != http.StatusOK {
		t.Fatalf("create nsfw tag status=%d body=%s", status, body)
	}
	var nsfwTag model.Tag
	if err := json.Unmarshal([]byte(body), &nsfwTag); err != nil || !nsfwTag.NSFW {
		t.Fatalf("created tag=%+v err=%v", nsfwTag, err)
	}

	f.Game.Input.Title = "Alpha Clean"
	f.Publish(t)
	nsfwGameID := uuid.NewString()
	nsfwGame := model.PreparedGame{
		ID: nsfwGameID, ContentHash: "nsfw-http-hash",
		Input: model.GameInput{
			PlatformInstanceID: f.DirectoryID, Title: "Beta Adult",
			RuntimeConfig: json.RawMessage(`{"content":{"kind":"SINGLE_FILE","entryFile":"adult.nes"}}`),
			TagIDs:        []string{nsfwTag.ID},
		}, Files: []model.GameFile{{
			ID: uuid.NewString(), LogicalKey: "adult.nes", Role: "ROM",
			StorageKey: "unused-adult-key", SizeBytes: 3, SHA256: "nsfw-http-hash",
		}},
	}
	err := f.Repository.Transaction(t.Context(), func(tx *persistence.Repository) error {
		if createErr := tx.CreateGame(t.Context(), f.Principal.User.ID, nsfwGame, now.UnixMilli()); createErr != nil {
			return createErr
		}
		return tx.TransitionGame(t.Context(), nsfwGameID, "pending_review", "published", 1, now.UnixMilli())
	})
	if err != nil {
		t.Fatal(err)
	}
	return nsfwGameID
}

func assertHTTPListTotal(t *testing.T, h sessionRenewalHarness, path string, want int64) {
	t.Helper()
	code, _, resp := h.call(t, http.MethodGet, path, "", testNSFWToken, false)
	if code != http.StatusOK {
		t.Fatalf("%s status=%d body=%s", path, code, resp)
	}
	var page struct {
		Total int64 `json:"total"`
	}
	if err := json.Unmarshal([]byte(resp), &page); err != nil || page.Total != want {
		t.Fatalf("%s total=%d want=%d err=%v body=%s", path, page.Total, want, err, resp)
	}
}

func assertToggleAllowNSFW(t *testing.T, h sessionRenewalHarness, allow bool) {
	t.Helper()
	payload := `{"allowNsfw":false}`
	if allow {
		payload = `{"allowNsfw":true}`
	}
	status, _, body := h.call(t, http.MethodPatch, "/api/v1/account/preferences", payload, testNSFWToken, true)
	if status != http.StatusOK {
		t.Fatalf("toggle allowNsfw=%v status=%d body=%s", allow, status, body)
	}
	var user model.User
	if err := json.Unmarshal([]byte(body), &user); err != nil || user.AllowNSFW != allow {
		t.Fatalf("updated user=%+v want allowNsfw=%v err=%v", user, allow, err)
	}
}
