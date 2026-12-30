package httpapi

import (
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"retrom/internal/model"
)

func (s *Server) notifyBackup() {
	if s.Backup != nil {
		s.Backup.Notify()
	}
}

func (s *Server) backupStatus(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	status, err := s.Backup.Status(r.Context())
	if err != nil {
		return wrap(err)
	}
	return respond(w, status)
}

func (s *Server) testBackupS3Config(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	var input model.S3StorageConfigInput
	if err := decode(r, &input); err != nil {
		return err
	}
	res, err := s.Backup.TestS3Config(r.Context(), input)
	if err != nil {
		return wrap(err)
	}
	return respond(w, res)
}

func (s *Server) saveBackupS3Config(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input model.S3StorageConfigInput
	if err := decode(r, &input); err != nil {
		return err
	}
	status, err := s.Backup.SaveS3Config(r.Context(), p.User.ID, input)
	if err != nil {
		return wrap(err)
	}
	return respond(w, status)
}

func (s *Server) deleteBackupS3Config(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	status, err := s.Backup.DeleteS3Config(r.Context())
	if err != nil {
		return wrap(err)
	}
	return respond(w, status)
}

func (s *Server) saveBackupConfig(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input model.BackupSettingsInput
	if err := decode(r, &input); err != nil {
		return err
	}
	status, err := s.Backup.SaveBackupSettings(r.Context(), p.User.ID, input)
	if err != nil {
		return wrap(err)
	}
	return respond(w, status)
}

func (s *Server) updateBackupControl(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input model.BackupControlInput
	if err := decode(r, &input); err != nil {
		return err
	}
	status, err := s.Backup.UpdateControl(r.Context(), p.User.ID, input)
	if err != nil {
		return wrap(err)
	}
	return respond(w, status)
}

func (s *Server) backupObjects(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	q, err := parseBackupObjectQuery(r)
	if err != nil {
		return err
	}
	page, err := s.Backup.ListObjects(r.Context(), q)
	if err != nil {
		return wrap(err)
	}
	return respond(w, page)
}

func parseBackupObjectQuery(r *http.Request) (model.BackupObjectQuery, error) {
	q := model.BackupObjectQuery{
		Status:      strings.TrimSpace(r.URL.Query().Get("status")),
		SourceTable: strings.TrimSpace(r.URL.Query().Get("sourceTable")),
		Search:      strings.TrimSpace(r.URL.Query().Get("q")),
		Limit:       30,
		Offset:      0,
	}
	if raw := r.URL.Query().Get("limit"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil {
			return q, model.ErrInvalid
		}
		q.Limit = parsed
	}
	if raw := r.URL.Query().Get("offset"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil {
			return q, model.ErrInvalid
		}
		q.Offset = parsed
	}
	if q.Limit < 1 || q.Limit > 100 || q.Offset < 0 || q.Offset >= model.MaxBackupObjectsWindow ||
		!model.BoundedText(q.Search, 240) {
		return q, model.ErrInvalid
	}
	return q, nil
}

func (s *Server) triggerBackupSync(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	var input struct {
		RetryFailed bool `json:"retryFailed"`
	}
	if r.Body != nil && r.ContentLength != 0 {
		if err := decode(r, &input); err != nil {
			return err
		}
	}
	reset, err := s.Backup.TriggerSync(r.Context(), input.RetryFailed)
	if err != nil {
		return wrap(err)
	}
	return respond(w, struct {
		Queued      bool  `json:"queued"`
		ResetFailed int64 `json:"resetFailed"`
	}{
		Queued:      true,
		ResetFailed: reset,
	})
}

func (s *Server) backupSnapshots(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	items, err := s.Backup.ListSnapshots(r.Context(), true)
	if err != nil {
		return wrap(err)
	}
	return respond(w, model.List[model.BackupSnapshotMeta]{Items: items})
}

func (s *Server) createBackupSnapshot(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	meta, err := s.Backup.CreateSnapshot(r.Context())
	if err != nil {
		return wrap(err)
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	return respond(w, meta)
}

func (s *Server) downloadBackupSnapshot(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	snapshotID := strings.TrimSpace(r.PathValue("snapshotId"))
	if snapshotID == "" || (snapshotID != "latest" && !model.UUID(snapshotID)) {
		return model.ErrInvalid
	}
	rc, meta, err := s.Backup.OpenSnapshotDownload(r.Context(), snapshotID)
	if err != nil {
		return wrap(err)
	}
	defer closeFile(rc)
	filename := fmt.Sprintf("retrom-backup-%d-%s.retrom-snap", meta.CreatedAtMs, meta.SnapshotID)
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Cache-Control", "private, no-store, no-transform")
	w.Header().Set("Content-Disposition",
		fmt.Sprintf(`attachment; filename="%s"; filename*=UTF-8''%s`, filename, url.PathEscape(filename)))
	if meta.SizeBytes >= 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(meta.SizeBytes, 10))
	}
	w.WriteHeader(http.StatusOK)
	if _, err = io.Copy(w, rc); err != nil {
		return fmt.Errorf("stream backup snapshot: %w", err)
	}
	return nil
}

func (s *Server) runBackupGC(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	var input struct {
		DryRun bool `json:"dryRun"`
	}
	if err := decode(r, &input); err != nil {
		return err
	}
	result, err := s.Backup.RunGC(r.Context(), input.DryRun)
	if err != nil {
		return wrap(err)
	}
	return respond(w, result)
}

func (s *Server) previewBackupRestore(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	var input struct {
		SnapshotID string `json:"snapshotId"`
	}
	if err := decode(r, &input); err != nil {
		return err
	}
	id := strings.TrimSpace(input.SnapshotID)
	if id == "" || (id != "latest" && !model.UUID(id)) {
		return model.ErrInvalid
	}
	preview, err := s.Backup.PreviewRestoreFromS3(r.Context(), id)
	if err != nil {
		return wrap(err)
	}
	return respond(w, preview)
}

func (s *Server) previewBackupRestoreUpload(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	r.Body = http.MaxBytesReader(w, r.Body, model.MaxBackupSnapshotUploadBytes+2*1024*1024)
	if err := r.ParseMultipartForm(4 * 1024 * 1024); err != nil {
		return model.ErrInvalid
	}
	defer removeMultipart(r.MultipartForm)
	file, _, err := r.FormFile("file")
	if err != nil {
		return model.ErrInvalid
	}
	defer closeFile(file)
	preview, err := s.Backup.PreviewRestoreFromUpload(r.Context(), file)
	if err != nil {
		return wrap(err)
	}
	return respond(w, preview)
}

func (s *Server) startBackupRestore(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input struct {
		SnapshotID             string `json:"snapshotId"`
		UploadToken            string `json:"uploadToken"`
		SkipMissingAttachments *bool  `json:"skipMissingAttachments"`
	}
	if err := decode(r, &input); err != nil {
		return err
	}
	skipMissing := true
	if input.SkipMissingAttachments != nil {
		skipMissing = *input.SkipMissingAttachments
	}
	snapID := strings.TrimSpace(input.SnapshotID)
	token := strings.TrimSpace(input.UploadToken)
	if (snapID == "" && token == "") || (snapID != "" && token != "") {
		return model.ErrInvalid
	}
	if snapID != "" && snapID != "latest" && !model.UUID(snapID) {
		return model.ErrInvalid
	}
	if token != "" && !model.UUID(token) {
		return model.ErrInvalid
	}
	if err := s.Backup.StartRestore(r.Context(), p.User.ID, snapID, token, skipMissing); err != nil {
		return wrap(err)
	}
	status, err := s.Backup.Status(r.Context())
	if err != nil {
		return wrap(err)
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusAccepted)
	return respond(w, status.Task)
}

func (s *Server) cancelBackupTask(w http.ResponseWriter, _ *http.Request, _ model.Principal) error {
	cancelled := s.Backup.CancelTask()
	return respond(w, struct {
		Cancelled bool `json:"cancelled"`
	}{Cancelled: cancelled})
}

func (s *Server) dismissBackupTask(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	if s.Backup == nil {
		w.WriteHeader(http.StatusNoContent)
		return nil
	}
	if err := s.Backup.DismissTask(r.Context()); err != nil {
		return wrap(err)
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}
