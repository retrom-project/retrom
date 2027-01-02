package httpapi

import (
	"net/http"

	"retrom/internal/model"
)

func (s *Server) listInputProfiles(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	items, err := s.InputProfiles.List(r.Context(), p, r.URL.Query().Get("scope"))
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, model.List[model.UserInputProfile]{Items: items})
}

func (s *Server) effectiveInputProfiles(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	q := r.URL.Query()
	effective, err := s.InputProfiles.Effective(r.Context(), p, q.Get("coreId"), q.Get("gameId"))
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, effective)
}

func (s *Server) upsertInputProfile(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input model.UpsertInputProfileInput
	if err := decode(r, &input); err != nil {
		return err
	}
	item, err := s.InputProfiles.Upsert(r.Context(), p, r.PathValue("scope"), r.PathValue("scopeKey"), input)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, item)
}

func (s *Server) patchInputProfileExtInfo(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input model.PatchInputProfileExtInfoInput
	if err := decode(r, &input); err != nil {
		return err
	}
	item, err := s.InputProfiles.PatchExtInfo(r.Context(), p, r.PathValue("scope"), r.PathValue("scopeKey"), input)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, item)
}

func (s *Server) deleteInputProfile(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	return noContent(w, s.InputProfiles.Delete(
		r.Context(), p, r.PathValue("scope"), r.PathValue("scopeKey"), r.URL.Query().Get("part"),
	))
}
