package httpapi

import (
	"fmt"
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
	return respond(w, state)
}

func (s *Server) extractTranslationSource(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input struct {
		CoreID string `json:"coreId"`
		Force  bool   `json:"force"`
	}
	if err := decode(r, &input); err != nil {
		return err
	}
	source, err := s.Library.ExtractTranslationSource(r.Context(), p, r.PathValue("gameId"), input.CoreID, input.Force)
	if err != nil {
		return wrap(err)
	}
	return respond(w, source)
}

func parseExportTokenizedMode(raw string) (bool, error) {
	switch strings.TrimSpace(raw) {
	case "", "raw":
		return false, nil
	case "tokenized":
		return true, nil
	default:
		return false, model.ErrInvalid
	}
}

func (s *Server) downloadTranslationSource(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	tokenized, err := parseExportTokenizedMode(r.URL.Query().Get("mode"))
	if err != nil {
		return err
	}
	source, title, file, err := s.Library.OpenTranslationSource(
		r.Context(), p, r.PathValue("gameId"), r.URL.Query().Get("coreId"), tokenized,
	)
	if err != nil {
		return wrap(err)
	}
	defer closeFile(file)
	suffix := "-source.json"
	if tokenized {
		suffix = "-source-protected.json"
	}
	filename := safeDownloadStem(title, source.Engine) + suffix
	serveDownloadJSON(w, r, file, filename, source.SizeBytes, source.SHA256)
	return nil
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
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	return respond(w, result)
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
	return respond(w, state)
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
	serveDownloadJSON(w, r, file, filename, item.SizeBytes, item.SHA256)
	return nil
}

func (s *Server) downloadTranslationDelta(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	scope := strings.TrimSpace(r.URL.Query().Get("scope"))
	if scope == "" {
		scope = "pending"
	}
	tokenized, err := parseExportTokenizedMode(r.URL.Query().Get("mode"))
	if err != nil {
		return err
	}
	item, file, size, digest, err := s.Library.OpenTranslationDelta(
		r.Context(), p, r.PathValue("gameId"), r.PathValue("translationId"), scope, tokenized,
	)
	if err != nil {
		return wrap(err)
	}
	defer closeFile(file)
	suffix := "-delta-" + scope + ".json"
	if tokenized {
		suffix = "-delta-" + scope + "-protected.json"
	}
	filename := safeDownloadStem(item.Name, item.Engine) + suffix
	serveDownloadJSON(w, r, file, filename, size, digest)
	return nil
}

func (s *Server) patchTranslation(w http.ResponseWriter, r *http.Request, p model.Principal) error {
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
	result, err := s.Library.PatchTranslation(
		r.Context(), p, r.PathValue("gameId"), r.PathValue("translationId"), file,
	)
	if err != nil {
		return wrap(err)
	}
	return respond(w, result)
}

func (s *Server) translationIssues(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var page, pageSize int64 = 1, 20
	if raw := strings.TrimSpace(r.URL.Query().Get("page")); raw != "" {
		parsed, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || parsed < 1 {
			return model.ErrInvalid
		}
		page = parsed
	}
	if raw := strings.TrimSpace(r.URL.Query().Get("pageSize")); raw != "" {
		parsed, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || parsed < 1 || parsed > 100 {
			return model.ErrInvalid
		}
		pageSize = parsed
	}
	result, err := s.Library.TranslationIssues(
		r.Context(), p, r.PathValue("gameId"), r.PathValue("translationId"), page, pageSize,
	)
	if err != nil {
		return wrap(err)
	}
	return respond(w, result)
}

func (s *Server) applyTranslationIssues(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input struct {
		Edits []model.TranslationInlineEdit `json:"edits"`
	}
	if err := decode(r, &input); err != nil {
		return err
	}
	result, err := s.Library.ApplyTranslationIssues(
		r.Context(), p, r.PathValue("gameId"), r.PathValue("translationId"), input.Edits,
	)
	if err != nil {
		return wrap(err)
	}
	return respond(w, result)
}

func (s *Server) deleteTranslation(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	return noContent(w, s.Library.DeleteTranslation(
		r.Context(), p, r.PathValue("gameId"), r.PathValue("translationId"),
	))
}

func serveDownloadJSON(w http.ResponseWriter, r *http.Request, file *os.File, filename string,
	size int64, digest string,
) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "private, no-store, no-transform")
	w.Header().Set("ETag", fmt.Sprintf(`"sha256-%s"`, digest))
	w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
	encoded := url.PathEscape(filename)
	w.Header().Set("Content-Disposition",
		fmt.Sprintf(`attachment; filename="translation.json"; filename*=UTF-8''%s`, encoded))
	http.ServeContent(w, r, filename, time.Time{}, file)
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
