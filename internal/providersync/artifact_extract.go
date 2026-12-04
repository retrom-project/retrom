package providersync

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/bodgit/sevenzip"
)

type artifactSelection struct {
	ctx     context.Context
	root    string
	members map[string]DistributionFile
	found   map[string]bool
}

func extractArtifact(ctx context.Context, archive, target string, plan artifactPlan) error {
	if err := os.MkdirAll(filepath.Join(target, "files"), 0o755); err != nil {
		return fmt.Errorf("create artifact member directory: %w", err)
	}
	selection := &artifactSelection{
		ctx: ctx, root: target, members: map[string]DistributionFile{},
		found: map[string]bool{},
	}
	for _, file := range plan.files {
		if file.Member == nil {
			if err := linkOrCopy(archive, filepath.Join(target, "files", file.SHA256)); err != nil {
				return err
			}
		} else {
			selection.members[*file.Member] = file
		}
	}
	if len(selection.members) > 0 {
		var err error
		switch plan.artifact.Format {
		case "tar.gz":
			err = selection.tar(archive)
		case "zip":
			err = selection.zip(archive)
		case "7z":
			err = selection.sevenZip(archive)
		case "raw":
			err = ErrArtifactInvalid
		default:
			err = ErrInputsInvalid
		}
		if err != nil {
			return err
		}
	}
	if len(selection.found) != len(selection.members) {
		return fmt.Errorf("missing archive members: %w", ErrArtifactInvalid)
	}
	return nil
}

func (s *artifactSelection) member(name string, size int64, regular, directory bool,
	open func() (io.ReadCloser, error),
) error {
	if err := s.ctx.Err(); err != nil {
		return fmt.Errorf("extract artifact: %w", err)
	}
	for strings.HasPrefix(name, "./") {
		name = strings.TrimPrefix(name, "./")
	}
	if directory {
		name = strings.TrimSuffix(name, "/")
		if name == "" || name == "." {
			return nil
		}
	}
	if !distributionPath(name) || !regular && !directory {
		return fmt.Errorf("unsafe archive member: %w", ErrArtifactInvalid)
	}
	expected, selected := s.members[name]
	if !selected {
		return nil
	}
	if directory || s.found[name] || expected.SizeBytes != size {
		return ErrArtifactInvalid
	}
	reader, err := open()
	if err != nil {
		return fmt.Errorf("open artifact member: %w", err)
	}
	writeErr := s.writeMember(reader, expected)
	closeErr := reader.Close()
	if err = errors.Join(writeErr, closeErr); err != nil {
		return err
	}
	s.found[name] = true
	return nil
}

func (s *artifactSelection) writeMember(reader io.Reader, expected DistributionFile) error {
	target := filepath.Join(s.root, "files", expected.SHA256)
	var output *os.File
	var err error
	writer := io.Discard
	if !exists(target) {
		output, err = os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
		if err != nil {
			return fmt.Errorf("create artifact member: %w", err)
		}
		writer = output
	}
	hash := sha256.New()
	bounded := io.LimitReader(contextReader{s.ctx, reader}, expected.SizeBytes+1)
	written, copyErr := io.Copy(io.MultiWriter(writer, hash), bounded)
	if output != nil {
		err = errors.Join(output.Sync(), output.Close())
	}
	if err = errors.Join(copyErr, err); err != nil {
		return fmt.Errorf("write artifact member: %w", err)
	}
	if written != expected.SizeBytes || hex.EncodeToString(hash.Sum(nil)) != expected.SHA256 {
		return ErrArtifactInvalid
	}
	return nil
}

type contextReader struct {
	ctx    context.Context
	reader io.Reader
}

func (r contextReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, fmt.Errorf("read artifact: %w", err)
	}
	n, err := r.reader.Read(p)
	if errors.Is(err, io.EOF) {
		return n, io.EOF
	}
	if err != nil {
		return n, fmt.Errorf("read artifact stream: %w", err)
	}
	return n, nil
}

func (s *artifactSelection) tar(archive string) error {
	file, err := os.Open(archive)
	if err != nil {
		return fmt.Errorf("open tar artifact: %w", err)
	}
	defer func() { _ = file.Close() }()
	compressed, err := gzip.NewReader(file)
	if err != nil {
		return fmt.Errorf("open gzip artifact: %w", err)
	}
	defer func() { _ = compressed.Close() }()
	reader := tar.NewReader(contextReader{s.ctx, compressed})
	for {
		header, nextErr := reader.Next()
		if errors.Is(nextErr, io.EOF) {
			break
		}
		if nextErr != nil {
			return fmt.Errorf("read tar artifact: %w", nextErr)
		}
		regular := header.Typeflag == tar.TypeReg || header.Typeflag == 0
		open := func() (io.ReadCloser, error) { return io.NopCloser(reader), nil }
		if err = s.member(header.Name, header.Size, regular, header.Typeflag == tar.TypeDir, open); err != nil {
			return err
		}
	}
	if _, err = io.Copy(io.Discard, contextReader{s.ctx, compressed}); err != nil {
		return fmt.Errorf("finish gzip artifact: %w", err)
	}
	return nil
}

func (s *artifactSelection) zip(archive string) error {
	reader, err := zip.OpenReader(archive)
	if err != nil {
		return fmt.Errorf("open zip artifact: %w", err)
	}
	defer func() { _ = reader.Close() }()
	for _, file := range reader.File {
		if file.UncompressedSize64 > 1<<63-1 {
			return ErrArtifactInvalid
		}
		if err = s.member(file.Name, int64(file.UncompressedSize64),
			file.Mode().IsRegular(), file.Mode().IsDir(), file.Open); err != nil {
			return err
		}
	}
	return nil
}

func (s *artifactSelection) sevenZip(archive string) error {
	reader, err := sevenzip.OpenReader(archive)
	if err != nil {
		return fmt.Errorf("open 7z artifact: %w", err)
	}
	defer func() { _ = reader.Close() }()
	for _, file := range reader.File {
		if file.UncompressedSize > 1<<63-1 {
			return ErrArtifactInvalid
		}
		if err = s.member(file.Name, int64(file.UncompressedSize),
			file.Mode().IsRegular(), file.Mode().IsDir(), file.Open); err != nil {
			return err
		}
	}
	return nil
}
