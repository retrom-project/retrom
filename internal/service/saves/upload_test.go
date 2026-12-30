package saves

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/storage"
)

type memoryTemporary struct {
	mutex  sync.Mutex
	values map[string]string
}

func (m *memoryTemporary) Get(_ context.Context, key string) (string, error) {
	m.mutex.Lock()
	defer m.mutex.Unlock()
	value, ok := m.values[key]
	if !ok {
		return "", model.ErrContextExpired
	}
	return value, nil
}

func (m *memoryTemporary) Set(_ context.Context, key, value string, _ time.Duration) error {
	m.mutex.Lock()
	defer m.mutex.Unlock()
	if m.values == nil {
		m.values = make(map[string]string)
	}
	m.values[key] = value
	return nil
}

func (m *memoryTemporary) Delete(_ context.Context, key string) error {
	m.mutex.Lock()
	defer m.mutex.Unlock()
	delete(m.values, key)
	return nil
}

func saveUploadTestService(t *testing.T) (*Service, string) {
	t.Helper()
	dir := t.TempDir()
	uploads, err := storage.OpenSaveUploads(dir)
	if err != nil {
		t.Fatal(err)
	}
	return &Service{
		Uploads: uploads,
		Redis:   &memoryTemporary{},
		Now:     time.Now,
	}, dir
}

func stageTestSaveSession(t *testing.T, s *Service, owner model.Principal, sizeBytes int64) string {
	t.Helper()
	uploadID := uuid.NewString()
	if err := s.Uploads.Create(uploadID, sizeBytes); err != nil {
		t.Fatal(err)
	}
	session := saveUploadSession{
		UserID:    owner.User.ID,
		SizeBytes: sizeBytes,
		Input: model.SaveInput{
			CommitID: uuid.NewString(),
			RunID:    uuid.NewString(),
			Name:     "Large Save",
			Kind:     "checkpoint",
			Extinfo: model.Extinfo{
				RuntimeOptions: json.RawMessage(`{}`),
				Content:        json.RawMessage(`{}`),
			},
		},
	}
	if _, err := s.saveUploadSession(t.Context(), uploadID, session); err != nil {
		t.Fatal(err)
	}
	return uploadID
}

func TestSaveUploadIsPrivateEvenFromAdmins(t *testing.T) {
	t.Parallel()
	s, _ := saveUploadTestService(t)
	owner := model.Principal{User: model.User{ID: uuid.NewString(), Role: "user", Status: "active"}}
	admin := model.Principal{User: model.User{ID: uuid.NewString(), Role: "admin", Status: "active"}}
	uploadID := stageTestSaveSession(t, s, owner, 8192)

	// Owner can inspect and append.
	view, err := s.GetUpload(t.Context(), owner, uploadID)
	if err != nil || view.ID != uploadID || view.ReceivedBytes != 0 || view.Completed {
		t.Fatalf("owner GetUpload=%+v err=%v", view, err)
	}
	prog, err := s.WriteUploadChunk(t.Context(), owner, uploadID, 0, bytes.NewReader(bytes.Repeat([]byte("a"), 4096)))
	if err != nil || prog.ReceivedBytes != 4096 || prog.Completed {
		t.Fatalf("owner WriteUploadChunk=%+v err=%v", prog, err)
	}

	// Admin cannot read, write, commit, or delete another user's save upload.
	if _, err = s.GetUpload(t.Context(), admin, uploadID); !errors.Is(err, model.ErrNotFound) {
		t.Fatalf("admin GetUpload err=%v want ErrNotFound", err)
	}
	if _, err = s.WriteUploadChunk(t.Context(), admin, uploadID, 4096, bytes.NewReader([]byte("x"))); !errors.Is(err, model.ErrNotFound) {
		t.Fatalf("admin WriteUploadChunk err=%v want ErrNotFound", err)
	}
	if _, err = s.CommitUpload(t.Context(), admin, uploadID, nil); !errors.Is(err, model.ErrNotFound) {
		t.Fatalf("admin CommitUpload err=%v want ErrNotFound", err)
	}
	if err = s.DeleteUpload(t.Context(), admin, uploadID); !errors.Is(err, model.ErrNotFound) {
		t.Fatalf("admin DeleteUpload err=%v want ErrNotFound", err)
	}

	// Owner delete removes both staging and session.
	if err = s.DeleteUpload(t.Context(), owner, uploadID); err != nil {
		t.Fatal(err)
	}
	if _, err = s.GetUpload(t.Context(), owner, uploadID); !errors.Is(err, model.ErrNotFound) {
		t.Fatalf("deleted GetUpload err=%v want ErrNotFound", err)
	}
}

func TestSaveUploadConcurrentWriteLockAndCleanup(t *testing.T) {
	t.Parallel()
	s, dir := saveUploadTestService(t)
	now := time.Now().Truncate(time.Second)
	s.Now = func() time.Time { return now }
	owner := model.Principal{User: model.User{ID: uuid.NewString(), Role: "user", Status: "active"}}

	// Active write lock returns ErrUploadOffset (409).
	activeID := stageTestSaveSession(t, s, owner, 4096)
	s.uploadState.writing.Store(activeID, struct{}{})
	if _, err := s.WriteUploadChunk(t.Context(), owner, activeID, 0, bytes.NewReader([]byte("a"))); !errors.Is(err, model.ErrUploadOffset) {
		t.Fatalf("concurrent write err=%v want ErrUploadOffset", err)
	}
	if _, err := s.CommitUpload(t.Context(), owner, activeID, nil); !errors.Is(err, model.ErrUploadOffset) {
		t.Fatalf("concurrent commit err=%v want ErrUploadOffset", err)
	}
	s.uploadState.writing.Delete(activeID)

	// Abandoned upload whose Redis key expired and whose dir is older than saveUploadWindow is purged.
	staleID := uuid.NewString()
	if err := s.Uploads.Create(staleID, 4096); err != nil {
		t.Fatal(err)
	}
	expiredAt := now.Add(-saveUploadWindow - time.Minute)
	if err := os.Chtimes(filepath.Join(dir, staleID), expiredAt, expiredAt); err != nil {
		t.Fatal(err)
	}

	// Active session with old dir mtime is preserved while Redis session exists.
	if err := os.Chtimes(filepath.Join(dir, activeID), expiredAt, expiredAt); err != nil {
		t.Fatal(err)
	}

	// Fresh abandoned dir without Redis key is kept until grace expires.
	freshID := uuid.NewString()
	if err := s.Uploads.Create(freshID, 4096); err != nil {
		t.Fatal(err)
	}

	if err := s.CleanupUploads(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.Uploads.Stat(staleID); !errors.Is(err, model.ErrNotFound) {
		t.Fatalf("stale abandoned upload survived cleanup: err=%v", err)
	}
	if _, _, err := s.Uploads.Stat(activeID); err != nil {
		t.Fatalf("active upload removed by cleanup: %v", err)
	}
	if _, _, err := s.Uploads.Stat(freshID); err != nil {
		t.Fatalf("fresh upload removed before grace: %v", err)
	}
}

func TestSaveUploadSessionLimitPerUser(t *testing.T) {
	t.Parallel()
	s, _ := saveUploadTestService(t)
	owner := model.Principal{User: model.User{ID: uuid.NewString(), Role: "user", Status: "active"}}
	other := model.Principal{User: model.User{ID: uuid.NewString(), Role: "user", Status: "active"}}
	for range model.SaveUploadMaxSessions {
		stageTestSaveSession(t, s, owner, 4096)
	}
	countOwner, err := s.activeUserUploads(t.Context(), owner.User.ID)
	if err != nil || countOwner != model.SaveUploadMaxSessions {
		t.Fatalf("owner count=%d want %d err=%v", countOwner, model.SaveUploadMaxSessions, err)
	}
	countOther, err := s.activeUserUploads(t.Context(), other.User.ID)
	if err != nil || countOther != 0 {
		t.Fatalf("other count=%d want 0 err=%v", countOther, err)
	}
}
