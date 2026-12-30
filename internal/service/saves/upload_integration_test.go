//go:build integration

package saves

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"testing"
	"time"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/runtimeclient"
	"retrom/internal/service/runs"
	"retrom/internal/storage"
	"retrom/internal/testsupport"
)

func TestChunkedSaveUploadEndToEndResumeAndCommit(t *testing.T) {
	t.Parallel()
	f := testsupport.Library(t)
	f.Publish(t)
	store := openSaveStore(t)
	uploads, err := storage.OpenSaveUploads(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{
		Repository: f.Repository,
		Storage:    store,
		Uploads:    uploads,
		Redis:      &memoryTemporary{},
		Now:        func() time.Time { return time.UnixMilli(1000) },
	}
	payload := bytes.Repeat([]byte("chunked-save-integration-payload"), 1024)
	extinfo := model.Extinfo{
		CoreID: "fceumm", ProviderID: "emulatorjs", TargetID: "fceumm",
		CoreFingerprint: "fp", ROMHash: f.Game.ContentHash, CheckpointFormat: "format",
		Content: json.RawMessage(`{"kind":"SINGLE_FILE","entryFile":"game.nes"}`), RuntimeOptions: json.RawMessage(`{}`),
	}
	input := model.SaveInput{
		CommitID: uuid.NewString(),
		RunID:    uuid.NewString(),
		Name:     "Chunked Checkpoint",
		Kind:     "checkpoint",
		Extinfo:  extinfo,
	}
	uploadID := stageAndResumeChunkedSave(t, s, f.Principal, input, payload)
	commitAndVerifyChunkedSave(t, s, f, store, uploadID, input, payload)
}

func stageAndResumeChunkedSave(
	t *testing.T, s *Service, p model.Principal, input model.SaveInput, payload []byte,
) string {
	t.Helper()
	uploadID := uuid.NewString()
	if err := s.Uploads.Create(uploadID, int64(len(payload))); err != nil {
		t.Fatal(err)
	}
	if _, err := s.saveUploadSession(t.Context(), uploadID, saveUploadSession{
		UserID: p.User.ID, SizeBytes: int64(len(payload)), Input: input,
	}); err != nil {
		t.Fatal(err)
	}
	mid := int64(len(payload) / 2)
	prog, err := s.WriteUploadChunk(t.Context(), p, uploadID, 0, bytes.NewReader(payload[:mid]))
	if err != nil || prog.ReceivedBytes != mid || prog.Completed {
		t.Fatalf("chunk 1: prog=%+v err=%v", prog, err)
	}
	if _, err = s.WriteUploadChunk(t.Context(), p, uploadID, 0, bytes.NewReader(payload[:16])); !errors.Is(err, model.ErrUploadOffset) {
		t.Fatalf("stale offset err=%v want ErrUploadOffset", err)
	}
	resumed, ok, err := s.tryResumeSaveUpload(t.Context(), p.User.ID, "", model.SaveUploadInput{
		Metadata: input, SizeBytes: int64(len(payload)),
	})
	if err != nil || !ok || resumed.ID != uploadID || resumed.ReceivedBytes != mid {
		t.Fatalf("resume=%+v ok=%v err=%v", resumed, ok, err)
	}
	prog, err = s.WriteUploadChunk(t.Context(), p, uploadID, mid, bytes.NewReader(payload[mid:]))
	if err != nil || prog.ReceivedBytes != int64(len(payload)) || !prog.Completed {
		t.Fatalf("chunk 2: prog=%+v err=%v", prog, err)
	}
	return uploadID
}

func commitAndVerifyChunkedSave(
	t *testing.T, s *Service, f testsupport.Fixture, store *storage.Store,
	uploadID string, input model.SaveInput, payload []byte,
) {
	t.Helper()
	file, sizeBytes, err := s.Uploads.OpenPayload(uploadID)
	if err != nil || sizeBytes != int64(len(payload)) {
		t.Fatalf("OpenPayload size=%d err=%v", sizeBytes, err)
	}
	defer func() { _ = file.Close() }()
	runCtx := runs.Context{
		Run:        model.Run{ID: input.RunID, GameID: f.Game.ID, Purpose: "play", Extinfo: input.Extinfo},
		UserID:     f.Principal.User.ID,
		Checkpoint: &runtimeclient.Checkpoint{Semantics: "CHECKPOINT", MaxBytes: model.SaveMaximumPayloadBytes},
	}
	prepared, err := s.prepare(t.Context(), f.Principal, input.CommitID, input, runCtx, file, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.commit(t.Context(), prepared, true); err != nil {
		t.Fatal(err)
	}
	saved, err := f.Repository.Save(t.Context(), f.Principal.User.ID, input.CommitID)
	if err != nil || saved.SizeBytes != int64(len(payload)) || saved.Version != 1 {
		t.Fatalf("saved=%+v err=%v", saved, err)
	}
	stored, err := store.Read(saved.StorageKey)
	if err != nil {
		t.Fatal(err)
	}
	got, readErr := io.ReadAll(stored)
	_ = stored.Close()
	if readErr != nil || !bytes.Equal(got, payload) {
		t.Fatalf("stored save mismatch: len=%d want=%d err=%v", len(got), len(payload), readErr)
	}
}
