package httpapi

import (
	"log/slog"
	"net/http"

	"retrom/internal/model"
)

func (s *Server) bios(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	items, err := s.Bios.List(r.Context())
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, model.List[model.BiosRequirement]{Items: items})
}

func (s *Server) uploadBios(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	r.Body = http.MaxBytesReader(w, r.Body, 513*1024*1024)
	if err := r.ParseMultipartForm(1024 * 1024); err != nil {
		return model.ErrInvalid
	}
	defer removeMultipart(r.MultipartForm)
	file, header, err := r.FormFile("file")
	if err != nil {
		return model.ErrInvalid
	}
	defer closeFile(file)
	value, err := s.Bios.Upload(r.Context(), p, r.PathValue("requirementKey"), header.Filename, file)
	if err != nil {
		return wrap(err)
	}
	s.notifyBackup()
	return respond(w, r, value)
}

func (s *Server) deleteBios(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	if err := s.Bios.Delete(r.Context(), p, r.PathValue("requirementKey")); err != nil {
		return wrap(err)
	}
	s.notifyBackup()
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func (s *Server) sourceDirectories(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	items, err := s.Sources.Directories(r.URL.Query().Get("path"))
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, model.List[model.SourceDirectory]{Items: items})
}
func logMultipart(err error) { slog.Error("remove multipart temporary files", "error", err) }
