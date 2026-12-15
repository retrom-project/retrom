//go:build integration

package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"retrom/internal/authn"
	"retrom/internal/service/accounts"
	"retrom/internal/service/saves"
	"retrom/internal/service/tags"
	"retrom/internal/testsupport"
)

type sessionRenewalHarness struct {
	handler http.Handler
	server  *Server
	now     *time.Time
}

func newSessionRenewalHarness(t *testing.T, token string) sessionRenewalHarness {
	t.Helper()
	f := testsupport.Library(t)
	now := time.Date(2026, 10, 18, 0, 0, 0, 0, time.UTC)
	hasher := authn.NewPasswordHasher()
	hash, err := hasher.Hash(t.Context(), "current valid password")
	if err != nil {
		t.Fatal(err)
	}
	if err = f.Repository.Execute(t.Context(),
		"UPDATE user_credential_tab SET password_hash=$2 WHERE user_id=$1", f.Principal.User.ID, hash); err != nil {
		t.Fatal(err)
	}
	if err = f.Repository.CreateSession(t.Context(), uuid.NewString(), f.Principal.User.ID, token, now.UnixMilli()); err != nil {
		t.Fatal(err)
	}
	clock := func() time.Time { return now }
	s := &Server{
		CookieName: "retrom_session",
		Origin:     "https://retrom.example",
		Accounts: &accounts.Service{
			Repository: f.Repository,
			Hasher:     hasher,
			Blocklist:  &authn.FileBlocklist{},
			Now:        clock,
		},
		Tags:  &tags.Service{Repository: f.Repository, Now: clock},
		Saves: &saves.Service{Repository: f.Repository, Now: clock},
	}
	handler, err := s.Handler()
	if err != nil {
		t.Fatal(err)
	}
	return sessionRenewalHarness{handler: handler, server: s, now: &now}
}

func (h sessionRenewalHarness) call(t *testing.T, method, path, body, token string, includeCSRF bool) (int, []*http.Cookie, string) {
	t.Helper()
	r := httptest.NewRequestWithContext(t.Context(), method, path, strings.NewReader(body))
	if token != "" {
		r.AddCookie(&http.Cookie{Name: h.server.CookieName, Value: token})
	}
	if method != http.MethodGet && method != http.MethodHead {
		r.Header.Set("Origin", h.server.Origin)
		r.Header.Set("Sec-Fetch-Site", "same-origin")
		if body != "" {
			r.Header.Set("Content-Type", "application/json")
		}
		if includeCSRF {
			r.Header.Set("X-Retrom-Csrf", csrf(token))
		}
	}
	w := httptest.NewRecorder()
	h.handler.ServeHTTP(w, r)
	response := w.Result()
	defer func() { _ = response.Body.Close() }()
	return w.Code, response.Cookies(), w.Body.String()
}

func assertRenewedCookie(t *testing.T, cookies []*http.Cookie, token string) {
	t.Helper()
	if len(cookies) != 1 || cookies[0].Value != token || cookies[0].MaxAge != 90*24*60*60 || !cookies[0].Secure {
		t.Fatalf("unexpected renewed cookie: %+v", cookies)
	}
}

func TestSessionCookieRenewalAndExclusions(t *testing.T) {
	t.Parallel()
	const token = "renewal-http-session"
	h := newSessionRenewalHarness(t, token)

	*h.now = h.now.Add(12 * time.Hour)
	for _, path := range []string{"/api/v1/auth/context", "/api/v1/tags"} {
		code, cookies, _ := h.call(t, http.MethodGet, path, "", token, false)
		if code != http.StatusOK || len(cookies) != 0 {
			t.Fatalf("GET %s within window: status=%d cookies=%+v", path, code, cookies)
		}
	}

	*h.now = h.now.Add(12 * time.Hour)
	for _, item := range []struct {
		method string
		path   string
		body   string
		want   int
	}{
		{http.MethodHead, "/api/v1/tags", "", http.StatusOK},
		{http.MethodGet, "/api/v1/saves/" + uuid.NewString() + "/payload", "", http.StatusNotFound},
		{http.MethodPost, "/api/v1/admin/tags", `{"name":"RPG"}`, http.StatusForbidden},
	} {
		code, cookies, _ := h.call(t, item.method, item.path, item.body, token, false)
		if code != item.want || len(cookies) != 0 {
			t.Fatalf("%s %s: status=%d want=%d cookies=%+v", item.method, item.path, code, item.want, cookies)
		}
	}

	code, cookies, _ := h.call(t, http.MethodGet, "/api/v1/auth/context", "", token, false)
	if code != http.StatusOK {
		t.Fatalf("GET /api/v1/auth/context status=%d", code)
	}
	assertRenewedCookie(t, cookies, token)

	*h.now = h.now.Add(time.Minute)
	code, cookies, _ = h.call(t, http.MethodGet, "/api/v1/tags", "", token, false)
	if code != http.StatusOK || len(cookies) != 0 {
		t.Fatalf("throttled GET /api/v1/tags: status=%d cookies=%+v", code, cookies)
	}

	*h.now = h.now.Add(24 * time.Hour)
	code, cookies, _ = h.call(t, http.MethodGet, "/api/v1/tags", "", token, false)
	if code != http.StatusOK {
		t.Fatalf("GET /api/v1/tags after 24h status=%d", code)
	}
	assertRenewedCookie(t, cookies, token)
}

func TestPasswordChangeAndLogoutDoNotEmitExtraRenewalCookie(t *testing.T) {
	t.Parallel()
	const token = "rotation-http-session"
	h := newSessionRenewalHarness(t, token)

	*h.now = h.now.Add(25 * time.Hour)
	code, cookies, body := h.call(t, http.MethodPost, "/api/v1/auth/change-password",
		`{"currentPassword":"current valid password","newPassword":"another brand new password"}`, token, true)
	if code != http.StatusNoContent {
		t.Fatalf("change-password status=%d body=%s", code, body)
	}
	if len(cookies) != 1 || cookies[0].Value == "" || cookies[0].Value == token || cookies[0].MaxAge != 90*24*60*60 {
		t.Fatalf("unexpected change-password cookies: %+v", cookies)
	}
	rotated := cookies[0].Value

	*h.now = h.now.Add(25 * time.Hour)
	code, cookies, body = h.call(t, http.MethodPost, "/api/v1/auth/logout", "", rotated, true)
	if code != http.StatusNoContent {
		t.Fatalf("logout status=%d body=%s", code, body)
	}
	if len(cookies) != 1 || cookies[0].Value != "" || cookies[0].MaxAge != -1 {
		t.Fatalf("unexpected logout cookies: %+v", cookies)
	}
}
