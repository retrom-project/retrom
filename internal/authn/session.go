package authn

import "time"

const (
	// SessionIdleLifetime keeps active sessions and browser cookies valid across 90 days of inactivity.
	SessionIdleLifetime = 90 * 24 * time.Hour
	// SessionRenewInterval throttles sliding session extensions and Set-Cookie re-issuance.
	SessionRenewInterval = 24 * time.Hour
	// SessionRetentionAfterExpiry keeps expired or revoked session rows briefly before cleanup.
	SessionRetentionAfterExpiry = 30 * 24 * time.Hour
)
