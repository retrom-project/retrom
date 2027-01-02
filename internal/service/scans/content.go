package scans

import (
	"archive/zip"
	"context"
	"fmt"
	"io"
	"os"
	"path"
	"slices"
	"strings"

	"retrom/internal/model"
	"retrom/internal/storage"

	"github.com/bodgit/sevenzip"
	"github.com/google/uuid"
)

const maximumGameFiles = model.MaximumContentMembers

type entry struct {
	name string
	size int64
	open func() (io.ReadCloser, error)
}

// A project consists of independently bounded files, rather than one upload.
const maximumContentSize int64 = 64 * 1024 * 1024 * 1024

func (s *Service) content(ctx context.Context,
	root *os.Root,
	id string,
	files []string,
	directory model.Directory, inventory *sourceInventory) ([]model.ContentFile,
	error,
) {
	ctx = context.WithValue(ctx, contentBudgetKey{}, &contentBudget{})
	if len(files) == 0 || len(files) > 64 {
		return nil, model.ErrInvalid
	}
	result := make([]model.ContentFile, 0)
	origins := make(map[string]string)
	for _, name := range files {
		part, sources, err := s.contentFile(ctx, root, id, name, directory)
		if err != nil {
			return nil, err
		}
		result = append(result, part...)
		for key, source := range sources {
			origins[key] = source
		}
	}
	if len(result) > maximumGameFiles {
		return nil, model.ErrInvalid
	}
	result, err := s.discoverContent(ctx, root, id, result, origins, directory, inventory)
	if err != nil {
		return nil, err
	}
	if err = storage.ValidateContent(result); err != nil {
		return nil, wrap(err)
	}
	return result, nil
}

func (s *Service) contentFile(ctx context.Context, root *os.Root, id, name string,
	directory model.Directory,
) ([]model.ContentFile, map[string]string, error) {
	name = strings.TrimPrefix(name, "./")
	if name != "." && !storage.SafeRelative(name) {
		return nil, nil, model.ErrInvalid
	}
	info, err := root.Stat(name)
	if err != nil {
		return nil, nil, fmt.Errorf("source file: %w", err)
	}
	if info.IsDir() {
		files, walkErr := s.walk(ctx, root, id, name, name)
		origins := make(map[string]string, len(files))
		for _, file := range files {
			origins[file.LogicalKey] = path.Join(name, file.LogicalKey)
		}
		return files, origins, walkErr
	}
	if !info.Mode().IsRegular() {
		return nil, nil, model.ErrInvalid
	}
	ext := strings.ToLower(path.Ext(name))
	if isArchiveExtension(ext) && !s.keepArchive(directory, ext) {
		files, archiveErr := s.archive(ctx, root, id, name, ext)
		return files, nil, archiveErr
	}
	file, err := root.Open(name)
	if err != nil {
		return nil, nil, fmt.Errorf("open source game: %w", err)
	}
	defer closeFile(file)
	stored, err := s.copy(ctx, id, path.Base(name), file)
	if err != nil {
		return nil, nil, err
	}
	return []model.ContentFile{stored}, map[string]string{stored.LogicalKey: name}, nil
}

func isArchiveExtension(ext string) bool {
	return ext == ".zip" || ext == ".7z" || ext == ".love"
}

func (s *Service) keepArchive(directory model.Directory, extension string) bool {
	for _, binding := range s.Runtime.Bindings {
		if binding.CoreID != directory.DefaultCoreID || !slices.Contains(binding.PlatformIDs, directory.PlatformID) {
			continue
		}
		if slices.Contains(binding.ArchiveExtensions, strings.TrimPrefix(extension, ".")) {
			return true
		}
		for _, kind := range binding.ContentKinds {
			if kind == "ARCADE" || kind == "DOS_BUNDLE" {
				return true
			}
		}
	}
	return false
}

func (s *Service) walk(ctx context.Context, root *os.Root, id, base, current string) ([]model.ContentFile, error) {
	if strings.Count(current, "/") > 24 {
		return nil, model.ErrInvalid
	}
	entries, err := readDir(root, current)
	if err != nil {
		return nil, err
	}
	result := make([]model.ContentFile, 0)
	for _, entry := range entries {
		if entry.Type()&os.ModeSymlink != 0 {
			return nil, model.ErrInvalid
		}
		name := path.Join(current, entry.Name())
		if entry.IsDir() {
			children, walkErr := s.walk(ctx, root, id, base, name)
			if walkErr != nil {
				return nil, walkErr
			}
			result = append(result, children...)
			continue
		}
		if !entry.Type().IsRegular() {
			return nil, model.ErrInvalid
		}
		file, readErr := root.Open(name)
		if readErr != nil {
			return nil, fmt.Errorf("open project file: %w", readErr)
		}
		logical := strings.TrimPrefix(name, base+"/")
		stored, copyErr := s.copy(ctx, id, logical, file)
		closeErr := file.Close()
		if copyErr != nil {
			return nil, copyErr
		}
		if closeErr != nil {
			return nil, fmt.Errorf("close project file: %w", closeErr)
		}
		result = append(result, stored)
		if len(result) > maximumGameFiles {
			return nil, model.ErrInvalid
		}
	}
	return result, nil
}

func (s *Service) copy(ctx context.Context, id, name string, reader io.Reader) (model.ContentFile, error) {
	if !storage.SafeRelative(name) {
		return model.ContentFile{}, model.ErrInvalid
	}
	maximum, err := contentReadLimit(ctx)
	if err != nil {
		return model.ContentFile{}, err
	}
	file, err := s.Storage.StageLimit(ctx, id, reader, maximum)
	if err != nil {
		return model.ContentFile{}, wrap(err)
	}
	recordContent(ctx, file.Size)
	return model.ContentFile{
			ID:         uuid.NewString(),
			LogicalKey: name,
			Role:       "content",
			StorageKey: file.Key,
			SHA256:     file.SHA256,
			SizeBytes:  file.Size,
		},
		nil
}

func (s *Service) archive(ctx context.Context, root *os.Root, id, name, ext string) ([]model.ContentFile, error) {
	file, err := root.Open(name)
	if err != nil {
		return nil, fmt.Errorf("open archive: %w", err)
	}
	defer closeFile(file)
	info, err := file.Stat()
	if err != nil {
		return nil, fmt.Errorf("stat archive: %w", err)
	}
	return s.archiveFile(ctx, id, file, info.Size(), ext)
}

func (s *Service) archiveFile(ctx context.Context, id string, file *os.File, size int64,
	ext string,
) ([]model.ContentFile, error) {
	var entries []entry
	var err error
	if ext == ".zip" || ext == ".love" {
		entries, err = zipEntries(file, size)
	} else {
		entries, err = sevenEntries(file, size)
	}
	if err != nil {
		return nil, err
	}
	return s.extract(ctx, id, entries)
}

func (s *Service) extract(ctx context.Context, id string, entries []entry) ([]model.ContentFile, error) {
	if len(entries) == 0 || len(entries) > maximumGameFiles {
		return nil, model.ErrInvalid
	}
	seen := make(map[string]bool, len(entries))
	var total int64
	result := make([]model.ContentFile, 0, len(entries))
	for _, entry := range entries {
		if !storage.SafeRelative(entry.name) || seen[entry.name] || entry.size < 0 || entry.size > storage.MaximumFileSize {
			return nil, model.ErrInvalid
		}
		seen[entry.name] = true
		total += entry.size
		if total > maximumContentSize {
			return nil, model.ErrInvalid
		}
		reader, err := entry.open()
		if err != nil {
			return nil, fmt.Errorf("read archive member: %w", err)
		}
		file, copyErr := s.copy(ctx, id, entry.name, reader)
		closeErr := reader.Close()
		if copyErr != nil {
			return nil, copyErr
		}
		if closeErr != nil {
			return nil, fmt.Errorf("close archive member: %w", closeErr)
		}
		if file.SizeBytes != entry.size {
			return nil, model.ErrInvalid
		}
		result = append(result, file)
	}
	return result, nil
}

func zipEntries(file *os.File, size int64) ([]entry, error) {
	archive, err := zip.NewReader(file, size)
	if err != nil {
		return nil, fmt.Errorf("read ZIP: %w", err)
	}
	for _, member := range archive.File {
		if member.Flags&1 != 0 || member.Mode()&os.ModeSymlink != 0 {
			return nil, model.ErrInvalid
		}
	}
	names, err := resolveZIPMemberNames(archive.File)
	if err != nil {
		return nil, err
	}
	entries := make([]entry, 0, len(archive.File))
	for index, member := range archive.File {
		if !member.FileInfo().IsDir() {
			entries = append(entries, entry{
				name: names[index], size: int64(member.UncompressedSize64),
				open: member.Open,
			})
		}
	}
	return entries, nil
}

func sevenEntries(file *os.File, size int64) ([]entry, error) {
	archive, err := sevenzip.NewReader(file, size)
	if err != nil {
		return nil, fmt.Errorf("read 7z: %w", err)
	}
	entries := make([]entry, 0, len(archive.File))
	for _, member := range archive.File {
		if member.FileInfo().Mode()&os.ModeSymlink != 0 {
			return nil, model.ErrInvalid
		}
		if !member.FileInfo().IsDir() {
			entries = append(entries, entry{name: member.Name, size: int64(member.UncompressedSize), open: member.Open})
		}
	}
	return entries, nil
}
