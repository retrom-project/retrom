package storage_test

import (
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/storage"
)

type failingChunkReader struct {
	prefix []byte
	read   bool
}

func (r *failingChunkReader) Read(p []byte) (int, error) {
	if !r.read {
		r.read = true
		return copy(p, r.prefix), nil
	}
	return 0, io.ErrUnexpectedEOF
}

func TestSaveUploadsChunkAppendOffsetAndRollback(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	uploads, err := storage.OpenSaveUploads(dir)
	if err != nil {
		t.Fatal(err)
	}
	id := uuid.NewString()
	payload := bytes.Repeat([]byte("save-chunk-bytes"), 1024) // 16384 bytes
	if err = uploads.Create(id, int64(len(payload))); err != nil {
		t.Fatal(err)
	}
	assertInitialSaveUploadState(t, uploads, id, int64(len(payload)))
	assertChunkAppendRejections(t, uploads, id, payload)
	assertCompletedSavePayload(t, uploads, id, payload)
	assertSaveUploadIDsAndRemoval(t, uploads, dir, id)
}

func assertInitialSaveUploadState(t *testing.T, uploads storage.SaveUploads, id string, wantSize int64) {
	t.Helper()
	size, received, err := uploads.Stat(id)
	if err != nil || size != wantSize || received != 0 {
		t.Fatalf("initial stat: size=%d received=%d err=%v", size, received, err)
	}
	if _, _, err = uploads.OpenPayload(id); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("incomplete OpenPayload err=%v want ErrInvalid", err)
	}
}

func assertChunkAppendRejections(t *testing.T, uploads storage.SaveUploads, id string, payload []byte) {
	t.Helper()
	prog, err := uploads.Append(id, 0, bytes.NewReader(payload[:4096]))
	if err != nil || prog.ReceivedBytes != 4096 || prog.Completed {
		t.Fatalf("chunk 1: prog=%+v err=%v", prog, err)
	}
	if _, err = uploads.Append(id, 0, bytes.NewReader(payload[:1024])); !errors.Is(err, model.ErrUploadOffset) {
		t.Fatalf("stale offset err=%v want ErrUploadOffset", err)
	}
	if _, err = uploads.Append(id, 8192, bytes.NewReader(payload[8192:9216])); !errors.Is(err, model.ErrUploadOffset) {
		t.Fatalf("ahead offset err=%v want ErrUploadOffset", err)
	}
	if _, err = uploads.Append(id, 4096, &failingChunkReader{prefix: payload[4096:5000]}); err == nil {
		t.Fatal("expected error from failing chunk reader")
	}
	assertSaveReceivedBytes(t, uploads, id, 4096)
	if _, err = uploads.Append(id, 4096, bytes.NewReader(make([]byte, len(payload)))); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("oversized chunk err=%v want ErrInvalid", err)
	}
	assertSaveReceivedBytes(t, uploads, id, 4096)
	if _, err = uploads.Append(id, 4096, bytes.NewReader(nil)); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("empty chunk err=%v want ErrInvalid", err)
	}
}

func assertSaveReceivedBytes(t *testing.T, uploads storage.SaveUploads, id string, want int64) {
	t.Helper()
	_, received, err := uploads.Stat(id)
	if err != nil || received != want {
		t.Fatalf("stat received=%d want %d err=%v", received, want, err)
	}
}

func assertCompletedSavePayload(t *testing.T, uploads storage.SaveUploads, id string, payload []byte) {
	t.Helper()
	prog, err := uploads.Append(id, 4096, bytes.NewReader(payload[4096:12288]))
	if err != nil || prog.ReceivedBytes != 12288 || prog.Completed {
		t.Fatalf("chunk 2: prog=%+v err=%v", prog, err)
	}
	prog, err = uploads.Append(id, 12288, bytes.NewReader(payload[12288:]))
	if err != nil || prog.ReceivedBytes != int64(len(payload)) || !prog.Completed {
		t.Fatalf("chunk 3: prog=%+v err=%v", prog, err)
	}
	if _, err = uploads.Append(id, int64(len(payload)), bytes.NewReader([]byte("x"))); !errors.Is(err, model.ErrUploadOffset) {
		t.Fatalf("post-complete append err=%v want ErrUploadOffset", err)
	}
	file, openSize, err := uploads.OpenPayload(id)
	if err != nil || openSize != int64(len(payload)) {
		t.Fatalf("OpenPayload size=%d err=%v", openSize, err)
	}
	got, readErr := io.ReadAll(file)
	_ = file.Close()
	if readErr != nil || !bytes.Equal(got, payload) {
		t.Fatalf("payload mismatch len=%d want %d err=%v", len(got), len(payload), readErr)
	}
}

func assertSaveUploadIDsAndRemoval(t *testing.T, uploads storage.SaveUploads, dir, id string) {
	t.Helper()
	past := time.Now().Add(-2 * time.Hour)
	_ = os.Chtimes(filepath.Join(dir, id), past, past)
	ids, err := uploads.IDs()
	if err != nil || len(ids) != 1 || !ids[id].After(past.Add(time.Minute)) {
		t.Fatalf("IDs=%v past=%v err=%v", ids, past, err)
	}
	if err = uploads.Remove(id); err != nil {
		t.Fatal(err)
	}
	if _, _, err = uploads.Stat(id); !errors.Is(err, model.ErrNotFound) {
		t.Fatalf("stat after remove err=%v want ErrNotFound", err)
	}
}
