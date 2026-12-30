package httpapi

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"retrom/internal/model"
)

func (s *Server) gameTranslations(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	state, err := s.Library.Translations(r.Context(), p, r.PathValue("gameId"), r.URL.Query().Get("coreId"))
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, state)
}

func (s *Server) uploadTranslation(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	r.Body = http.MaxBytesReader(w, r.Body, model.MaximumTranslationBytes+1024*1024)
	if err := r.ParseMultipartForm(1024 * 1024); err != nil {
		return model.ErrInvalid
	}
	defer removeMultipart(r.MultipartForm)
	file, _, err := r.FormFile("file")
	if err != nil {
		return model.ErrInvalid
	}
	defer closeFile(file)
	activate := true
	if raw := strings.TrimSpace(r.FormValue("activate")); raw != "" {
		parsed, parseErr := strconv.ParseBool(raw)
		if parseErr != nil {
			return model.ErrInvalid
		}
		activate = parsed
	}
	result, err := s.Library.UploadTranslation(
		r.Context(), p, r.PathValue("gameId"),
		r.FormValue("coreId"), r.FormValue("name"), r.FormValue("language"), activate, file,
	)
	if err != nil {
		return wrap(err)
	}
	s.notifyBackup()
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	return respond(w, r, result)
}

func (s *Server) setActiveTranslation(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input struct {
		TranslationID *string `json:"translationId"`
	}
	if err := decode(r, &input); err != nil {
		return err
	}
	state, err := s.Library.SetActiveTranslation(r.Context(), p, r.PathValue("gameId"), input.TranslationID)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, state)
}

func (s *Server) downloadTranslation(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	item, file, err := s.Library.OpenTranslation(
		r.Context(), p, r.PathValue("gameId"), r.PathValue("translationId"),
	)
	if err != nil {
		return wrap(err)
	}
	defer closeFile(file)
	filename := safeDownloadStem(item.Name, item.Engine) + "-translation.json"
	if s.Storage != nil && len(r.Header.Values("Range")) == 0 && r.Header.Get("If-Match") == "" {
		w.Header().Set("Vary", "Accept-Encoding")
		if encoding := negotiateProviderEncoding(r.Header.Values("Accept-Encoding")); encoding != "" {
			if s.serveCompressedDownloadJSON(w, r, item, filename, encoding) {
				return nil
			}
		}
	}
	serveDownloadJSON(w, r, file, filename, item.SHA256)
	return nil
}

func (s *Server) deleteTranslation(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	if err := s.Library.DeleteTranslation(
		r.Context(), p, r.PathValue("gameId"), r.PathValue("translationId"),
	); err != nil {
		return wrap(err)
	}
	s.notifyBackup()
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func (s *Server) serveCompressedDownloadJSON(
	w http.ResponseWriter, r *http.Request, item model.GameTranslation, filename, encoding string,
) bool {
	cacheKey, ok, err := s.Storage.EnsureTranslationCompressed(
		context.WithoutCancel(r.Context()),
		item.StorageKey, "json", encoding, item.SHA256, item.SizeBytes,
	)
	if err != nil {
		slog.Warn("compress translation download", "id", item.ID, "encoding", encoding, "error", err)
		return false
	}
	if !ok {
		return false
	}
	compressedFile, err := s.Storage.Read(cacheKey)
	if err != nil {
		slog.Warn("open compressed translation download", "key", cacheKey, "encoding", encoding, "error", err)
		return false
	}
	defer closeFile(compressedFile)
	info, err := compressedFile.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	setDownloadJSONHeaders(w, filename, fmt.Sprintf(`"sha256-%s-%s"`, item.SHA256, encoding))
	w.Header().Set("Content-Encoding", encoding)
	writer := &compressedLengthWriter{ResponseWriter: w, size: info.Size()}
	http.ServeContent(writer, r, filename, time.Time{}, compressedFile)
	return true
}

func serveDownloadJSON(w http.ResponseWriter, r *http.Request, file *os.File, filename, digest string) {
	setDownloadJSONHeaders(w, filename, fmt.Sprintf(`"sha256-%s"`, digest))
	http.ServeContent(w, r, filename, time.Time{}, file)
}

func setDownloadJSONHeaders(w http.ResponseWriter, filename, etag string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "private, no-store, no-transform")
	w.Header().Set("ETag", etag)
	encoded := url.PathEscape(filename)
	w.Header().Set("Content-Disposition",
		fmt.Sprintf(`attachment; filename="translation.json"; filename*=UTF-8''%s`, encoded))
}

func safeDownloadStem(value, fallback string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(value) {
		switch {
		case r < 0x20 || r == 0x7f || strings.ContainsRune(`\/:*?"<>|`, r):
			b.WriteByte('_')
		default:
			b.WriteRune(r)
		}
		if b.Len() >= 64 {
			break
		}
	}
	stem := strings.Trim(b.String(), "._ ")
	if stem == "" {
		return fallback
	}
	return stem
}
