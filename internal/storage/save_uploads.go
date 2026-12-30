package storage

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"retrom/internal/model"
)

// SaveUploads owns chunked save payload staging below <data>/work/save-uploads/<id>/.
type SaveUploads struct {
	directory string
}

const (
	saveUploadManifest = "manifest.json"
	saveUploadPart     = "payload.part"
)

type saveUploadManifestData struct {
	SizeBytes int64 `json:"sizeBytes"`
}

func OpenSaveUploads(directory string) (SaveUploads, error) {
	absolute, err := filepath.Abs(directory)
	if err != nil {
		return SaveUploads{}, fmt.Errorf("resolve save upload directory: %w", err)
	}
	if err = os.MkdirAll(absolute, 0o700); err != nil {
		return SaveUploads{}, fmt.Errorf("create save upload directory: %w", err)
	}
	return SaveUploads{directory: absolute}, nil
}

// Create initializes a staged save upload directory with its declared total byte size.
func (u SaveUploads) Create(id string, sizeBytes int64) error {
	if err := validUploadID(id); err != nil {
		return err
	}
	if sizeBytes < 1 || sizeBytes > model.SaveMaximumPayloadBytes {
		return model.ErrInvalid
	}
	dir := filepath.Join(u.directory, id)
	if err := os.Mkdir(dir, 0o700); err != nil {
		return fmt.Errorf("create save upload: %w", err)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return fmt.Errorf("open save upload: %w", err)
	}
	defer closeRoot(root)
	manifest, err := json.Marshal(saveUploadManifestData{SizeBytes: sizeBytes})
	if err != nil {
		return fmt.Errorf("encode save upload manifest: %w", err)
	}
	return writeSynced(root, saveUploadManifest, manifest)
}

// Stat returns the declared size and received byte count of a staged save upload.
func (u SaveUploads) Stat(id string) (int64, int64, error) {
	root, err := u.open(id)
	if err != nil {
		return 0, 0, err
	}
	defer closeRoot(root)
	return statSaveUpload(root)
}

// Append writes one chunk at offset; partial/oversized/empty chunks roll back to offset.
func (u SaveUploads) Append(id string, offset int64, reader io.Reader) (model.UploadProgress, error) {
	root, err := u.open(id)
	if err != nil {
		return model.UploadProgress{}, err
	}
	defer closeRoot(root)
	sizeBytes, received, err := statSaveUpload(root)
	if err != nil {
		return model.UploadProgress{}, err
	}
	if offset != received || received == sizeBytes {
		return model.UploadProgress{ReceivedBytes: received, Completed: received == sizeBytes}, model.ErrUploadOffset
	}
	target, err := root.OpenFile(saveUploadPart, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o600)
	if err != nil {
		return model.UploadProgress{}, fmt.Errorf("open save upload part: %w", err)
	}
	defer closeFile(target)
	written, err := io.Copy(target, io.LimitReader(reader, sizeBytes-received+1))
	if err != nil {
		return model.UploadProgress{ReceivedBytes: offset},
			errors.Join(fmt.Errorf("write save upload part: %w", err), target.Truncate(offset))
	}
	if written == 0 || received+written > sizeBytes {
		return model.UploadProgress{ReceivedBytes: offset},
			errors.Join(model.ErrInvalid, target.Truncate(offset))
	}
	received += written
	if err = target.Sync(); err != nil {
		return model.UploadProgress{ReceivedBytes: received}, fmt.Errorf("sync save upload part: %w", err)
	}
	return model.UploadProgress{ReceivedBytes: received, Completed: received == sizeBytes}, nil
}

// OpenPayload opens a completed staged save payload for read-only commit publication.
func (u SaveUploads) OpenPayload(id string) (*os.File, int64, error) {
	root, err := u.open(id)
	if err != nil {
		return nil, 0, err
	}
	defer closeRoot(root)
	sizeBytes, received, err := statSaveUpload(root)
	if err != nil {
		return nil, 0, err
	}
	if received != sizeBytes {
		return nil, 0, model.ErrInvalid
	}
	file, err := root.Open(saveUploadPart)
	if err != nil {
		return nil, 0, fmt.Errorf("open staged save payload: %w", err)
	}
	return file, sizeBytes, nil
}

// Remove deletes a staged save upload directory and its partial bytes.
func (u SaveUploads) Remove(id string) error {
	if err := validUploadID(id); err != nil {
		return err
	}
	if err := os.RemoveAll(filepath.Join(u.directory, id)); err != nil {
		return fmt.Errorf("remove save upload: %w", err)
	}
	return nil
}

// IDs lists staged save upload IDs mapped to their latest modification timestamp.
func (u SaveUploads) IDs() (map[string]time.Time, error) {
	if u.directory == "" {
		return map[string]time.Time{}, nil
	}
	entries, err := os.ReadDir(u.directory)
	if err != nil {
		return nil, fmt.Errorf("list save uploads: %w", err)
	}
	result := make(map[string]time.Time, len(entries))
	for _, entry := range entries {
		if validUploadID(entry.Name()) != nil || !entry.IsDir() {
			continue
		}
		changed, ok, modErr := u.latestModTime(entry)
		if modErr != nil {
			return nil, modErr
		}
		if ok {
			result[entry.Name()] = changed
		}
	}
	return result, nil
}

func (u SaveUploads) latestModTime(entry os.DirEntry) (time.Time, bool, error) {
	info, err := entry.Info()
	if errors.Is(err, os.ErrNotExist) {
		return time.Time{}, false, nil
	}
	if err != nil {
		return time.Time{}, false, fmt.Errorf("inspect save upload: %w", err)
	}
	changed := info.ModTime()
	if partInfo, partErr := os.Stat(filepath.Join(u.directory, entry.Name(), saveUploadPart)); partErr == nil {
		if partInfo.ModTime().After(changed) {
			changed = partInfo.ModTime()
		}
	}
	return changed, true, nil
}

// FreeBytes reports the space available on the save upload staging filesystem.
func (u SaveUploads) FreeBytes() (int64, error) {
	var status syscall.Statfs_t
	if err := syscall.Statfs(u.directory, &status); err != nil {
		return 0, fmt.Errorf("read save upload filesystem: %w", err)
	}
	return int64(status.Bavail) * status.Bsize, nil
}

func (u SaveUploads) open(id string) (*os.Root, error) {
	if err := validUploadID(id); err != nil {
		return nil, err
	}
	if u.directory == "" {
		return nil, model.ErrNotFound
	}
	root, err := os.OpenRoot(filepath.Join(u.directory, id))
	if errors.Is(err, os.ErrNotExist) {
		return nil, model.ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("open save upload: %w", err)
	}
	return root, nil
}

func statSaveUpload(root *os.Root) (int64, int64, error) {
	data, err := root.ReadFile(saveUploadManifest)
	if err != nil {
		return 0, 0, fmt.Errorf("read save upload manifest: %w", err)
	}
	var manifest saveUploadManifestData
	if err = json.Unmarshal(data, &manifest); err != nil {
		return 0, 0, fmt.Errorf("decode save upload manifest: %w", err)
	}
	info, err := root.Stat(saveUploadPart)
	if errors.Is(err, os.ErrNotExist) {
		return manifest.SizeBytes, 0, nil
	}
	if err != nil {
		return 0, 0, fmt.Errorf("stat save upload part: %w", err)
	}
	return manifest.SizeBytes, info.Size(), nil
}
