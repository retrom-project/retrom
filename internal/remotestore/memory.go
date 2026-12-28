package remotestore

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"slices"
	"strings"
	"sync"
	"time"
)

type memoryObject struct {
	data         []byte
	etag         string
	lastModified time.Time
}

// MemoryStore is an in-memory Store implementation for deterministic unit and integration tests.
type MemoryStore struct {
	mu      sync.RWMutex
	objects map[string]memoryObject
	PutHook func(key string) error
	GetHook func(key string) error
}

func NewMemory() *MemoryStore {
	return &MemoryStore{objects: make(map[string]memoryObject)}
}

func (m *MemoryStore) PutObject(ctx context.Context, key string, body io.Reader, size int64) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", fmt.Errorf("memory put cancelled: %w", err)
	}
	if m.PutHook != nil {
		if err := m.PutHook(key); err != nil {
			return "", err
		}
	}
	raw, err := io.ReadAll(body)
	if err != nil {
		return "", fmt.Errorf("memory put read: %w", err)
	}
	if size >= 0 && int64(len(raw)) != size {
		return "", fmt.Errorf("memory put %s expected %d got %d: %w", key, size, len(raw), ErrSizeMismatch)
	}
	sum := sha256.Sum256(raw)
	etag := hex.EncodeToString(sum[:16])
	m.mu.Lock()
	m.objects[key] = memoryObject{data: raw, etag: etag, lastModified: time.Now().UTC()}
	m.mu.Unlock()
	return etag, nil
}

func (m *MemoryStore) GetObject(ctx context.Context, key string) (io.ReadCloser, int64, error) {
	if err := ctx.Err(); err != nil {
		return nil, 0, fmt.Errorf("memory get cancelled: %w", err)
	}
	if m.GetHook != nil {
		if err := m.GetHook(key); err != nil {
			return nil, 0, err
		}
	}
	m.mu.RLock()
	obj, ok := m.objects[key]
	m.mu.RUnlock()
	if !ok {
		return nil, 0, fmt.Errorf("memory get %s: %w", key, ErrNotFound)
	}
	copied := append([]byte(nil), obj.data...)
	return io.NopCloser(bytes.NewReader(copied)), int64(len(copied)), nil
}

func (m *MemoryStore) HeadObject(ctx context.Context, key string) (ObjectInfo, error) {
	if err := ctx.Err(); err != nil {
		return ObjectInfo{}, fmt.Errorf("memory head cancelled: %w", err)
	}
	m.mu.RLock()
	obj, ok := m.objects[key]
	m.mu.RUnlock()
	if !ok {
		return ObjectInfo{}, fmt.Errorf("memory head %s: %w", key, ErrNotFound)
	}
	return ObjectInfo{
		Key:          key,
		Size:         int64(len(obj.data)),
		ETag:         obj.etag,
		LastModified: obj.lastModified,
	}, nil
}

func (m *MemoryStore) DeleteObject(ctx context.Context, key string) error {
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("memory delete cancelled: %w", err)
	}
	m.mu.Lock()
	delete(m.objects, key)
	m.mu.Unlock()
	return nil
}

func (m *MemoryStore) ListObjects(ctx context.Context, prefix string) ([]ObjectInfo, error) {
	if err := ctx.Err(); err != nil {
		return nil, fmt.Errorf("memory list cancelled: %w", err)
	}
	m.mu.RLock()
	items := make([]ObjectInfo, 0)
	for key, obj := range m.objects {
		if strings.HasPrefix(key, prefix) {
			items = append(items, ObjectInfo{
				Key:          key,
				Size:         int64(len(obj.data)),
				ETag:         obj.etag,
				LastModified: obj.lastModified,
			})
		}
	}
	m.mu.RUnlock()
	slices.SortFunc(items, func(a, b ObjectInfo) int { return strings.Compare(a.Key, b.Key) })
	return items, nil
}

// Corrupt flips one byte of a stored object for testing tamper detection.
func (m *MemoryStore) Corrupt(key string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	obj, ok := m.objects[key]
	if !ok || len(obj.data) == 0 {
		return false
	}
	copied := append([]byte(nil), obj.data...)
	copied[len(copied)-1] ^= 0xff
	obj.data = copied
	m.objects[key] = obj
	return true
}

// Count returns total stored objects.
func (m *MemoryStore) Count() int {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return len(m.objects)
}
