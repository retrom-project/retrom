package providersync

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
)

type componentPackage struct {
	files   []integrityFile
	profile []byte
	own     map[string]bool
}

// readComponentPackage runs only after the entire own archive has passed its
// transport SHA. Metadata has a separate bound; other members stay streaming.
func readComponentPackage(ctx context.Context, archive string, provider ProviderRecord) (*componentPackage, error) {
	file, err := os.Open(archive)
	if err != nil {
		return nil, fmt.Errorf("open own package: %w", err)
	}
	defer func() { _ = file.Close() }()
	gz, err := gzip.NewReader(file)
	if err != nil {
		return nil, fmt.Errorf("open own package gzip: %w", err)
	}
	defer func() { _ = gz.Close() }()
	reader := tar.NewReader(contextReader{ctx: ctx, reader: gz})
	metadata, own, err := readOwnPackageMembers(reader)
	if err != nil {
		return nil, err
	}
	return authenticateComponentPackage(metadata, own, provider)
}

func readOwnPackageMembers(reader *tar.Reader) (map[string][]byte, map[string]bool, error) {
	own := map[string]bool{}
	metadata := map[string][]byte{}
	for {
		header, nextErr := reader.Next()
		if errors.Is(nextErr, io.EOF) {
			break
		}
		if nextErr != nil {
			return nil, nil, fmt.Errorf("read own package: %w", nextErr)
		}
		name, regular, err := ownPackageMemberName(header)
		if err != nil {
			return nil, nil, err
		}
		if !regular {
			continue
		}
		if own[name] {
			return nil, nil, fmt.Errorf("duplicate own package member: %w", ErrArtifactInvalid)
		}
		own[name] = true
		if name != "integrity.json" && name != "component-profiles.json" {
			continue
		}
		if header.Size <= 0 || header.Size > maxComponentMetadata {
			return nil, nil, ErrArtifactInvalid
		}
		raw, readErr := io.ReadAll(io.LimitReader(reader, header.Size+1))
		if readErr != nil || int64(len(raw)) != header.Size {
			return nil, nil, ErrArtifactInvalid
		}
		metadata[name] = raw
	}
	return metadata, own, nil
}

func ownPackageMemberName(header *tar.Header) (string, bool, error) {
	name := header.Name
	for strings.HasPrefix(name, "./") {
		name = strings.TrimPrefix(name, "./")
	}
	if header.Typeflag == tar.TypeDir {
		name = strings.TrimSuffix(name, "/")
		if name == "" || name == "." {
			return name, false, nil
		}
		if !distributionPath(name) {
			return "", false, ErrArtifactInvalid
		}
		return name, false, nil
	}
	if !distributionPath(name) || header.Typeflag != tar.TypeReg {
		return "", false, fmt.Errorf("unsafe own package member: %w", ErrArtifactInvalid)
	}
	return name, true, nil
}

func authenticateComponentPackage(metadata map[string][]byte, own map[string]bool,
	provider ProviderRecord,
) (*componentPackage, error) {
	raw, profile := metadata["integrity.json"], metadata["component-profiles.json"]
	var integrity struct {
		SchemaVersion int             `json:"schemaVersion"`
		Files         []integrityFile `json:"files"`
	}
	if digest(raw) != provider.BundleSHA256 || strictDecode(raw, &integrity) != nil || integrity.SchemaVersion != 1 ||
		int64(len(integrity.Files))+1 != provider.FileCount || len(profile) == 0 {
		return nil, ErrBundleInvalid
	}
	expected, err := componentIntegrityProfile(integrity.Files, int64(len(raw)), provider.UnpackedSizeBytes)
	if err != nil || digest(profile) != expected.SHA256 || int64(len(profile)) != expected.SizeBytes {
		return nil, ErrBundleInvalid
	}
	integrity.Files = append(integrity.Files, integrityFile{
		Path: "integrity.json", SHA256: provider.BundleSHA256,
		SizeBytes: int64(len(raw)), MediaType: mediaType("integrity.json"),
	})
	return &componentPackage{files: integrity.Files, profile: profile, own: own}, nil
}

func componentIntegrityProfile(files []integrityFile, total, unpacked int64) (integrityFile, error) {
	seen := map[string]bool{"integrity.json": true}
	var profile integrityFile
	for _, file := range files {
		if !distributionPath(file.Path) || seen[file.Path] || !lowerDigest.MatchString(file.SHA256) ||
			file.SizeBytes < 0 || file.SizeBytes > unpacked-total || file.MediaType != mediaType(file.Path) {
			return profile, ErrBundleInvalid
		}
		seen[file.Path] = true
		total += file.SizeBytes
		if file.Path == "component-profiles.json" {
			profile = file
		}
	}
	if profile.Path == "" || total != unpacked {
		return profile, ErrBundleInvalid
	}
	return profile, nil
}
