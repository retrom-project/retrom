package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/service/saves"
	"retrom/internal/storage"
)

type stubSaveTemporary map[string]string

func (m stubSaveTemporary) Get(_ context.Context, key string) (string, error) {
	v, ok := m[key]
	if !ok {
		return "", model.ErrContextExpired
	}
	return v, nil
}

func (m stubSaveTemporary) Set(_ context.Context, key, value string, _ time.Duration) error {
	m[key] = value
	return nil
}

func (m stubSaveTemporary) Delete(_ context.Context, key string) error {
	delete(m, key)
	return nil
}

func TestServerHandlerRegistersAllRoutesWithoutConflict(t *testing.T) {
	t.Parallel()
	handler, err := (&Server{}).Handler()
	if err != nil || handler == nil {
		t.Fatalf("Server.Handler() handler=%v err=%v", handler, err)
	}
}

func TestSaveUploadOpenAPIContractValidation(t *testing.T) {
	t.Parallel()
	validate, err := contractValidator()
	if err != nil {
		t.Fatal(err)
	}
	uploadID := uuid.NewString()
	validCreate := `{"metadata":` + validSaveMetadata + `,"sizeBytes":10485760}`
	validOverwrite := `{"metadata":` + validSaveMetadata + `,"saveId":"` + uuid.NewString() + `","sizeBytes":10485760}`

	validRequests := []struct {
		name        string
		method      string
		target      string
		contentType string
		body        string
	}{
		{"create", http.MethodPost, "/api/v1/save-uploads", "application/json", validCreate},
		{"create-overwrite", http.MethodPost, "/api/v1/save-uploads", "application/json", validOverwrite},
		{"get", http.MethodGet, "/api/v1/save-uploads/" + uploadID, "", ""},
		{"delete", http.MethodDelete, "/api/v1/save-uploads/" + uploadID, "", ""},
		{"chunk", http.MethodPut, "/api/v1/save-uploads/" + uploadID + "/chunks?offset=0", "application/octet-stream", "bytes"},
		{"commit", http.MethodPost, "/api/v1/save-uploads/" + uploadID + "/commit", "multipart/form-data; boundary=abc", ""},
	}
	for _, tc := range validRequests {
		t.Run("valid-"+tc.name, func(t *testing.T) {
			req := httptest.NewRequestWithContext(t.Context(), tc.method, tc.target, strings.NewReader(tc.body))
			if tc.contentType != "" {
				req.Header.Set("Content-Type", tc.contentType)
			}
			if vErr := validate(req); vErr != nil {
				t.Fatalf("%s rejected: %v", tc.name, vErr)
			}
		})
	}

	oversized := `{"metadata":` + validSaveMetadata + `,"sizeBytes":` + strconv.FormatInt(model.SaveMaximumPayloadBytes+1, 10) + `}`
	invalidRequests := []struct {
		name        string
		method      string
		target      string
		contentType string
		body        string
	}{
		{"bad-uuid", http.MethodGet, "/api/v1/save-uploads/not-a-uuid", "", ""},
		{"oversized-save", http.MethodPost, "/api/v1/save-uploads", "application/json", oversized},
		{"zero-size", http.MethodPost, "/api/v1/save-uploads", "application/json", `{"metadata":` + validSaveMetadata + `,"sizeBytes":0}`},
		{"missing-offset", http.MethodPut, "/api/v1/save-uploads/" + uploadID + "/chunks", "application/octet-stream", "x"},
		{"negative-offset", http.MethodPut, "/api/v1/save-uploads/" + uploadID + "/chunks?offset=-1", "application/octet-stream", "x"},
	}
	for _, tc := range invalidRequests {
		t.Run("invalid-"+tc.name, func(t *testing.T) {
			req := httptest.NewRequestWithContext(t.Context(), tc.method, tc.target, strings.NewReader(tc.body))
			if tc.contentType != "" {
				req.Header.Set("Content-Type", tc.contentType)
			}
			if vErr := validate(req); !errors.Is(vErr, model.ErrInvalid) {
				t.Fatalf("%s err=%v want ErrInvalid", tc.name, vErr)
			}
		})
	}
}

func TestWriteSaveUploadChunkAndCommitHTTPBoundaries(t *testing.T) {
	t.Parallel()
	uploads, err := storage.OpenSaveUploads(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	uploadID := uuid.NewString()
	userID := uuid.NewString()
	if err = uploads.Create(uploadID, model.SaveUploadChunkBytes+1024); err != nil {
		t.Fatal(err)
	}
	redis := stubSaveTemporary{}
	sessionJSON, err := json.Marshal(map[string]any{
		"userId":      userID,
		"sizeBytes":   model.SaveUploadChunkBytes + 1024,
		"touchedAtMs": time.Now().UnixMilli(),
		"input":       json.RawMessage(validSaveMetadata),
	})
	if err != nil {
		t.Fatal(err)
	}
	redis["saveupload:"+uploadID] = string(sessionJSON)
	s := &Server{Saves: &saves.Service{Uploads: uploads, Redis: redis, Now: time.Now}}
	principal := model.Principal{User: model.User{ID: userID, Role: "user", Status: "active"}}

	// Invalid offset query rejected.
	badOffsetReq := httptest.NewRequestWithContext(
		t.Context(), http.MethodPut, "/api/v1/save-uploads/"+uploadID+"/chunks?offset=bad", bytes.NewReader([]byte("x")),
	)
	badOffsetReq.SetPathValue("uploadId", uploadID)
	if err = s.writeSaveUploadChunk(httptest.NewRecorder(), badOffsetReq, principal); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("invalid offset err=%v want ErrInvalid", err)
	}

	// Oversized chunk exceeding SaveUploadChunkBytes rejected via MaxBytesReader.
	oversized := bytes.Repeat([]byte("z"), int(model.SaveUploadChunkBytes)+1)
	overReq := httptest.NewRequestWithContext(
		t.Context(), http.MethodPut, "/api/v1/save-uploads/"+uploadID+"/chunks?offset=0", bytes.NewReader(oversized),
	)
	overReq.SetPathValue("uploadId", uploadID)
	if err = s.writeSaveUploadChunk(httptest.NewRecorder(), overReq, principal); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("oversized chunk err=%v want ErrInvalid", err)
	}

	// Valid chunk succeeds, stale offset returns 409 UPLOAD_OFFSET_CONFLICT, GET reports exact receivedBytes.
	chunk := bytes.Repeat([]byte("a"), 1024)
	okReq := httptest.NewRequestWithContext(
		t.Context(), http.MethodPut, "/api/v1/save-uploads/"+uploadID+"/chunks?offset=0", bytes.NewReader(chunk),
	)
	okReq.SetPathValue("uploadId", uploadID)
	okRec := httptest.NewRecorder()
	if err = s.writeSaveUploadChunk(okRec, okReq, principal); err != nil {
		t.Fatalf("valid chunk failed: %v", err)
	}
	staleReq := httptest.NewRequestWithContext(
		t.Context(), http.MethodPut, "/api/v1/save-uploads/"+uploadID+"/chunks?offset=0", bytes.NewReader(chunk),
	)
	staleReq.SetPathValue("uploadId", uploadID)
	if err = s.writeSaveUploadChunk(httptest.NewRecorder(), staleReq, principal); !errors.Is(err, model.ErrUploadOffset) {
		t.Fatalf("stale offset err=%v want ErrUploadOffset", err)
	}
	getReq := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/save-uploads/"+uploadID, http.NoBody)
	getReq.SetPathValue("uploadId", uploadID)
	getRec := httptest.NewRecorder()
	if err = s.getSaveUpload(getRec, getReq, principal); err != nil {
		t.Fatalf("getSaveUpload failed: %v", err)
	}
	var got model.SaveUpload
	if err = json.Unmarshal(getRec.Body.Bytes(), &got); err != nil || got.ReceivedBytes != 1024 || got.Completed {
		t.Fatalf("getSaveUpload body=%s err=%v", getRec.Body.String(), err)
	}

	// Commit with unexpected form field is rejected.
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	_ = mw.WriteField("unexpected", "value")
	_ = mw.Close()
	commitReq := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/save-uploads/"+uploadID+"/commit", &body)
	commitReq.Header.Set("Content-Type", mw.FormDataContentType())
	commitReq.SetPathValue("uploadId", uploadID)
	if err = s.commitSaveUpload(httptest.NewRecorder(), commitReq, principal); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("unexpected commit field err=%v want ErrInvalid", err)
	}
}
