package storage

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"time"
)

type (
	Entry struct {
		Key        string
		ModifiedAt time.Time
	}
	directoryCursor struct {
		key                 string
		file                *os.File
		temporaryModifiedAt time.Time
	}
)

// Scanner retains directory offsets between bounded cleanup batches.
type Scanner struct {
	store   *Store
	pending []string
	stack   []directoryCursor
}

func (s *Store) Scanner() *Scanner {
	return &Scanner{
		store: s,
		pending: []string{
			managedZone + "/games",
			managedZone + "/saves",
			managedZone + "/bios",
			workZone + "/runs",
			cacheZone + "/thumbnails",
			cacheZone + "/translations",
			workZone + "/temporary",
		},
	}
}

func (s *Scanner) Close() {
	for _, cursor := range s.stack {
		closeFile(cursor.file)
	}
	s.stack = nil
}

func (s *Scanner) Next(maximum int) ([]Entry, bool, error) {
	result := make([]Entry, 0, maximum)
	for processed := 0; processed < maximum; processed++ {
		if len(s.stack) == 0 {
			if len(s.pending) == 0 {
				return result, true, nil
			}
			key := s.pending[0]
			s.pending = s.pending[1:]
			if err := s.open(key); err != nil {
				return nil, false, err
			}
			continue
		}
		current := s.stack[len(s.stack)-1]
		entries, err := current.file.ReadDir(1)
		if errors.Is(err, io.EOF) || errors.Is(err, os.ErrNotExist) {
			closeFile(current.file)
			s.stack = s.stack[:len(s.stack)-1]
			continue
		}
		if err != nil {
			return nil, false, fmt.Errorf("read managed cleanup directory: %w", err)
		}
		if len(entries) == 0 {
			continue
		}
		value, err := s.entry(current.key, entries[0])
		if err != nil {
			return nil, false, err
		}
		if value.Key != "" {
			result = append(result, value)
		}
	}
	return result, false, nil
}

func (s *Scanner) open(key string) error {
	file, err := s.store.root.Open(key)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("open managed cleanup directory: %w", err)
	}
	var temporaryModifiedAt time.Time
	if len(s.stack) > 0 {
		temporaryModifiedAt = s.stack[len(s.stack)-1].temporaryModifiedAt
	}
	if path.Dir(key) == workZone+"/temporary" {
		info, statErr := file.Stat()
		if statErr != nil {
			closeFile(file)
			return fmt.Errorf("stat temporary cleanup directory: %w", statErr)
		}
		temporaryModifiedAt = info.ModTime()
	}
	s.stack = append(s.stack, directoryCursor{key: key, file: file, temporaryModifiedAt: temporaryModifiedAt})
	return nil
}

func (s *Scanner) entry(directory string, entry os.DirEntry) (Entry, error) {
	if entry.Type()&os.ModeSymlink != 0 {
		return Entry{}, nil
	}
	key := path.Join(directory, entry.Name())
	if entry.IsDir() {
		if len(s.stack) < 32 {
			if err := s.open(key); err != nil {
				return Entry{}, err
			}
		}
		return Entry{}, nil
	}
	info, err := entry.Info()
	if errors.Is(err, os.ErrNotExist) {
		return Entry{}, nil
	}
	if err != nil {
		return Entry{}, fmt.Errorf("stat managed cleanup entry: %w", err)
	}
	if !info.Mode().IsRegular() {
		return Entry{}, nil
	}
	modifiedAt := info.ModTime()
	// A new staging tree may link old immutable inodes. Its lifetime starts with the tree,
	// without touching the source inode or copying the source bytes.
	if staged := s.stack[len(s.stack)-1].temporaryModifiedAt; staged.After(modifiedAt) {
		modifiedAt = staged
	}
	logical, ok := logicalFromPhysical(key)
	if !ok {
		return Entry{}, nil
	}
	return Entry{Key: logical, ModifiedAt: modifiedAt}, nil
}
