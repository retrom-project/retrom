package storage

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"retrom/internal/model"

	"github.com/google/uuid"
	"golang.org/x/sync/singleflight"
)

type (
	Store struct {
		root       *os.Root
		directory  string
		thumbs     singleflight.Group
		transCache singleflight.Group
		transMu    sync.RWMutex
		transMeta  map[string]File
	}
	File struct {
		Key        string
		SHA256     string
		Size       int64
		PreparedAt time.Time
	}
)

const MaximumFileSize int64 = 8 * 1024 * 1024 * 1024

var errTooLarge = errors.New("file exceeds size limit")

func Open(directory string) (*Store, error) {
	if err := os.MkdirAll(directory, 0o700); err != nil {
		return nil, fmt.Errorf("create managed directory: %w", err)
	}
	root, err := os.OpenRoot(directory)
	if err != nil {
		return nil, fmt.Errorf("open managed directory: %w", err)
	}
	absolute, err := filepath.Abs(directory)
	if err != nil {
		closeRoot(root)
		return nil, fmt.Errorf("resolve managed root: %w", err)
	}
	if err = initializeZones(root, absolute); err != nil {
		closeRoot(root)
		return nil, err
	}
	return &Store{
		root:      root,
		directory: absolute,
		transMeta: make(map[string]File),
	}, nil
}

func (s *Store) Close() error {
	if err := s.root.Close(); err != nil {
		return fmt.Errorf("close managed directory: %w", err)
	}
	return nil
}

func SafeRelative(value string) bool {
	return model.SafeContentPath(value)
}

func OwnerKey(kind, id string) (string, error) {
	if !model.OneOf(kind, "games", "saves", "bios", "runs") {
		return "", model.ErrInvalid
	}
	parsed, err := uuid.Parse(id)
	if err != nil || parsed.String() != id {
		return "", model.ErrInvalid
	}
	return kind + "/" + id, nil
}

func (s *Store) Write(ctx context.Context, kind, id string, reader io.Reader, maximum int64) (File, error) {
	owner, err := OwnerKey(kind, id)
	if err != nil {
		return File{}, fmt.Errorf("managed owner: %w", err)
	}
	if maximum < 1 || maximum > MaximumFileSize {
		return File{}, model.ErrInvalid
	}
	if err = s.root.MkdirAll(workZone+"/temporary", 0o700); err != nil {
		return File{}, fmt.Errorf("create temporary directory: %w", err)
	}
	token := uuid.NewString()
	temporary := "temporary/" + token
	key := owner + "/" + token
	prepared, err := s.prepareWrite(ctx, temporary, key, owner, reader, maximum)
	if err != nil {
		return File{}, errors.Join(err, s.Remove(temporary), s.Remove(key))
	}
	return prepared, nil
}

func (s *Store) prepareWrite(ctx context.Context, temporary, key, owner string,
	reader io.Reader, maximum int64,
) (File, error) {
	prepared, err := s.copyTemporary(ctx, temporary, reader, maximum)
	if err != nil {
		return File{}, err
	}
	if err = ctx.Err(); err != nil {
		return File{}, fmt.Errorf("prepare managed file: %w", err)
	}
	if err = s.publish(temporary, key, owner); err != nil {
		return File{}, err
	}
	prepared.Key = key
	prepared.PreparedAt = time.Now()
	return prepared, nil
}

func (s *Store) copyTemporary(ctx context.Context, key string, reader io.Reader, maximum int64) (File, error) {
	return s.copyPayload(ctx, key, reader, maximum, true)
}

func (s *Store) copyPayload(ctx context.Context, key string, reader io.Reader, maximum int64,
	durable bool,
) (File, error) {
	physical, err := resolvePath(key)
	if err != nil {
		return File{}, err
	}
	file, err := s.root.OpenFile(physical, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return File{}, diskFailure("create temporary file", err)
	}
	defer closeFile(file)
	hash := sha256.New()
	source := io.LimitReader(&contextReader{ctx: ctx, reader: reader}, maximum+1)
	copied, err := io.Copy(io.MultiWriter(file, hash), source)
	if err != nil {
		return File{}, diskFailure("write managed file", err)
	}
	if copied > maximum {
		return File{}, errTooLarge
	}
	if durable {
		if err = file.Sync(); err != nil {
			return File{}, diskFailure("sync managed file", err)
		}
	}
	return File{SHA256: hex.EncodeToString(hash.Sum(nil)), Size: copied}, nil
}

func (s *Store) publish(temporary, key, owner string) error {
	tempPath, err := resolvePath(temporary)
	if err != nil {
		return err
	}
	targetPath, err := resolvePath(key)
	if err != nil {
		return err
	}
	ownerPath, err := resolvePath(owner)
	if err != nil {
		return err
	}
	if err = s.root.MkdirAll(ownerPath, 0o700); err != nil {
		return diskFailure("create owner directory", err)
	}
	if err = s.syncDirectory(path.Dir(ownerPath)); err != nil {
		return err
	}
	if err = s.syncDirectory(path.Dir(path.Dir(ownerPath))); err != nil {
		return err
	}
	if err = s.root.Rename(tempPath, targetPath); err != nil {
		return diskFailure("publish managed file", err)
	}
	if err = s.syncDirectory(ownerPath); err != nil {
		return err
	}
	return s.syncDirectory(path.Dir(tempPath))
}

func (s *Store) syncDirectory(key string) error {
	directory, err := s.root.Open(key)
	if err != nil {
		return fmt.Errorf("open managed directory: %w", err)
	}
	defer closeFile(directory)
	if err = directory.Sync(); err != nil {
		return diskFailure("sync managed directory", err)
	}
	return nil
}

func (s *Store) Read(key string) (*os.File, error) {
	physical, err := resolvePath(key)
	if err != nil {
		return nil, err
	}
	file, err := s.root.Open(physical)
	if err != nil {
		return nil, fmt.Errorf("read managed file: %w", err)
	}
	return file, nil
}

func (s *Store) Remove(key string) error {
	physical, err := resolvePath(key)
	if err != nil {
		return err
	}
	if err = s.root.Remove(physical); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("remove managed file: %w", err)
	}
	if _, _, ok := model.ParseTranslationCacheKey(key); ok {
		s.deleteTranslationMeta(key)
	}
	return s.pruneEmptyParents(key, physical)
}

func (s *Store) pruneEmptyParents(key, physical string) error {
	if gameID, _, ok := model.ParseOriginStorageKey(key); ok {
		for _, directory := range []string{
			path.Dir(physical),
			managedZone + "/games/" + gameID + "/origins",
			managedZone + "/games/" + gameID,
		} {
			if err := s.removeEmptyDirectory(directory); err != nil {
				return err
			}
		}
		return nil
	}
	if _, _, ok := model.ParseThumbnailStorageKey(key); ok || strings.HasPrefix(key, "thumbnails/.tmp/") {
		return s.removeEmptyDirectory(path.Dir(physical))
	}
	if _, _, ok := model.ParseTranslationCacheKey(key); ok || strings.HasPrefix(key, "translations/.tmp/") {
		return s.removeEmptyDirectory(path.Dir(physical))
	}
	parts := strings.Split(key, "/")
	if len(parts) != 3 {
		return nil
	}
	owner, valid := removableOwner(parts[0], parts[1])
	if !valid {
		return nil
	}
	ownerPath, err := resolvePath(owner)
	if err != nil {
		return err
	}
	return s.removeEmptyDirectory(ownerPath)
}

func (s *Store) removeEmptyDirectory(key string) error {
	if err := s.root.Remove(key); err != nil && !errors.Is(err, os.ErrNotExist) &&
		!errors.Is(err, syscall.ENOTEMPTY) && !errors.Is(err, syscall.EEXIST) {
		return fmt.Errorf("remove empty managed owner: %w", err)
	}
	return nil
}

func removableOwner(kind, id string) (string, bool) {
	if kind == "temporary" {
		return kind + "/" + id, model.UUID(id)
	}
	owner, err := OwnerKey(kind, id)
	return owner, err == nil
}

func (s *Store) RemoveOwner(kind, id string) error {
	key, err := OwnerKey(kind, id)
	if err != nil {
		return fmt.Errorf("remove owner: %w", err)
	}
	physical, err := resolvePath(key)
	if err != nil {
		return fmt.Errorf("remove owner: %w", err)
	}
	if err = s.root.RemoveAll(physical); err != nil {
		return fmt.Errorf("remove owner files: %w", err)
	}
	return nil
}

type contextReader struct {
	ctx    context.Context
	reader io.Reader
}

func (r *contextReader) Read(buffer []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, fmt.Errorf("read cancelled: %w", err)
	}
	count, err := r.reader.Read(buffer)
	if errors.Is(err, io.EOF) {
		return count, io.EOF
	}
	if err != nil {
		return count, fmt.Errorf("read source: %w", err)
	}
	return count, nil
}

func (s *Store) Absolute(key string) (string, error) {
	physical, err := resolvePath(key)
	if err != nil {
		return "", err
	}
	return filepath.Join(s.directory, filepath.FromSlash(physical)), nil
}

func (s *Store) TemporaryPath() (string, string, error) {
	if err := s.root.MkdirAll(workZone+"/temporary", 0o700); err != nil {
		return "", "", fmt.Errorf("create resource assembly directory: %w", err)
	}
	key := "temporary/" + uuid.NewString()
	absolute, err := s.Absolute(key)
	return key, absolute, err
}
