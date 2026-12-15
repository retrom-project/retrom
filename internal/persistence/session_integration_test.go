//go:build integration

package persistence_test

import (
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"

	"retrom/internal/authn"
	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/testsupport"
)

func TestSessionSlidingExpiryExtendsPastSevenAndNinetyDaysWithThrottle(t *testing.T) {
	t.Parallel()
	f := testsupport.Library(t)
	start := time.Date(2026, 10, 18, 0, 0, 0, 0, time.UTC)
	id := uuid.NewString()
	const token = "session-sliding-lifetime-test"
	if err := f.Repository.CreateSession(t.Context(), id, f.Principal.User.ID, token, start.UnixMilli()); err != nil {
		t.Fatal(err)
	}
	assertSessionExpiry(t, f.Repository, id, start.UnixMilli(),
		start.Add(authn.SessionIdleLifetime).UnixMilli(), start.Add(authn.SessionIdleLifetime).UnixMilli())

	for _, step := range []struct {
		after   time.Duration
		renew   bool
		wantNew bool
		seenAt  time.Duration
		expires time.Duration
	}{
		{12 * time.Hour, true, false, 0, 90 * 24 * time.Hour},
		{24*time.Hour - time.Millisecond, true, false, 0, 90 * 24 * time.Hour},
		{24 * time.Hour, true, true, 24 * time.Hour, 91 * 24 * time.Hour},
		{24*time.Hour + 30*time.Minute, true, false, 24 * time.Hour, 91 * 24 * time.Hour},
		{40 * 24 * time.Hour, false, false, 24 * time.Hour, 91 * 24 * time.Hour},
		{40 * 24 * time.Hour, true, true, 40 * 24 * time.Hour, 130 * 24 * time.Hour},
		{125 * 24 * time.Hour, true, true, 125 * 24 * time.Hour, 215 * 24 * time.Hour},
	} {
		at := start.Add(step.after).UnixMilli()
		principal, err := f.Repository.Authenticate(t.Context(), token, at, step.renew)
		if err != nil || principal.User.ID != f.Principal.User.ID || principal.SessionID != id {
			t.Fatalf("authenticate after %s (renew=%v): principal=%+v error=%v", step.after, step.renew, principal, err)
		}
		if principal.SessionRenewed != step.wantNew {
			t.Fatalf("authenticate after %s (renew=%v): renewed=%v want=%v", step.after, step.renew, principal.SessionRenewed, step.wantNew)
		}
		exp := start.Add(step.expires).UnixMilli()
		assertSessionExpiry(t, f.Repository, id, start.Add(step.seenAt).UnixMilli(), exp, exp)
	}

	expiredAt := start.Add(215 * 24 * time.Hour).UnixMilli()
	if _, err := f.Repository.Authenticate(t.Context(), token, expiredAt, true); !errors.Is(err, model.ErrUnauthorized) {
		t.Fatalf("expired after sliding error=%v", err)
	}
}

func TestSessionExpiresAfterNinetyDaysWithoutActivity(t *testing.T) {
	t.Parallel()
	for _, item := range []struct {
		name    string
		after   time.Duration
		allowed bool
	}{
		{"past former seven day limit", 7*24*time.Hour + time.Hour, true},
		{"just before idle expiry", 90*24*time.Hour - time.Millisecond, true},
		{"exact idle expiry", 90 * 24 * time.Hour, false},
		{"past idle expiry", 90*24*time.Hour + time.Millisecond, false},
	} {
		t.Run(item.name, func(t *testing.T) {
			t.Parallel()
			f := testsupport.Library(t)
			const now = int64(1000)
			id := uuid.NewString()
			const token = "idle-lifetime-test"
			if err := f.Repository.CreateSession(t.Context(), id, f.Principal.User.ID, token, now); err != nil {
				t.Fatal(err)
			}
			_, err := f.Repository.Authenticate(t.Context(), token, now+item.after.Milliseconds(), true)
			if item.allowed {
				if err != nil {
					t.Fatalf("authenticate after %s: %v", item.after, err)
				}
			} else {
				if !errors.Is(err, model.ErrUnauthorized) {
					t.Fatalf("expired session error=%v", err)
				}
				exp := now + authn.SessionIdleLifetime.Milliseconds()
				assertSessionExpiry(t, f.Repository, id, now, exp, exp)
			}
		})
	}
}

func TestLegacyShortSessionUpgradesOnFirstRenewal(t *testing.T) {
	t.Parallel()
	f := testsupport.Library(t)
	start := time.Date(2026, 10, 18, 0, 0, 0, 0, time.UTC)
	id := uuid.NewString()
	const token = "legacy-short-session"
	if err := f.Repository.CreateSession(t.Context(), id, f.Principal.User.ID, token, start.UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if err := f.Repository.Execute(t.Context(),
		"UPDATE auth_session_tab SET idle_expires_at_ms=$2,absolute_expires_at_ms=$3 WHERE id=$1",
		id, start.Add(3*24*time.Hour).UnixMilli(), start.Add(7*24*time.Hour).UnixMilli()); err != nil {
		t.Fatal(err)
	}
	at := start.Add(10 * time.Minute).UnixMilli()
	principal, err := f.Repository.Authenticate(t.Context(), token, at, true)
	if err != nil || !principal.SessionRenewed {
		t.Fatalf("legacy upgrade principal=%+v error=%v", principal, err)
	}
	exp := at + authn.SessionIdleLifetime.Milliseconds()
	assertSessionExpiry(t, f.Repository, id, at, exp, exp)
}

func TestExpireAuthSessionsRemovesOldExpiredAndRevokedOnly(t *testing.T) {
	t.Parallel()
	f := testsupport.Library(t)
	base := time.Date(2026, 10, 18, 0, 0, 0, 0, time.UTC)
	cutoff := base.UnixMilli()

	sessions := []struct {
		name      string
		idle      time.Time
		absolute  time.Time
		revokedAt *time.Time
		keep      bool
	}{
		{"active", base.Add(10 * 24 * time.Hour), base.Add(10 * 24 * time.Hour), nil, true},
		{"expired within retention", base.Add(time.Millisecond), base.Add(time.Millisecond), nil, true},
		{"expired past retention", base.Add(-time.Millisecond), base.Add(-time.Millisecond), nil, false},
		{"revoked within retention", base.Add(80 * 24 * time.Hour), base.Add(80 * 24 * time.Hour), ptrTime(base), true},
		{"revoked past retention", base.Add(80 * 24 * time.Hour), base.Add(80 * 24 * time.Hour), ptrTime(base.Add(-time.Millisecond)), false},
	}
	ids := make(map[string]bool, len(sessions))
	for _, item := range sessions {
		id := uuid.NewString()
		if err := f.Repository.CreateSession(t.Context(), id, f.Principal.User.ID, "cleanup-"+id, base.Add(-24*time.Hour).UnixMilli()); err != nil {
			t.Fatal(err)
		}
		var revoked any
		if item.revokedAt != nil {
			revoked = item.revokedAt.UnixMilli()
		}
		if err := f.Repository.Execute(t.Context(),
			"UPDATE auth_session_tab SET idle_expires_at_ms=$2,absolute_expires_at_ms=$3,revoked_at_ms=$4 WHERE id=$1",
			id, item.idle.UnixMilli(), item.absolute.UnixMilli(), revoked); err != nil {
			t.Fatal(err)
		}
		ids[id] = item.keep
	}
	if err := f.Repository.ExpireAuthSessions(t.Context(), cutoff); err != nil {
		t.Fatal(err)
	}
	for id, keep := range ids {
		count, err := f.Repository.Count(t.Context(), "SELECT count(*) FROM auth_session_tab WHERE id=$1", id)
		want := int64(0)
		if keep {
			want = 1
		}
		if err != nil || count != want {
			t.Fatalf("session %s count=%d want=%d error=%v", id, count, want, err)
		}
	}
}

func ptrTime(value time.Time) *time.Time {
	return &value
}

func assertSessionExpiry(t *testing.T, r *persistence.Repository, id string, seen, idle, absolute int64) {
	t.Helper()
	count, err := r.Count(t.Context(), `SELECT count(*) FROM auth_session_tab
 WHERE id=$1 AND last_seen_at_ms=$2 AND idle_expires_at_ms=$3 AND absolute_expires_at_ms=$4`,
		id, seen, idle, absolute)
	if err != nil || count != 1 {
		t.Fatalf("session expiry mismatch: seen=%d idle=%d absolute=%d matches=%d error=%v", seen, idle, absolute, count, err)
	}
}
