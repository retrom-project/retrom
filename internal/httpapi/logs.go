package httpapi

import (
	"net/http"
	"strconv"
	"strings"

	"retrom/internal/model"
)

func (s *Server) listAppLogs(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	q, err := parseAppLogQuery(r)
	if err != nil {
		return err
	}
	page, err := s.AppLogs.List(r.Context(), q)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, page)
}

func (s *Server) appLogSummary(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	windowMinutes := model.DefaultAppLogSummaryMinutes
	if raw := strings.TrimSpace(r.URL.Query().Get("windowMinutes")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > model.MaxAppLogSummaryMinutes {
			return model.ErrInvalid
		}
		windowMinutes = parsed
	}
	summary, err := s.AppLogs.RecentSummary(r.Context(), windowMinutes)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, summary)
}

func parseAppLogQuery(r *http.Request) (model.AppLogQuery, error) {
	q := model.AppLogQuery{
		Catalog: strings.TrimSpace(r.URL.Query().Get("catalog")),
		Level:   strings.TrimSpace(r.URL.Query().Get("level")),
		Search:  strings.TrimSpace(r.URL.Query().Get("q")),
		Limit:   30,
		Offset:  0,
	}
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil {
			return q, model.ErrInvalid
		}
		q.Limit = parsed
	}
	if raw := strings.TrimSpace(r.URL.Query().Get("offset")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil {
			return q, model.ErrInvalid
		}
		q.Offset = parsed
	}
	if q.Limit < 1 || q.Limit > 100 || q.Offset < 0 || q.Offset >= model.MaxAppLogsWindow ||
		!model.BoundedText(q.Search, 240) {
		return q, model.ErrInvalid
	}
	if q.Catalog != "" && !model.ValidAppLogCatalog(q.Catalog) {
		return q, model.ErrInvalid
	}
	if q.Level != "" && !model.ValidAppLogLevel(q.Level) {
		return q, model.ErrInvalid
	}
	return q, nil
}
