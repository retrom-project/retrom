package httpapi

import (
	"net/http"
	"strings"

	"retrom/internal/model"
)

func (s *Server) favorites(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	q, err := query(r)
	if err != nil {
		return err
	}
	if strings.TrimSpace(q.Search) != "" && s.Search != nil {
		q.Favorite = true
		q.IncludeNSFW = p.User.AllowNSFW
		items, searchErr := s.Search.SearchGames(r.Context(), p, q)
		if searchErr != nil {
			return wrap(searchErr)
		}
		return respond(w, r, items)
	}
	items, err := s.Favorites.List(r.Context(), p, q)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, items)
}

func (s *Server) favoriteLetters(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	q, err := query(r)
	if err != nil {
		return err
	}
	if strings.TrimSpace(q.Search) != "" && s.Search != nil {
		q.Favorite = true
		q.IncludeNSFW = p.User.AllowNSFW
		items, searchErr := s.Search.SearchLetters(r.Context(), p, q)
		if searchErr != nil {
			return wrap(searchErr)
		}
		return respond(w, r, model.TitleLetters{Items: items})
	}
	items, err := s.Favorites.Letters(r.Context(), p, q)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, model.TitleLetters{Items: items})
}

func (s *Server) setFavorite(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input struct {
		FolderIDs []string `json:"folderIds"`
	}
	if err := decode(r, &input); err != nil {
		return err
	}
	return noContent(w, s.Favorites.Set(r.Context(), p, r.PathValue("gameId"), input.FolderIDs))
}

func (s *Server) removeFavorite(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	return noContent(w, s.Favorites.Remove(r.Context(), p, r.PathValue("gameId")))
}

func (s *Server) folders(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	items, err := s.Favorites.Folders(r.Context(), p)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, model.List[model.Folder]{Items: items})
}

func (s *Server) writeFolder(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input struct {
		Name    string `json:"name"`
		Version int64  `json:"version"`
	}
	if err := decode(r, &input); err != nil {
		return err
	}
	item, err := s.Favorites.WriteFolder(r.Context(), p, r.PathValue("folderId"), input.Name, input.Version)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, item)
}

func (s *Server) deleteFolder(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	return noContent(w, s.Favorites.DeleteFolder(r.Context(), p, r.PathValue("folderId")))
}
