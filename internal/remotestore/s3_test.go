package remotestore

import (
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeS3Server struct {
	mu      sync.Mutex
	objects map[string][]byte
	sha256H map[string]string
	bucket  string
}

func (f *fakeS3Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	prefix := "/" + f.bucket
	if !strings.HasPrefix(r.URL.Path, prefix) {
		http.Error(w, "NoSuchBucket", http.StatusNotFound)
		return
	}
	key := strings.TrimPrefix(r.URL.Path, prefix)
	key = strings.TrimPrefix(key, "/")
	if r.Method == http.MethodGet && key == "" && r.URL.Query().Get("list-type") == "2" {
		f.handleListV2(w, r)
		return
	}
	switch r.Method {
	case http.MethodPut:
		f.handlePut(w, r, key)
	case http.MethodHead:
		f.handleHead(w, key)
	case http.MethodGet:
		f.handleGet(w, key)
	case http.MethodDelete:
		f.handleDelete(w, key)
	default:
		http.Error(w, "MethodNotAllowed", http.StatusMethodNotAllowed)
	}
}

func (f *fakeS3Server) handlePut(w http.ResponseWriter, r *http.Request, key string) {
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	f.mu.Lock()
	f.objects[key] = raw
	if f.sha256H != nil {
		f.sha256H[key] = r.Header.Get("X-Amz-Content-Sha256")
	}
	f.mu.Unlock()
	w.Header().Set("ETag", fmt.Sprintf(`"etag-%d"`, len(raw)))
	w.WriteHeader(http.StatusOK)
}

func (f *fakeS3Server) handleHead(w http.ResponseWriter, key string) {
	f.mu.Lock()
	raw, ok := f.objects[key]
	f.mu.Unlock()
	if !ok {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(raw)))
	w.Header().Set("ETag", fmt.Sprintf(`"etag-%d"`, len(raw)))
	w.Header().Set("Last-Modified", time.Now().UTC().Format(http.TimeFormat))
	w.WriteHeader(http.StatusOK)
}

func (f *fakeS3Server) handleGet(w http.ResponseWriter, key string) {
	f.mu.Lock()
	raw, ok := f.objects[key]
	f.mu.Unlock()
	if !ok {
		w.Header().Set("Content-Type", "application/xml")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`<Error><Code>NoSuchKey</Code><Message>not found</Message></Error>`))
		return
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(raw)))
	w.Header().Set("ETag", fmt.Sprintf(`"etag-%d"`, len(raw)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
}

func (f *fakeS3Server) handleDelete(w http.ResponseWriter, key string) {
	f.mu.Lock()
	delete(f.objects, key)
	f.mu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

func (f *fakeS3Server) handleListV2(w http.ResponseWriter, r *http.Request) {
	listPrefix := r.URL.Query().Get("prefix")
	token := r.URL.Query().Get("continuation-token")
	f.mu.Lock()
	var keys []string
	for k := range f.objects {
		if strings.HasPrefix(k, listPrefix) {
			keys = append(keys, k)
		}
	}
	slices.Sort(keys)
	// Force 1-item pagination so ListObjectsV2Paginator multi-page loop is exercised.
	start := 0
	if token != "" {
		if parsed, err := strconv.Atoi(token); err == nil && parsed > 0 {
			start = parsed
		}
	}
	type contentItem struct {
		Key  string `xml:"Key"`
		Size int    `xml:"Size"`
		ETag string `xml:"ETag"`
	}
	type listResp struct {
		XMLName               xml.Name      `xml:"ListBucketResult"`
		IsTruncated           bool          `xml:"IsTruncated"`
		NextContinuationToken string        `xml:"NextContinuationToken,omitempty"`
		Contents              []contentItem `xml:"Contents"`
	}
	var resp listResp
	if start < len(keys) {
		k := keys[start]
		raw := f.objects[k]
		resp.Contents = append(resp.Contents, contentItem{
			Key: k, Size: len(raw), ETag: fmt.Sprintf(`"etag-%d"`, len(raw)),
		})
		if start+1 < len(keys) {
			resp.IsTruncated = true
			resp.NextContinuationToken = strconv.Itoa(start + 1)
		}
	}
	f.mu.Unlock()
	w.Header().Set("Content-Type", "application/xml")
	_ = xml.NewEncoder(w).Encode(resp)
}

func TestS3StoreRealAWSV2ProtocolRoundTrip(t *testing.T) {
	if _, err := NewS3(S3Config{}); !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("expected ErrInvalidConfig for empty config, got %v", err)
	}
	fake := &fakeS3Server{
		bucket:  "retrom-bucket",
		objects: make(map[string][]byte),
		sha256H: make(map[string]string),
	}
	srv := httptest.NewServer(fake)
	defer srv.Close()

	store, err := NewS3(S3Config{
		Endpoint:        srv.URL,
		Region:          "auto",
		Bucket:          "retrom-bucket",
		AccessKeyID:     "test-ak",
		SecretAccessKey: "test-sk",
		ForcePathStyle:  true,
	})
	if err != nil {
		t.Fatal(err)
	}
	assertS3StoreWriteReadList(t, store, fake)
	assertS3StoreDeleteAndNotFound(t, store)
}

func assertS3StoreWriteReadList(t *testing.T, store *S3Store, fake *fakeS3Server) {
	t.Helper()
	ctx := t.Context()
	etag, err := store.PutObject(ctx, "retrom/blobs/aa/00000", bytes.NewReader([]byte("chunk-zero")), 10)
	if err != nil || etag != "etag-10" {
		t.Fatalf("put chunk 0: etag=%q err=%v", etag, err)
	}
	// Stream chunk 1 through an unseekable io.Pipe to mirror backupcrypto's streaming upload path.
	pr, pw := io.Pipe()
	go func() {
		_, writeErr := pw.Write([]byte("chunk-one!!"))
		_ = pw.CloseWithError(writeErr)
	}()
	if _, err = store.PutObject(ctx, "retrom/blobs/aa/00001", pr, 11); err != nil {
		t.Fatalf("put streaming non-seekable chunk 1: %v", err)
	}
	fake.mu.Lock()
	streamHeader := fake.sha256H["retrom/blobs/aa/00001"]
	fake.mu.Unlock()
	if streamHeader != "UNSIGNED-PAYLOAD" {
		t.Fatalf("expected UNSIGNED-PAYLOAD for non-seekable stream, got %q", streamHeader)
	}
	head, err := store.HeadObject(ctx, "retrom/blobs/aa/00000")
	if err != nil || head.Size != 10 || head.ETag != "etag-10" {
		t.Fatalf("head: %+v err=%v", head, err)
	}
	rc, size, err := store.GetObject(ctx, "retrom/blobs/aa/00001")
	if err != nil || size != 11 {
		t.Fatalf("get: size=%d err=%v", size, err)
	}
	body, _ := io.ReadAll(rc)
	_ = rc.Close()
	if string(body) != "chunk-one!!" {
		t.Fatalf("body=%q", body)
	}
	listed, err := store.ListObjects(ctx, "retrom/blobs/")
	if err != nil || len(listed) != 2 || listed[0].Key != "retrom/blobs/aa/00000" {
		t.Fatalf("list: %+v err=%v", listed, err)
	}
}

func assertS3StoreDeleteAndNotFound(t *testing.T, store *S3Store) {
	t.Helper()
	ctx := t.Context()
	if err := store.DeleteObject(ctx, "retrom/blobs/aa/00000"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := store.GetObject(ctx, "retrom/blobs/aa/00000"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound after delete, got %v", err)
	}
	if _, err := store.HeadObject(ctx, "retrom/blobs/aa/missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound on head missing, got %v", err)
	}
}

func TestS3StoreClassifiesUnreachableAndMissingBucketAsRemoteUnavailable(t *testing.T) {
	fake := &fakeS3Server{bucket: "other-bucket", objects: make(map[string][]byte)}
	srv := httptest.NewServer(fake)
	missingBucketStore, err := NewS3(S3Config{
		Endpoint: srv.URL, Region: "auto", Bucket: "wrong-bucket",
		AccessKeyID: "ak", SecretAccessKey: "sk", ForcePathStyle: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, listErr := missingBucketStore.ListObjects(t.Context(), "retrom/snapshots/"); !errors.Is(
		listErr, ErrRemoteUnavailable,
	) {
		t.Fatalf("expected ErrRemoteUnavailable for missing bucket, got %v", listErr)
	}
	// Close the server to simulate connection refused.
	srv.Close()
	if _, listErr := missingBucketStore.ListObjects(t.Context(), "retrom/snapshots/"); !errors.Is(
		listErr, ErrRemoteUnavailable,
	) {
		t.Fatalf("expected ErrRemoteUnavailable for connection refused, got %v", listErr)
	}
}
