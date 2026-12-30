package saves

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"sync"
	"time"

	"github.com/google/uuid"

	"retrom/internal/model"
)

const (
	saveUploadWindow              = 6 * time.Hour
	saveUploadCleanupPeriod       = 30 * time.Minute
	saveUploadReserve       int64 = 256 * 1024 * 1024
)

// Temporary is the narrow Redis capability chunked save upload sessions use.
type Temporary interface {
	Get(ctx context.Context, key string) (string, error)
	Set(ctx context.Context, key, value string, ttl time.Duration) error
	Delete(ctx context.Context, key string) error
}

type saveUploadState struct {
	mutex   sync.Mutex
	writing sync.Map // uploadID -> struct{} while appending or committing
}

type saveUploadSession struct {
	UserID      string          `json:"userId"`
	SaveID      string          `json:"saveId,omitempty"`
	SizeBytes   int64           `json:"sizeBytes"`
	Input       model.SaveInput `json:"input"`
	TouchedAtMs int64           `json:"touchedAtMs"`
}

func saveUploadKey(id string) string { return "saveupload:" + id }

func saveUploadCommitKey(userID, commitID string) string {
	return "saveupload:commit:" + userID + ":" + commitID
}

// CreateUpload declares a new chunked save upload or resumes an existing staged session for
// the same (userId, commitId) so offline disconnects and Run renewals preserve uploaded chunks.
func (s *Service) CreateUpload(
	ctx context.Context, p model.Principal, req model.SaveUploadInput,
) (model.SaveUpload, error) {
	if s.Redis == nil {
		return model.SaveUpload{}, model.ErrUnavailable
	}
	saveID, err := validateSaveUploadRequest(req)
	if err != nil {
		return model.SaveUpload{}, err
	}
	if err = s.validateSaveUploadTarget(ctx, p, saveID, req); err != nil {
		return model.SaveUpload{}, err
	}
	s.uploadState.mutex.Lock()
	defer s.uploadState.mutex.Unlock()
	if resumed, ok, resumeErr := s.tryResumeSaveUpload(ctx, p.User.ID, saveID, req); resumeErr != nil {
		return model.SaveUpload{}, resumeErr
	} else if ok {
		return resumed, nil
	}
	return s.allocateSaveUpload(ctx, p.User.ID, saveID, req)
}

func validateSaveUploadRequest(req model.SaveUploadInput) (string, error) {
	if !model.UUID(req.Metadata.CommitID) || !model.UUID(req.Metadata.RunID) {
		return "", model.ErrInvalid
	}
	if req.SizeBytes < 1 || req.SizeBytes > model.SaveMaximumPayloadBytes {
		return "", model.ErrInvalid
	}
	if req.SaveID == nil || *req.SaveID == "" {
		return "", nil
	}
	if !model.UUID(*req.SaveID) {
		return "", model.ErrInvalid
	}
	return *req.SaveID, nil
}

func (s *Service) validateSaveUploadTarget(
	ctx context.Context, p model.Principal, saveID string, req model.SaveUploadInput,
) error {
	create := saveID == ""
	targetID := saveID
	if create {
		targetID = req.Metadata.CommitID
	}
	existing, readErr := s.Repository.Save(ctx, p.User.ID, targetID)
	if readErr == nil && existing.LastCommitID == req.Metadata.CommitID {
		return validateIdempotentSaveUpload(existing, req)
	}
	if err := readExisting(readErr, create); err != nil {
		return err
	}
	run, err := s.Runs.Get(ctx, p, req.Metadata.RunID)
	if err != nil {
		return wrap(err)
	}
	if err = validateInput(req.Metadata, run, targetID); err != nil {
		return err
	}
	if req.SizeBytes > run.Checkpoint.MaxBytes {
		return model.ErrInvalid
	}
	if readErr == nil {
		return validateExistingSaveOverwrite(existing, run.Run.GameID, req.Metadata, create)
	}
	return nil
}

func validateIdempotentSaveUpload(existing model.Save, req model.SaveUploadInput) error {
	if existing.SizeBytes != req.SizeBytes || existing.Kind != req.Metadata.Kind ||
		!equalInfo(existing.Extinfo, req.Metadata.Extinfo) {
		return model.ErrConflict
	}
	return nil
}

func validateExistingSaveOverwrite(existing model.Save, gameID string, input model.SaveInput, create bool) error {
	if existing.Game.ID != gameID || existing.Kind != input.Kind || create || input.Version != existing.Version {
		return model.ErrConflict
	}
	return nil
}

func (s *Service) tryResumeSaveUpload(
	ctx context.Context, userID, saveID string, req model.SaveUploadInput,
) (model.SaveUpload, bool, error) {
	existingID, err := s.Redis.Get(ctx, saveUploadCommitKey(userID, req.Metadata.CommitID))
	if errors.Is(err, model.ErrContextExpired) {
		return model.SaveUpload{}, false, nil
	}
	if err != nil {
		return model.SaveUpload{}, false, wrap(err)
	}
	session, err := s.readUploadSession(ctx, existingID)
	if errors.Is(err, model.ErrContextExpired) {
		return model.SaveUpload{}, false, nil
	}
	if err != nil {
		return model.SaveUpload{}, false, err
	}
	if session.UserID != userID || session.SaveID != saveID || session.SizeBytes != req.SizeBytes ||
		!equalInfo(session.Input.Extinfo, req.Metadata.Extinfo) {
		return model.SaveUpload{}, false, nil
	}
	if _, _, statErr := s.Uploads.Stat(existingID); errors.Is(statErr, model.ErrNotFound) {
		return model.SaveUpload{}, false, nil
	} else if statErr != nil {
		return model.SaveUpload{}, false, wrap(statErr)
	}
	session.Input = req.Metadata
	session, err = s.saveUploadSession(ctx, existingID, session)
	if err != nil {
		return model.SaveUpload{}, false, err
	}
	view, err := s.saveUploadView(existingID, session)
	return view, err == nil, err
}

func (s *Service) allocateSaveUpload(
	ctx context.Context, userID, saveID string, req model.SaveUploadInput,
) (model.SaveUpload, error) {
	active, err := s.activeUserUploads(ctx, userID)
	if err != nil {
		return model.SaveUpload{}, err
	}
	if active >= model.SaveUploadMaxSessions {
		return model.SaveUpload{}, model.ErrUploadLimit
	}
	free, err := s.Uploads.FreeBytes()
	if err != nil {
		return model.SaveUpload{}, wrap(err)
	}
	if free < 2*req.SizeBytes+saveUploadReserve {
		return model.SaveUpload{}, model.ErrStorageFull
	}
	id := uuid.NewString()
	if err = s.Uploads.Create(id, req.SizeBytes); err != nil {
		return model.SaveUpload{}, errors.Join(wrap(err), s.Uploads.Remove(id))
	}
	session, err := s.saveUploadSession(ctx, id, saveUploadSession{
		UserID:    userID,
		SaveID:    saveID,
		SizeBytes: req.SizeBytes,
		Input:     req.Metadata,
	})
	if err != nil {
		return model.SaveUpload{}, errors.Join(err, s.Uploads.Remove(id))
	}
	return s.saveUploadView(id, session)
}

func (s *Service) GetUpload(ctx context.Context, p model.Principal, id string) (model.SaveUpload, error) {
	session, err := s.ownUpload(ctx, p, id)
	if err != nil {
		return model.SaveUpload{}, err
	}
	return s.saveUploadView(id, session)
}

// WriteUploadChunk appends one sequential chunk; concurrent writes or mismatched offsets
// return ErrUploadOffset so the client reads receivedBytes and resumes cleanly.
func (s *Service) WriteUploadChunk(
	ctx context.Context, p model.Principal, id string, offset int64, reader io.Reader,
) (model.UploadProgress, error) {
	session, err := s.ownUpload(ctx, p, id)
	if err != nil {
		return model.UploadProgress{}, err
	}
	if _, busy := s.uploadState.writing.LoadOrStore(id, struct{}{}); busy {
		return model.UploadProgress{}, model.ErrUploadOffset
	}
	defer s.uploadState.writing.Delete(id)
	if _, err = s.saveUploadSession(ctx, id, session); err != nil {
		return model.UploadProgress{}, err
	}
	progress, err := s.Uploads.Append(id, offset, reader)
	if err != nil {
		return model.UploadProgress{}, wrap(err)
	}
	return progress, nil
}

// CommitUpload publishes a completed staged save payload through the canonical Write path.
// On CONTEXT_EXPIRED, staged bytes are preserved so Run renewal commits without re-uploading.
func (s *Service) CommitUpload(
	ctx context.Context, p model.Principal, id string, screenshot io.Reader,
) (model.Save, error) {
	session, err := s.ownUpload(ctx, p, id)
	if err != nil {
		return model.Save{}, err
	}
	if _, busy := s.uploadState.writing.LoadOrStore(id, struct{}{}); busy {
		return model.Save{}, model.ErrUploadOffset
	}
	defer s.uploadState.writing.Delete(id)
	file, _, err := s.Uploads.OpenPayload(id)
	if err != nil {
		return model.Save{}, wrap(err)
	}
	defer func() {
		if closeErr := file.Close(); closeErr != nil {
			slog.Error("close staged save payload", "uploadId", id, "error", closeErr)
		}
	}()
	save, err := s.Write(ctx, p, session.SaveID, session.Input, file, screenshot)
	if err != nil {
		return model.Save{}, err
	}
	s.removeUploadBestEffort(ctx, id, session)
	return save, nil
}

func (s *Service) DeleteUpload(ctx context.Context, p model.Principal, id string) error {
	session, err := s.ownUpload(ctx, p, id)
	if err != nil {
		return err
	}
	if _, busy := s.uploadState.writing.LoadOrStore(id, struct{}{}); busy {
		return model.ErrUploadOffset
	}
	defer s.uploadState.writing.Delete(id)
	if err = s.deleteUploadKeys(ctx, id, session); err != nil {
		return err
	}
	return wrap(s.Uploads.Remove(id))
}

// RunUploadCleanup removes expired save staging directories periodically until ctx is cancelled.
func (s *Service) RunUploadCleanup(ctx context.Context) {
	ticker := time.NewTicker(saveUploadCleanupPeriod)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := s.CleanupUploads(ctx); err != nil {
				slog.Error("clean abandoned save uploads", "error", err)
			}
		}
	}
}

func (s *Service) CleanupUploads(ctx context.Context) error {
	if s.Redis == nil {
		return nil
	}
	s.uploadState.mutex.Lock()
	defer s.uploadState.mutex.Unlock()
	ids, err := s.Uploads.IDs()
	if err != nil {
		return wrap(err)
	}
	cutoff := s.Now().Add(-saveUploadWindow)
	var failures error
	for id, changed := range ids {
		if changed.After(cutoff) {
			continue
		}
		if _, getErr := s.Redis.Get(ctx, saveUploadKey(id)); !errors.Is(getErr, model.ErrContextExpired) {
			failures = errors.Join(failures, getErr)
			continue
		}
		failures = errors.Join(failures, s.Uploads.Remove(id))
	}
	return wrap(failures)
}

func (s *Service) activeUserUploads(ctx context.Context, userID string) (int, error) {
	ids, err := s.Uploads.IDs()
	if err != nil {
		return 0, wrap(err)
	}
	active := 0
	for id := range ids {
		session, readErr := s.readUploadSession(ctx, id)
		if errors.Is(readErr, model.ErrContextExpired) {
			continue
		}
		if readErr != nil {
			return 0, readErr
		}
		if session.UserID == userID {
			active++
		}
	}
	return active, nil
}

func (s *Service) ownUpload(ctx context.Context, p model.Principal, id string) (saveUploadSession, error) {
	if s.Redis == nil {
		return saveUploadSession{}, model.ErrUnavailable
	}
	if !model.UUID(id) {
		return saveUploadSession{}, model.ErrNotFound
	}
	session, err := s.readUploadSession(ctx, id)
	if errors.Is(err, model.ErrContextExpired) || (err == nil && session.UserID != p.User.ID) {
		return saveUploadSession{}, model.ErrNotFound
	}
	return session, wrap(err)
}

func (s *Service) saveUploadSession(
	ctx context.Context, id string, session saveUploadSession,
) (saveUploadSession, error) {
	session.TouchedAtMs = s.Now().UnixMilli()
	raw, err := json.Marshal(session)
	if err != nil {
		return session, fmt.Errorf("encode save upload session: %w", err)
	}
	if err = s.Redis.Set(ctx, saveUploadKey(id), string(raw), saveUploadWindow); err != nil {
		return session, wrap(err)
	}
	commitKey := saveUploadCommitKey(session.UserID, session.Input.CommitID)
	if err = s.Redis.Set(ctx, commitKey, id, saveUploadWindow); err != nil {
		return session, wrap(err)
	}
	return session, nil
}

func (s *Service) readUploadSession(ctx context.Context, id string) (saveUploadSession, error) {
	raw, err := s.Redis.Get(ctx, saveUploadKey(id))
	if err != nil {
		return saveUploadSession{}, fmt.Errorf("read save upload session: %w", err)
	}
	var session saveUploadSession
	if err = json.Unmarshal([]byte(raw), &session); err != nil {
		return saveUploadSession{}, fmt.Errorf("decode save upload session: %w", err)
	}
	return session, nil
}

func (s *Service) saveUploadView(id string, session saveUploadSession) (model.SaveUpload, error) {
	sizeBytes, received, err := s.Uploads.Stat(id)
	if err != nil {
		return model.SaveUpload{}, wrap(err)
	}
	return model.SaveUpload{
		ID:             id,
		SizeBytes:      sizeBytes,
		ReceivedBytes:  received,
		ChunkSizeBytes: model.SaveUploadChunkBytes,
		ExpiresAtMs:    session.TouchedAtMs + saveUploadWindow.Milliseconds(),
		Completed:      received == sizeBytes,
	}, nil
}

func (s *Service) deleteUploadKeys(ctx context.Context, id string, session saveUploadSession) error {
	err := errors.Join(
		s.Redis.Delete(ctx, saveUploadKey(id)),
		s.Redis.Delete(ctx, saveUploadCommitKey(session.UserID, session.Input.CommitID)),
	)
	return wrap(err)
}

func (s *Service) removeUploadBestEffort(ctx context.Context, id string, session saveUploadSession) {
	if err := s.deleteUploadKeys(ctx, id, session); err != nil {
		slog.Warn("delete committed save upload keys", "uploadId", id, "error", err)
	}
	if err := s.Uploads.Remove(id); err != nil {
		slog.Warn("remove committed save upload staging", "uploadId", id, "error", err)
	}
}
