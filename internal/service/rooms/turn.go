package rooms

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
	"fmt"
	"strings"
	"time"

	"retrom/internal/model"
)

const defaultTurnTTL = 10 * time.Minute

type IceConfigProvider struct {
	StunURLs   []string
	TurnURLs   []string
	TurnSecret string
	TurnTTL    time.Duration
}

func ParseCSVURLs(raw string) []string {
	parts := strings.Split(raw, ",")
	result := make([]string, 0, len(parts))
	for _, part := range parts {
		trimmed := strings.TrimSpace(part)
		if trimmed != "" {
			result = append(result, trimmed)
		}
	}
	return result
}

func (p IceConfigProvider) Build(userID string, now time.Time) model.RoomIceConfig {
	ttl := p.TurnTTL
	if ttl <= 0 {
		ttl = defaultTurnTTL
	}
	expiresAt := now.Add(ttl)
	servers := make([]model.IceServer, 0, 2)
	if len(p.StunURLs) > 0 {
		servers = append(servers, model.IceServer{URLs: append([]string(nil), p.StunURLs...)})
	}
	if len(p.TurnURLs) > 0 && p.TurnSecret != "" {
		username := fmt.Sprintf("%d:%s", expiresAt.Unix(), userID)
		mac := hmac.New(sha1.New, []byte(p.TurnSecret))
		_, _ = mac.Write([]byte(username))
		credential := base64.StdEncoding.EncodeToString(mac.Sum(nil))
		servers = append(servers, model.IceServer{
			URLs:       append([]string(nil), p.TurnURLs...),
			Username:   username,
			Credential: credential,
		})
	}
	return model.RoomIceConfig{
		IceServers:  servers,
		ExpiresAtMs: expiresAt.UnixMilli(),
	}
}
