package remotestore

import (
	"context"
	"errors"
	"io"
	"time"
)

var (
	ErrNotFound          = errors.New("remote object not found")
	ErrInvalidConfig     = errors.New("invalid remote store configuration")
	ErrSizeMismatch      = errors.New("remote object size mismatch")
	ErrRemoteUnavailable = errors.New("remote object store unavailable")
)

type ObjectInfo struct {
	Key          string
	Size         int64
	ETag         string
	LastModified time.Time
}

// Store is the narrow object-storage boundary used by S3 backup and restore.
type Store interface {
	PutObject(ctx context.Context, key string, body io.Reader, size int64) (string, error)
	GetObject(ctx context.Context, key string) (io.ReadCloser, int64, error)
	HeadObject(ctx context.Context, key string) (ObjectInfo, error)
	DeleteObject(ctx context.Context, key string) error
	ListObjects(ctx context.Context, prefix string) ([]ObjectInfo, error)
}
