package httpapi

import (
	"net/http"
	"strconv"
	"strings"

	"retrom/internal/model"
)

func (s *Server) registerSearchRoutes(mux *http.ServeMux) {
	routes := []struct {
		pattern string
		handle  handler
		admin   bool
	}{
		{"GET /api/v1/search/capabilities", s.searchCapabilities, false},
		{"GET /api/v1/games/{gameId}/similar", s.similarGames, false},
		{"GET /api/v1/admin/search/status", s.adminSearchStatus, true},
		{"POST /api/v1/admin/search/embedding/test", s.testSearchEmbedding, true},
		{"PUT /api/v1/admin/search/embedding/config", s.saveSearchEmbeddingConfig, true},
		{"DELETE /api/v1/admin/search/embedding/config", s.deleteSearchEmbeddingConfig, true},
		{"PATCH /api/v1/admin/search/embedding/control", s.updateSearchEmbeddingControl, true},
		{"POST /api/v1/admin/search/embedding/reindex", s.reindexSearchEmbeddings, true},
		{"POST /api/v1/admin/search/embedding/purge", s.purgeSearchEmbeddings, true},
		{"POST /api/v1/admin/search/debug", s.debugSearch, true},
	}
	for _, route := range routes {
		mux.HandleFunc(route.pattern, s.authorized(route.handle, route.admin))
	}
}

func (s *Server) searchCapabilities(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	if s.Search == nil {
		return respond(w, r, model.SearchCapabilities{})
	}
	return respond(w, r, s.Search.Capabilities(r.Context()))
}

func (s *Server) similarGames(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	if s.Search == nil {
		return model.ErrUnavailable
	}
	limit := model.DefaultSimilarLimit
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > model.MaxSimilarLimit {
			return model.ErrInvalid
		}
		limit = parsed
	}
	excludeHack := true
	if raw := strings.TrimSpace(r.URL.Query().Get("excludeHack")); raw != "" {
		parsed, err := strconv.ParseBool(raw)
		if err != nil {
			return model.ErrInvalid
		}
		excludeHack = parsed
	}
	result, err := s.Search.Similar(r.Context(), p, r.PathValue("gameId"), limit, excludeHack)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, result)
}

func (s *Server) adminSearchStatus(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	if s.Search == nil {
		return model.ErrUnavailable
	}
	status, err := s.Search.Status(r.Context())
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, status)
}

func (s *Server) testSearchEmbedding(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	if s.Search == nil {
		return model.ErrUnavailable
	}
	var input model.EmbeddingTestRequest
	if err := decode(r, &input); err != nil {
		return err
	}
	result, err := s.Search.TestEmbedding(r.Context(), input)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, result)
}

func (s *Server) saveSearchEmbeddingConfig(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	if s.Search == nil {
		return model.ErrUnavailable
	}
	var input model.EmbeddingProviderConfig
	if err := decode(r, &input); err != nil {
		return err
	}
	status, err := s.Search.SaveConfig(r.Context(), p.User.ID, input)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, status)
}

func (s *Server) deleteSearchEmbeddingConfig(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	if s.Search == nil {
		return model.ErrUnavailable
	}
	status, err := s.Search.DeleteConfig(r.Context())
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, status)
}

func (s *Server) updateSearchEmbeddingControl(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	if s.Search == nil {
		return model.ErrUnavailable
	}
	var input model.EmbeddingControlInput
	if err := decode(r, &input); err != nil {
		return err
	}
	status, err := s.Search.UpdateControl(r.Context(), p.User.ID, input)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, status)
}

func (s *Server) reindexSearchEmbeddings(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	if s.Search == nil {
		return model.ErrUnavailable
	}
	var input model.EmbeddingReindexRequest
	if r.Body != nil && r.ContentLength != 0 {
		if err := decode(r, &input); err != nil {
			return err
		}
	}
	status, err := s.Search.Reindex(r.Context(), p.User.ID, input.Force)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, status)
}

func (s *Server) purgeSearchEmbeddings(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	if s.Search == nil {
		return model.ErrUnavailable
	}
	status, err := s.Search.Purge(r.Context())
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, status)
}

func (s *Server) debugSearch(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	if s.Search == nil {
		return model.ErrUnavailable
	}
	var input model.SearchDebugRequest
	if err := decode(r, &input); err != nil {
		return err
	}
	result, err := s.Search.Debug(r.Context(), input)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, result)
}
