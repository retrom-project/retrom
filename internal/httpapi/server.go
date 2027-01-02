package httpapi

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"retrom/internal/authn"
	"retrom/internal/format/backupcrypto"
	"retrom/internal/model"
	"retrom/internal/providersync"
	"retrom/internal/runtimeclient"
	"retrom/internal/service/accounts"
	"retrom/internal/service/applogs"
	"retrom/internal/service/backup"
	"retrom/internal/service/bios"
	"retrom/internal/service/directory"
	"retrom/internal/service/favorites"
	"retrom/internal/service/home"
	"retrom/internal/service/inputprofiles"
	"retrom/internal/service/library"
	"retrom/internal/service/recent"
	"retrom/internal/service/rooms"
	"retrom/internal/service/runs"
	"retrom/internal/service/saves"
	"retrom/internal/service/scans"
	"retrom/internal/service/search"
	"retrom/internal/service/tags"
	"retrom/internal/storage"
)

type (
	Server struct {
		Accounts            *accounts.Service
		Directory           *directory.Service
		Tags                *tags.Service
		Library             *library.Service
		Favorites           *favorites.Service
		InputProfiles       *inputprofiles.Service
		Recent              *recent.Service
		Runs                *runs.Service
		Rooms               *rooms.Service
		Saves               *saves.Service
		Home                *home.Service
		Bios                *bios.Service
		Scans               *scans.Service
		Search              *search.Manager
		Backup              *backup.Manager
		AppLogs             *applogs.Service
		Runtime             *runtimeclient.Client
		Storage             *storage.Store
		Sources             storage.Sources
		WebRoot             string
		Origin              string
		CookieName          string
		validate            func(*http.Request) error
		decodeSaveMetadata  func(string, *model.SaveInput) error
		compressedOnce      sync.Once
		compressed          *providersync.CompressedStore
		catalogCacheOnce    sync.Once
		fullCatalogCache    *cachedJSONPayload
		summaryCatalogCache *cachedJSONPayload
	}
	handler func(http.ResponseWriter, *http.Request, model.Principal) error
)

func (s *Server) Handler() (http.Handler, error) {
	var err error
	s.validate, err = contractValidator()
	if err != nil {
		return nil, err
	}
	s.decodeSaveMetadata, err = saveMetadataValidator()
	if err != nil {
		return nil, err
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health/live", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
	mux.HandleFunc("GET /health/ready", s.public(s.ready))
	mux.HandleFunc("GET /api/v1/health/ready", s.open(s.ready))
	mux.HandleFunc("GET /api/v1/auth/context", s.open(s.authContext))
	mux.HandleFunc("POST /api/v1/auth/login", s.open(s.login))
	mux.HandleFunc("POST /api/v1/auth/initialize", s.open(s.initialize))
	mux.HandleFunc("POST /api/v1/auth/logout", s.open(s.logout))
	mux.HandleFunc("POST /api/v1/auth/change-password", s.authorizedWithoutRenew(s.password))
	mux.HandleFunc("PATCH /api/v1/account/preferences", s.authorized(s.updatePreferences, false))
	mux.HandleFunc("GET /api/v1/admin/users", s.authorized(s.users, true))
	mux.HandleFunc("PATCH /api/v1/admin/users/{userId}", s.authorized(s.updateUser, true))
	s.routes(mux)
	return securityHeaders(mux), nil
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "private, no-store")
		next.ServeHTTP(w, r)
	})
}

func (s *Server) public(next handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		r, cancel := boundedRequest(r)
		defer cancel()
		if r.Method != "GET" && r.Method != "HEAD" && !s.originValid(r) {
			writeError(w, model.ErrForbidden)
			return
		}
		if err := next(w, r, model.Principal{}); err != nil {
			writeError(w, err)
		}
	}
}

func (s *Server) open(next handler) http.HandlerFunc {
	return s.public(func(w http.ResponseWriter, r *http.Request, p model.Principal) error {
		if err := s.validate(r); err != nil {
			return err
		}
		return next(w, r, p)
	})
}

func (s *Server) authorized(next handler, admin bool) http.HandlerFunc {
	return s.authorize(next, admin, true)
}

func (s *Server) authorizedWithoutRenew(next handler) http.HandlerFunc {
	return s.authorize(next, false, false)
}

func (s *Server) authorize(next handler, admin, renew bool) http.HandlerFunc {
	return s.public(func(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
		cookie, err := r.Cookie(s.CookieName)
		if err != nil {
			return model.ErrUnauthorized
		}
		validCSRF := r.Method == http.MethodGet || r.Method == http.MethodHead ||
			hmac.Equal([]byte(r.Header.Get("X-Retrom-Csrf")), []byte(csrf(cookie.Value)))
		p, err := s.Accounts.Authenticate(r.Context(), cookie.Value, renew && r.Method != http.MethodHead && validCSRF)
		if err != nil {
			return wrap(err)
		}
		if admin {
			if err = p.Admin(); err != nil {
				return wrap(err)
			}
		}
		if !validCSRF {
			return model.ErrForbidden
		}
		if err = s.validate(r); err != nil {
			return err
		}
		if p.SessionRenewed {
			s.setCookie(w, cookie.Value)
		}
		return next(w, r, p)
	})
}

func (s *Server) originValid(r *http.Request) bool {
	return r.Header.Get("Origin") == s.Origin && len(r.Header.Values("Origin")) == 1 &&
		(r.Header.Get("Sec-Fetch-Site") == "" || r.Header.Get("Sec-Fetch-Site") == "same-origin")
}

func (s *Server) principal(r *http.Request, renew bool) (model.Principal, string, error) {
	cookie, err := r.Cookie(s.CookieName)
	if err != nil {
		return model.Principal{}, "", model.ErrUnauthorized
	}
	p, err := s.Accounts.Authenticate(r.Context(), cookie.Value, renew && r.Method != http.MethodHead)
	return p, cookie.Value, wrap(err)
}

func csrf(token string) string {
	hash := hmac.New(sha256.New, []byte(token))
	hash.Write([]byte("retrom-csrf"))
	return base64.RawURLEncoding.EncodeToString(hash.Sum(nil))
}

func (s *Server) setCookie(w http.ResponseWriter, token string) {
	cookie := &http.Cookie{
		Name: s.CookieName, Value: token, Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode,
		Secure: strings.HasPrefix(s.Origin, "https://"), MaxAge: int(authn.SessionIdleLifetime / time.Second),
	}
	if token == "" {
		cookie.MaxAge = -1
		cookie.Expires = time.Unix(0, 0)
	}
	http.SetCookie(w, cookie)
}

func decode(r *http.Request, value any) error {
	return strictJSON(http.MaxBytesReader(nil, r.Body, 1024*1024), value)
}

func respond(w http.ResponseWriter, r *http.Request, value any) error {
	return respondCompressedJSON(w, r, value)
}

func respondStatus(w http.ResponseWriter, r *http.Request, status int, value any) error {
	return respondCompressedJSONStatus(w, r, status, value)
}

// errorResponses maps domain errors to responses; the first match wins.
var errorResponses = []struct {
	err           error
	status        int
	code, message string
}{
	{model.ErrInvalid, 400, "INVALID_INPUT", "Input is invalid"},
	{model.ErrUnauthorized, 401, "AUTHENTICATION_REQUIRED", "Sign in to continue"},
	{model.ErrForbidden, 403, "FORBIDDEN", "Operation is not permitted"},
	{model.ErrNotFound, 404, "NOT_FOUND", "Item is unavailable"},
	{model.ErrTagNameConflict, 409, "TAG_NAME_CONFLICT", "A tag with this name already exists"},
	{model.ErrConflict, 409, "VERSION_CONFLICT", "Item changed; refresh and try again"},
	{model.ErrUnavailable, 503, "SERVICE_UNAVAILABLE", "Service is temporarily unavailable"},
	{model.ErrRateLimited, 429, "RATE_LIMITED", "Try again later"},
	{model.ErrBIOSMissing, 409, "BIOS_MISSING", "Required BIOS is not installed; check BIOS management"},
	{model.ErrContextExpired, 409, "CONTEXT_EXPIRED", "Run context expired; preserve unsaved progress"},
	{model.ErrUploadOffset, 409, "UPLOAD_OFFSET_CONFLICT", "Upload offset changed; read the received bytes and resume"},
	{model.ErrUploadLimit, 409, "UPLOAD_LIMIT", "Too many uploads are in progress"},
	{model.ErrStorageFull, 507, "INSUFFICIENT_STORAGE", "Not enough free space for content"},
	{
		search.ErrEmbeddingNotConfigured, 409, "EMBEDDING_NOT_CONFIGURED",
		"Embedding provider is not configured",
	},
	{
		search.ErrEmbeddingConfigImmutable, 409, "EMBEDDING_CONFIG_IMMUTABLE",
		"Model, dimensions, and maxInputRunes cannot be changed once configured; " +
			"delete the current configuration before reconfiguring",
	},
	{backup.ErrBackupDisabled, 503, "BACKUP_DISABLED", "S3 backup is not configured"},
	{backup.ErrBackupS3NotConfigured, 503, "BACKUP_S3_NOT_CONFIGURED", "S3 remote storage is not configured"},
	{
		backup.ErrBackupRemoteUnavailable, 503, "BACKUP_REMOTE_UNAVAILABLE",
		"Remote S3 storage is unreachable; check S3 endpoint, credentials, or system logs",
	},
	{backup.ErrBackupBusy, 409, "BACKUP_BUSY", "Another backup operation is already in progress"},
	{backup.ErrBackupSyncPaused, 409, "BACKUP_SYNC_PAUSED", "Backup sync is paused; resume sync before triggering"},
	{
		backup.ErrBackupSyncActive, 409, "BACKUP_SYNC_ACTIVE",
		"Pause backup sync before deleting the S3 storage configuration",
	},
	{
		backup.ErrBackupS3AlreadyConfigured, 409, "BACKUP_S3_ALREADY_CONFIGURED",
		"S3 remote storage is already configured; delete the current configuration before reconfiguring",
	},
	{
		backup.ErrBackupKeyChangeConflict, 409, "BACKUP_KEY_CHANGE_CONFLICT",
		"Cannot change encryption key while objects synced with a different key exist",
	},
	{
		backup.ErrSnapshotNotReady, 409, "BACKUP_SNAPSHOT_NOT_READY",
		"Wait until all active library files are synced before creating a snapshot",
	},
	{
		backup.ErrGCAborted, 409, "BACKUP_GC_ABORTED",
		"Remote GC aborted because an existing snapshot could not be verified",
	},
	{backup.ErrSnapshotCorrupt, 400, "INVALID_INPUT", "Snapshot file is invalid or corrupted"},
	{
		backupcrypto.ErrKeyMismatch, 400, "BACKUP_KEY_MISMATCH",
		"Backup encryption key does not match the snapshot",
	},
	{backupcrypto.ErrInvalidKey, 400, "INVALID_INPUT", "Backup encryption key is invalid"},
	{backupcrypto.ErrInvalidFormat, 400, "INVALID_INPUT", "Backup snapshot format is invalid"},
	{backupcrypto.ErrAuthFailed, 400, "INVALID_INPUT", "Backup decryption authentication failed"},
	{backupcrypto.ErrTruncatedInput, 400, "INVALID_INPUT", "Backup stream is truncated"},
	{backupcrypto.ErrTrailingBytes, 400, "INVALID_INPUT", "Backup stream has unexpected trailing bytes"},
	{backupcrypto.ErrMissingTrailer, 400, "INVALID_INPUT", "Backup snapshot is incomplete"},
	{backupcrypto.ErrSnapshotMismatch, 400, "INVALID_INPUT", "Backup snapshot record count mismatch"},
}

func writeError(w http.ResponseWriter, err error) {
	status, code, message := http.StatusInternalServerError, "INTERNAL_ERROR", "Request could not be completed"
	var contentError *model.RuntimeContentError
	if errors.As(err, &contentError) {
		status, code, message = 400, contentError.Code, contentError.Message
	} else {
		for _, response := range errorResponses {
			if errors.Is(err, response.err) {
				status, code, message = response.status, response.code, response.message
				break
			}
		}
	}
	if status == http.StatusTooManyRequests {
		w.Header().Set("Retry-After", "900")
	}
	if status == 500 {
		slog.Error("HTTP request failed", "error", err)
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if encodeErr := json.NewEncoder(w).Encode(map[string]string{"code": code, "message": message}); encodeErr != nil {
		slog.Error("write HTTP error", "error", encodeErr)
	}
}

func (s *Server) clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return "unknown"
	}
	remote := net.ParseIP(host)
	if !internalProxy(remote) {
		return host
	}
	values := r.Header.Values("X-Forwarded-For")
	if len(values) != 1 {
		return host
	}
	chain := strings.Split(values[0], ",")
	if len(chain) > 16 {
		return host
	}
	for i := len(chain) - 1; i >= 0; i-- {
		ip := net.ParseIP(strings.TrimSpace(chain[i]))
		if ip == nil {
			return host
		}
		if i == 0 || !internalProxy(ip) {
			return ip.String()
		}
	}
	return host
}

func internalProxy(ip net.IP) bool {
	return ip.IsPrivate() || ip.IsLoopback()
}

func wrap(err error) error {
	if err == nil {
		return nil
	}
	return fmt.Errorf("HTTP operation: %w", err)
}
