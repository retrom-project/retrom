package remotestore

import (
	"bytes"
	"errors"
	"io"
	"testing"
)

func TestMemoryStoreCRUDAndList(t *testing.T) {
	store := NewMemory()
	ctx := t.Context()

	etag, err := store.PutObject(ctx, "retrom/blobs/aa/1", bytes.NewReader([]byte("hello")), 5)
	if err != nil || etag == "" {
		t.Fatalf("put: etag=%q err=%v", etag, err)
	}
	if _, err = store.PutObject(ctx, "retrom/blobs/aa/2", bytes.NewReader([]byte("world!")), 6); err != nil {
		t.Fatal(err)
	}
	info, err := store.HeadObject(ctx, "retrom/blobs/aa/1")
	if err != nil || info.Size != 5 || info.ETag != etag {
		t.Fatalf("head: %+v err=%v", info, err)
	}
	rc, size, err := store.GetObject(ctx, "retrom/blobs/aa/1")
	if err != nil || size != 5 {
		t.Fatalf("get: size=%d err=%v", size, err)
	}
	body, _ := io.ReadAll(rc)
	_ = rc.Close()
	if string(body) != "hello" {
		t.Fatalf("body=%q", body)
	}
	listed, err := store.ListObjects(ctx, "retrom/blobs/")
	if err != nil || len(listed) != 2 || listed[0].Key != "retrom/blobs/aa/1" {
		t.Fatalf("list: %+v err=%v", listed, err)
	}
	if err = store.DeleteObject(ctx, "retrom/blobs/aa/1"); err != nil {
		t.Fatal(err)
	}
	if _, _, err = store.GetObject(ctx, "retrom/blobs/aa/1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound after delete, got %v", err)
	}
}
