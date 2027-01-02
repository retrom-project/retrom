package httpapi

import (
	"net/http"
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
	isAdminPath := strings.Contains(r.URL.Path, "/admin/")
	q.IncludeNSFW = isAdminPath || p.User.AllowNSFW
	status := gameStatus(r)
	if status == "published" && strings.TrimSpace(q.Search) != "" && s.Search != nil {
		if isAdminPath {
			q.SearchMode = model.SearchModeLexical
		}
		items, searchErr := s.Search.SearchGames(r.Context(), p, q)
		if searchErr != nil {
			return wrap(searchErr)
		}
		return respond(w, r, items)
	}
	items, err := s.Library.List(r.Context(), p, status, q)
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
	status := gameStatus(r)
	if status == "published" && strings.TrimSpace(q.Search) != "" && s.Search != nil {
		items, searchErr := s.Search.SearchLetters(r.Context(), p, q)
		if searchErr != nil {
			return wrap(searchErr)
		}
		return respond(w, r, model.TitleLetters{Items: items})
	}
	items, err := s.Library.Letters(r.Context(), p, status, q)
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
		r.URL.Query().Get("variant"))
	if err != nil {
		return wrap(err)
	}
	if resolved.Immutable {
		return s.serveManagedImmutable(w, r, resolved.StorageKey, resolved.MediaType, resolved.ETag)
	}
	return s.serveManaged(w, r, resolved.StorageKey)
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
