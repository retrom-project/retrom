package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"strconv"
	"strings"

	"retrom/internal/model"
	"retrom/internal/storage"
)

func (s *Server) saves(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	q, err := query(r)
	if err != nil {
		return err
	}
	q.GroupByGame = r.URL.Query().Get("groupByGame") == "true"
	page, err := s.Saves.List(r.Context(), p, r.URL.Query().Get("gameId"), q)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, page)
}

func (s *Server) writeSave(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	r.Body = http.MaxBytesReader(w, r.Body, 280*1024*1024)
	if err := r.ParseMultipartForm(1024 * 1024); err != nil {
		return fmt.Errorf("multipart save: %w", model.ErrInvalid)
	}
	defer removeMultipart(r.MultipartForm)
	var input model.SaveInput
	if len(r.MultipartForm.Value) != 1 || len(r.MultipartForm.Value["metadata"]) != 1 {
		return model.ErrInvalid
	}
	for name, parts := range r.MultipartForm.File {
		if !model.OneOf(name, "payload", "screenshot") || len(parts) != 1 {
			return model.ErrInvalid
		}
	}
	if err := s.decodeSaveMetadata(r.FormValue("metadata"), &input); err != nil {
		return err
	}
	payload, _, err := r.FormFile("payload")
	if err != nil {
		return model.ErrInvalid
	}
	defer closeFile(payload)
	var screenshot io.Reader
	image, _, imageErr := r.FormFile("screenshot")
	if imageErr == nil {
		defer closeFile(image)
		screenshot = image
	} else if !errors.Is(imageErr, http.ErrMissingFile) {
		return fmt.Errorf("save screenshot: %w", imageErr)
	}
	save, err := s.Saves.Write(r.Context(), p, r.PathValue("saveId"), input, payload, screenshot)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, save)
}

func (s *Server) renameSave(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input struct {
		Name    string `json:"name"`
		Version int64  `json:"version"`
	}
	if err := decode(r, &input); err != nil {
		return err
	}
	value, err := s.Saves.Rename(r.Context(), p, r.PathValue("saveId"), input.Name, input.Version)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, value)
}

func (s *Server) deleteSave(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	version, err := versionBody(r)
	if err != nil {
		return err
	}
	return noContent(w, s.Saves.Delete(r.Context(), p, r.PathValue("saveId"), version))
}

func (s *Server) saveFile(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	image := strings.HasSuffix(r.URL.Path, "/screenshot")
	file, err := s.Saves.File(r.Context(), p, r.PathValue("saveId"), image)
	if err != nil {
		return wrap(err)
	}
	etag := saveFileETag(file, image)
	if image {
		return s.serveManagedFile(w, r, file.Key, "private, max-age=300, must-revalidate, no-transform", "", etag)
	}
	return s.serveManagedFile(w, r, file.Key, "private, no-store, no-transform", "", etag)
}

func saveFileETag(file storage.File, image bool) string {
	if file.SHA256 != "" {
		return "\"sha256-" + file.SHA256 + "\""
	}
	if image && file.Key != "" {
		sum := sha256.Sum256([]byte(file.Key))
		return "\"key-" + hex.EncodeToString(sum[:16]) + "\""
	}
	return ""
}

func removeMultipart(form *multipart.Form) {
	if form != nil {
		if err := form.RemoveAll(); err != nil {
			logMultipart(err)
		}
	}
}

func (s *Server) createSaveUpload(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input model.SaveUploadInput
	if err := decode(r, &input); err != nil {
		return err
	}
	upload, err := s.Saves.CreateUpload(r.Context(), p, input)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, upload)
}

func (s *Server) getSaveUpload(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	upload, err := s.Saves.GetUpload(r.Context(), p, r.PathValue("uploadId"))
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, upload)
}

func (s *Server) writeSaveUploadChunk(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	offset, err := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
	if err != nil || offset < 0 {
		return model.ErrInvalid
	}
	r.Body = http.MaxBytesReader(w, r.Body, model.SaveUploadChunkBytes)
	progress, err := s.Saves.WriteUploadChunk(r.Context(), p, r.PathValue("uploadId"), offset, r.Body)
	if tooLarge := new(http.MaxBytesError); errors.As(err, &tooLarge) {
		return model.ErrInvalid
	}
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, progress)
}

func (s *Server) commitSaveUpload(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	r.Body = http.MaxBytesReader(w, r.Body, 11*1024*1024)
	if err := r.ParseMultipartForm(1024 * 1024); err != nil {
		return fmt.Errorf("multipart save upload commit: %w", model.ErrInvalid)
	}
	defer removeMultipart(r.MultipartForm)
	if len(r.MultipartForm.Value) != 0 {
		return model.ErrInvalid
	}
	for name, parts := range r.MultipartForm.File {
		if name != "screenshot" || len(parts) != 1 {
			return model.ErrInvalid
		}
	}
	var screenshot io.Reader
	image, _, imageErr := r.FormFile("screenshot")
	if imageErr == nil {
		defer closeFile(image)
		screenshot = image
	} else if !errors.Is(imageErr, http.ErrMissingFile) {
		return fmt.Errorf("save upload screenshot: %w", imageErr)
	}
	save, err := s.Saves.CommitUpload(r.Context(), p, r.PathValue("uploadId"), screenshot)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, save)
}

func (s *Server) deleteSaveUpload(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	return noContent(w, s.Saves.DeleteUpload(r.Context(), p, r.PathValue("uploadId")))
}
