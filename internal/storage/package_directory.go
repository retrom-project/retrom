package storage

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"mime"
	"path"
	"sort"

	"retrom/internal/model"
)

// ValidatePackageDirectory checks an existing immutable object's complete index without rewriting it.
func (s *Store) ValidatePackageDirectory(ctx context.Context, file model.GameFile, files []model.ContentFile) error {
	physical, err := s.Read(file.StorageKey)
	if err != nil {
		return err
	}
	defer closeFile(physical)
	info, err := physical.Stat()
	if err != nil {
		return fmt.Errorf("stat stored package: %w", err)
	}
	if !info.Mode().IsRegular() || info.Size() != file.SizeBytes {
		return model.ErrInvalid
	}
	archive, err := zip.NewReader(physical, info.Size())
	if err != nil {
		return fmt.Errorf("read stored package: %w", err)
	}
	if len(archive.File) != len(files) {
		return model.ErrInvalid
	}
	byName := make(map[string]model.ContentFile, len(files))
	for _, member := range files {
		byName[member.LogicalKey] = member
	}
	for _, entry := range archive.File {
		if err = ctx.Err(); err != nil {
			return fmt.Errorf("validate package directory: %w", err)
		}
		member, exists := byName[entry.Name]
		if !exists || !matchesStoredEntry(entry, member) {
			return model.ErrInvalid
		}
		delete(byName, entry.Name)
	}
	if len(byName) != 0 {
		return model.ErrInvalid
	}
	return nil
}

// IndexPackage scans an immutable STORE-only project_package ZIP (under managed or staging keys)
// and deterministically derives all game_file_member_tab entries (logical path, offset, size, SHA-256, MIME).
func (s *Store) IndexPackage(ctx context.Context, key string, expectedSize int64) ([]model.GameFileMember, error) {
	if expectedSize <= 0 || expectedSize > MaximumPackageSize {
		return nil, model.ErrInvalid
	}
	physical, err := s.Read(key)
	if err != nil {
		return nil, err
	}
	defer closeFile(physical)
	info, err := physical.Stat()
	if err != nil {
		return nil, fmt.Errorf("stat package for indexing: %w", err)
	}
	if !info.Mode().IsRegular() || info.Size() != expectedSize {
		return nil, model.ErrInvalid
	}
	archive, err := zip.NewReader(physical, info.Size())
	if err != nil {
		return nil, fmt.Errorf("read package for indexing: %w", err)
	}
	if len(archive.File) == 0 || len(archive.File) > MaximumMembers {
		return nil, model.ErrInvalid
	}
	members := make([]model.GameFileMember, 0, len(archive.File))
	seen := make(map[string]struct{}, len(archive.File))
	var totalBytes int64
	for _, entry := range archive.File {
		member, entryErr := indexStoredEntry(ctx, entry, info.Size(), seen, &totalBytes)
		if entryErr != nil {
			return nil, entryErr
		}
		members = append(members, member)
	}
	sort.Slice(members, func(i, j int) bool { return members[i].LogicalPath < members[j].LogicalPath })
	return members, nil
}

func indexStoredEntry(ctx context.Context, entry *zip.File, objectSize int64,
	seen map[string]struct{}, totalBytes *int64,
) (model.GameFileMember, error) {
	if err := ctx.Err(); err != nil {
		return model.GameFileMember{}, fmt.Errorf("index package member: %w", err)
	}
	if !SafeRelative(entry.Name) || entry.Method != zip.Store || entry.Flags&1 != 0 {
		return model.GameFileMember{}, model.ErrInvalid
	}
	if _, dup := seen[entry.Name]; dup || entry.UncompressedSize64 > uint64(model.MaximumMemberSize) {
		return model.GameFileMember{}, model.ErrInvalid
	}
	size := int64(entry.UncompressedSize64)
	offset, err := entry.DataOffset()
	if err != nil || offset < 0 || offset > objectSize || size > objectSize-offset {
		return model.GameFileMember{}, model.ErrInvalid
	}
	*totalBytes += size
	if *totalBytes > MaximumContentSize {
		return model.GameFileMember{}, model.ErrInvalid
	}
	digest, err := hashStoredMember(ctx, entry, size)
	if err != nil {
		return model.GameFileMember{}, err
	}
	seen[entry.Name] = struct{}{}
	media := mime.TypeByExtension(path.Ext(entry.Name))
	if media == "" {
		media = "application/octet-stream"
	}
	return model.GameFileMember{
		LogicalPath: entry.Name,
		DataOffset:  offset,
		SizeBytes:   size,
		SHA256:      digest,
		MediaType:   media,
	}, nil
}

func hashStoredMember(ctx context.Context, entry *zip.File, expectedSize int64) (string, error) {
	reader, err := entry.Open()
	if err != nil {
		return "", fmt.Errorf("open package member %s: %w", entry.Name, err)
	}
	hash := sha256.New()
	written, copyErr := io.Copy(hash, &contextReader{ctx: ctx, reader: reader})
	closeErr := reader.Close()
	if copyErr != nil {
		return "", fmt.Errorf("hash package member %s: %w", entry.Name, copyErr)
	}
	if closeErr != nil {
		return "", fmt.Errorf("verify package member %s: %w", entry.Name, closeErr)
	}
	if written != expectedSize {
		return "", model.ErrInvalid
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

func matchesStoredEntry(entry *zip.File, member model.ContentFile) bool {
	offset, err := entry.DataOffset()
	return err == nil && entry.Method == zip.Store && entry.Flags&1 == 0 && offset == member.Offset &&
		entry.UncompressedSize64 == uint64(member.SizeBytes)
}
