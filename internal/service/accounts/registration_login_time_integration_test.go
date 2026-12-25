//go:build integration

package accounts

import (
	"strings"
	"testing"
	"time"

	"retrom/internal/authn"
	"retrom/internal/model"
	"retrom/internal/testsupport"
)

func newIntegrationAccountService(t *testing.T, clock func() time.Time) *Service {
	t.Helper()
	return &Service{
		Repository:       testsupport.Database(t),
		Hasher:           authn.NewPasswordHasher(),
		Blocklist:        &authn.FileBlocklist{},
		LinkKey:          []byte("0123456789abcdef0123456789abcdef"),
		PublicOrigin:     "https://retrom.example",
		Now:              clock,
		DisableRateLimit: true,
	}
}

func assertLastLoginAt(t *testing.T, label string, got *int64, want int64) {
	t.Helper()
	if got == nil || *got != want {
		t.Fatalf("%s LastLoginAtMs = %v, want %d", label, got, want)
	}
}

func findListedUser(t *testing.T, items []model.User, id string) model.User {
	t.Helper()
	for _, item := range items {
		if item.ID == id {
			return item
		}
	}
	t.Fatalf("user %s missing from admin user list", id)
	return model.User{}
}

func TestInitializeRecordsInitialLoginTime(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 25, 6, 0, 0, 0, time.UTC)
	svc := newIntegrationAccountService(t, func() time.Time { return now })

	initAt := now.UnixMilli()
	admin, session, err := svc.Initialize(
		t.Context(),
		"founder",
		"Founder Admin",
		"founder-strong-passphrase-2026",
		"127.0.0.1",
	)
	if err != nil {
		t.Fatalf("Initialize failed: %v", err)
	}
	if session == "" {
		t.Fatal("Initialize returned empty session token")
	}
	assertLastLoginAt(t, "Initialize response", admin.LastLoginAtMs, initAt)

	persisted, err := svc.Repository.User(t.Context(), admin.ID)
	if err != nil {
		t.Fatalf("load initialized admin: %v", err)
	}
	assertLastLoginAt(t, "persisted admin", persisted.LastLoginAtMs, initAt)
}

func TestInvitationRegistrationRecordsInitialLoginTime(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 25, 6, 0, 0, 0, time.UTC)
	svc := newIntegrationAccountService(t, func() time.Time { return now })

	admin, _, err := svc.Initialize(
		t.Context(),
		"founder",
		"Founder Admin",
		"founder-strong-passphrase-2026",
		"127.0.0.1",
	)
	if err != nil {
		t.Fatalf("Initialize failed: %v", err)
	}

	now = now.Add(5 * time.Minute)
	link, err := svc.CreateLink(t.Context(), model.Principal{User: admin}, "invitation", "user", "", 24)
	if err != nil {
		t.Fatalf("CreateLink failed: %v", err)
	}
	_, token, found := strings.Cut(link.URL, "#token=")
	if !found || token == "" {
		t.Fatalf("unexpected invitation link URL: %q", link.URL)
	}

	now = now.Add(10 * time.Minute)
	registerAt := now.UnixMilli()
	member, session, err := svc.Accept(
		t.Context(),
		token,
		"newplayer",
		"New Player",
		"member-strong-passphrase-2026",
		"127.0.0.1",
	)
	if err != nil {
		t.Fatalf("Accept failed: %v", err)
	}
	if session == "" {
		t.Fatal("Accept returned empty session token")
	}
	assertLastLoginAt(t, "Accept response", member.LastLoginAtMs, registerAt)

	page, err := svc.Users(t.Context(), model.Principal{User: admin}, model.Query{Limit: 24})
	if err != nil {
		t.Fatalf("Users list failed: %v", err)
	}
	listed := findListedUser(t, page.Items, member.ID)
	assertLastLoginAt(t, "admin user list", listed.LastLoginAtMs, registerAt)
}

func TestBootstrapTestLeavesLastLoginNilUntilLogin(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 25, 7, 0, 0, 0, time.UTC)
	svc := newIntegrationAccountService(t, func() time.Time { return now })
	if err := svc.BootstrapTest(t.Context()); err != nil {
		t.Fatalf("BootstrapTest failed: %v", err)
	}
	user, _, err := svc.Repository.Credential(t.Context(), "test")
	if err != nil {
		t.Fatalf("load test user: %v", err)
	}
	if user.LastLoginAtMs != nil {
		t.Fatalf("BootstrapTest LastLoginAtMs = %v, want nil", *user.LastLoginAtMs)
	}
}
