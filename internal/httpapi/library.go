package httpapi

import (
	"net/http"
	"strconv"
	"strings"

	"retrom/internal/model"
)

func gameStatus(r *http.Request) string {
	if strings.Contains(r.URL.Path, "/reviews") {
		return "pending_review"
	}
	return "published"
}

func (s *Server) games(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	q, err := query(r)
	if err != nil {
		return err
	}
	q.IncludeNSFW = strings.Contains(r.URL.Path, "/admin/") || p.User.AllowNSFW
	items, err := s.Library.List(r.Context(), p, gameStatus(r), q)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, items)
}

func (s *Server) gameLetters(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	q, err := query(r)
	if err != nil {
		return err
	}
	q.IncludeNSFW = strings.Contains(r.URL.Path, "/admin/") || p.User.AllowNSFW
	items, err := s.Library.Letters(r.Context(), p, gameStatus(r), q)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, model.TitleLetters{Items: items})
}

func (s *Server) game(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	result, err := s.Library.Detail(r.Context(), p, r.PathValue("gameId"), gameStatus(r))
	if err != nil {
		return wrap(err)
	}
	saves, err := s.Saves.List(r.Context(), p, result.Game.ID, model.Query{Limit: 100, IncludeNSFW: true})
	if err != nil {
		return wrap(err)
	}
	result.Saves = saves.Items
	folders, err := s.Favorites.Membership(r.Context(), p, result.Game.ID)
	if err != nil {
		return wrap(err)
	}
	result.FavoriteFolderIDs = folders
	return respond(w, r, result)
}

func (s *Server) writeGame(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input model.GameInput
	if err := decode(r, &input); err != nil {
		return err
	}
	item, err := s.Library.Update(r.Context(), p, r.PathValue("gameId"), gameStatus(r), input)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, item)
}

func (s *Server) deleteGame(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	version, err := versionBody(r)
	if err != nil {
		return err
	}
	if err = s.Library.Delete(r.Context(), p, r.PathValue("gameId"), gameStatus(r), version); err != nil {
		return wrap(err)
	}
	s.notifyBackup()
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func (s *Server) approve(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input model.ApproveReviewRequest
	if err := decode(r, &input); err != nil {
		return err
	}
	item, err := s.Library.Approve(r.Context(), p, r.PathValue("gameId"), input.Version, input.CoreID)
	if err != nil {
		return wrap(err)
	}
	s.notifyBackup()
	return respond(w, r, item)
}

func (s *Server) withdraw(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	version, err := versionBody(r)
	if err != nil {
		return err
	}
	item, err := s.Library.Withdraw(r.Context(), p, r.PathValue("gameId"), version)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, item)
}

func (s *Server) reviewReadiness(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input model.ReviewReadinessRequest
	if err := decode(r, &input); err != nil {
		return err
	}
	items, err := s.Library.Readiness(r.Context(), p, input.GameIDs, input.CoreID)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, items)
}

func (s *Server) media(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	resolved, err := s.Library.Media(r.Context(), p, r.PathValue("gameId"), r.PathValue("mediaId"),
		r.URL.Query().Get("variant"), acceptsWebP(r))
	if err != nil {
		return wrap(err)
	}
	if resolved.VaryAccept {
		w.Header().Add("Vary", "Accept")
	}
	if resolved.Immutable {
		return s.serveManagedImmutable(w, r, resolved.StorageKey, resolved.MediaType, resolved.ETag)
	}
	return s.serveManaged(w, r, resolved.StorageKey)
}

func acceptsWebP(r *http.Request) bool {
	for _, header := range r.Header.Values("Accept") {
		for token := range strings.SplitSeq(header, ",") {
			if acceptTokenMatchesWebP(token) {
				return true
			}
		}
	}
	return false
}

func acceptTokenMatchesWebP(token string) bool {
	mediaRange, params, _ := strings.Cut(token, ";")
	if !strings.EqualFold(strings.TrimSpace(mediaRange), "image/webp") {
		return false
	}
	for param := range strings.SplitSeq(params, ";") {
		key, val, ok := strings.Cut(param, "=")
		if !ok || !strings.EqualFold(strings.TrimSpace(key), "q") {
			continue
		}
		q, err := strconv.ParseFloat(strings.TrimSpace(val), 64)
		return err == nil && q > 0
	}
	return true
}

func (s *Server) home(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	result, err := s.Home.Get(r.Context(), p)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, result)
}

func (s *Server) recent(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	q, err := query(r)
	if err != nil {
		return err
	}
	items, err := s.Recent.List(r.Context(), p, q)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, items)
}

func (s *Server) scummvmCandidates(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	result, err := s.Library.ScummvmCandidates(r.Context(), p, r.PathValue("gameId"))
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, result)
}

func (s *Server) dosEntryCandidates(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	result, err := s.Library.DOSEntryCandidates(r.Context(), p, r.PathValue("gameId"), r.URL.Query().Get("entryFile"))
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, result)
}

func (s *Server) rpgEntryCandidates(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	result, err := s.Library.RPGEntryCandidates(r.Context(), p, r.PathValue("gameId"), r.URL.Query().Get("engine"))
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, result)
}
