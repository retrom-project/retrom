package providersync

import (
	"context"
	"crypto/sha512"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// ErrArtifactInvalid reports an artifact or selected member with unexpected bytes.
var ErrArtifactInvalid = errors.New("PROVIDER_ARTIFACT_INVALID")

type memberIdentity struct {
	Member    *string `json:"member"`
	SHA256    string  `json:"sha256"`
	SizeBytes int64   `json:"sizeBytes"`
}

func memberKey(member *string) string {
	if member == nil {
		return "raw"
	}
	return "member:" + *member
}

func artifactComplete(cache string, plan artifactPlan, full bool) bool {
	root := filepath.Join(cache, plan.artifact.SHA256)
	archive := filepath.Join(root, "archive")
	if len(plan.files) == 0 {
		return regularIdentity(archive, plan.artifact.SizeBytes, plan.artifact.SHA256, full)
	}
	if !regularIdentity(archive, plan.artifact.SizeBytes, plan.artifact.SHA256, full) &&
		!fileSeeded(root, plan.artifact.SHA256) {
		return false
	}
	var identities []memberIdentity
	raw, err := os.ReadFile(filepath.Join(root, "members.json"))
	if err != nil || json.Unmarshal(raw, &identities) != nil {
		return false
	}
	members := map[string]memberIdentity{}
	for _, file := range identities {
		members[memberKey(file.Member)] = file
	}
	for _, file := range plan.files {
		identity := members[memberKey(file.Member)]
		member := filepath.Join(root, "files", file.SHA256)
		if identity.SHA256 != file.SHA256 || identity.SizeBytes != file.SizeBytes ||
			!regularIdentity(member, file.SizeBytes, file.SHA256, full) {
			return false
		}
	}
	return true
}

func regularIdentity(path string, size int64, hash string, full bool) bool {
	info, err := os.Lstat(path)
	return err == nil && info.Mode().IsRegular() && info.Size() == size && (!full || hashFile(path) == hash)
}

func (s *syncer) ensureArtifact(ctx context.Context, plan artifactPlan) error {
	if artifactComplete(s.cache, plan, true) {
		return nil
	}
	destination := filepath.Join(s.cache, plan.artifact.SHA256)
	expanding := s.noteIncompleteArtifact(destination, plan)
	staging, err := os.MkdirTemp(s.cache, ".artifact-")
	if err != nil {
		return fmt.Errorf("create artifact staging: %w", err)
	}
	defer func() { _ = os.RemoveAll(staging) }()
	archive := filepath.Join(staging, "archive")
	seeded, err := s.seedArtifact(plan, archive)
	if err != nil {
		return err
	}
	if !seeded {
		copied, seedErr := s.seedSelectedArtifactFiles(plan, staging)
		if seedErr != nil {
			return seedErr
		}
		if copied {
			s.result.SeededArtifacts++
			return s.publishSeededArtifact(staging, destination, plan)
		}
	}
	if !seeded {
		if err = s.fetchArtifact(ctx, plan.artifact, archive); err != nil {
			return err
		}
		s.result.DownloadedArtifacts++
		s.result.DownloadedBytes += plan.artifact.SizeBytes
	} else {
		s.noteSeededArtifact(expanding)
	}
	if err = verifyNPMIntegrity(plan.artifact, archive); err != nil {
		return err
	}
	if err = extractArtifact(ctx, archive, staging, plan); err != nil {
		return err
	}
	if err = mergeArtifactMembers(destination, staging, plan); err != nil {
		return err
	}
	if err = syncDirectory(staging); err != nil {
		return err
	}
	if err = publishDirectory(staging, destination); err != nil {
		return err
	}
	s.logger.Info("Provider artifact ready", "artifact", plan.artifact.ID, "downloaded", !seeded,
		"sizeBytes", plan.artifact.SizeBytes)
	return syncDirectory(s.cache)
}

// A complete archive can acquire additional selections, including the initial
// own-package bootstrap. Only a healthy existing index is a normal expansion;
// damaged records or cached bytes still count as repairs.
func (s *syncer) noteIncompleteArtifact(root string, plan artifactPlan) bool {
	if !exists(root) {
		return false
	}
	artifact := plan.artifact
	expanding := regularIdentity(filepath.Join(root, "archive"), artifact.SizeBytes, artifact.SHA256, true) &&
		cachedMemberIndexHealthy(root, plan)
	if !expanding {
		s.result.RepairedArtifacts++
	}
	return expanding
}

func cachedMemberIndexHealthy(root string, plan artifactPlan) bool {
	raw, err := os.ReadFile(filepath.Join(root, "members.json"))
	var members []memberIdentity
	if err != nil || strictDecode(raw, &members) != nil || members == nil {
		return false
	}
	expected := map[string]DistributionFile{}
	for _, file := range plan.files {
		expected[memberKey(file.Member)] = file
	}
	seen, files := map[string]bool{}, map[string]bool{}
	for _, member := range members {
		key := memberKey(member.Member)
		if !member.valid(plan.artifact) || seen[key] || !member.matchesSelection(expected[key]) {
			return false
		}
		if !regularIdentity(filepath.Join(root, "files", member.SHA256), member.SizeBytes, member.SHA256, true) {
			return false
		}
		seen[key], files[member.SHA256] = true, true
	}
	return cachedMemberFilesMatch(root, files)
}

func (member memberIdentity) valid(artifact Artifact) bool {
	if !lowerDigest.MatchString(member.SHA256) || member.SizeBytes < 0 || member.SizeBytes > maxDistributionInteger {
		return false
	}
	if member.Member == nil {
		return artifact.Format == "raw" && member.SHA256 == artifact.SHA256 && member.SizeBytes == artifact.SizeBytes
	}
	return artifact.Format != "raw" && distributionPath(*member.Member)
}

func (member memberIdentity) matchesSelection(expected DistributionFile) bool {
	return expected.SHA256 == "" || member.SHA256 == expected.SHA256 && member.SizeBytes == expected.SizeBytes
}

func cachedMemberFilesMatch(root string, files map[string]bool) bool {
	entries, err := os.ReadDir(filepath.Join(root, "files"))
	if err != nil || len(entries) != len(files) {
		return false
	}
	for _, entry := range entries {
		if !entry.Type().IsRegular() || !files[entry.Name()] {
			return false
		}
	}
	return true
}

func (s *syncer) noteSeededArtifact(expanding bool) {
	if !expanding {
		s.result.SeededArtifacts++
	}
}

func (s *syncer) seedSelectedArtifactFiles(plan artifactPlan, staging string) (bool, error) {
	if len(plan.files) == 0 {
		return false, nil
	}
	return s.seedArtifactFiles(plan, staging)
}

func (s *syncer) seedArtifact(plan artifactPlan, target string) (bool, error) {
	candidates := make([]string, 0, 1+3*len(s.options.Seeds))
	candidates = append(candidates, filepath.Join(s.cache, plan.artifact.SHA256, "archive"))
	for _, seed := range s.options.Seeds {
		candidates = append(candidates, filepath.Join(seed, plan.artifact.SHA256, "archive"),
			filepath.Join(seed, "artifacts", plan.artifact.SHA256, "archive"), filepath.Join(seed, plan.artifact.SHA256))
	}
	for _, source := range candidates {
		if regularIdentity(source, plan.artifact.SizeBytes, plan.artifact.SHA256, true) {
			return true, linkOrCopy(source, target)
		}
	}
	return false, nil
}

func (s *syncer) fetchArtifact(ctx context.Context, artifact Artifact, target string) error {
	source, asset, err := s.artifactTransport(artifact)
	if err != nil {
		return err
	}
	output, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return fmt.Errorf("create artifact archive: %w", err)
	}
	fetchErr := fetchVerified(ctx, source, asset, output)
	syncErr := output.Sync()
	closeErr := output.Close()
	if err = errors.Join(fetchErr, syncErr, closeErr); err != nil {
		return fmt.Errorf("download artifact %s: %w", artifact.ID, err)
	}
	return nil
}

func (s *syncer) artifactTransport(artifact Artifact) (Source, Asset, error) {
	name := artifact.SHA256
	location := s.options.Source
	if location == "" {
		origin, err := artifact.URL(s.inputs.Release)
		if err != nil {
			return nil, Asset{}, err
		}
		at := strings.LastIndex(origin, "/")
		location, name = origin[:at], origin[at+1:]
		var decodeErr error
		name, decodeErr = url.PathUnescape(name)
		if decodeErr != nil {
			return nil, Asset{}, ErrInputsInvalid
		}
	}
	if strings.HasPrefix(location, "http://") || strings.HasPrefix(location, "https://") {
		parsed, err := url.Parse(location)
		if err != nil || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" || parsed.Host == "" ||
			(parsed.Scheme == "http" && !loopbackHost(parsed.Hostname())) {
			return nil, Asset{}, ErrInputsInvalid
		}
	}
	client := s.artifactClient(location)
	source, err := NewSource(location, s.inputs, client)
	if err != nil {
		return nil, Asset{}, err
	}
	return source, Asset{Asset: name, SHA256: artifact.SHA256, SizeBytes: artifact.SizeBytes}, nil
}

func verifyNPMIntegrity(artifact Artifact, archive string) error {
	source, err := artifact.source()
	if err != nil {
		return err
	}
	if source.Kind != "npm" {
		return nil
	}
	file, err := os.Open(archive)
	if err != nil {
		return fmt.Errorf("open npm artifact: %w", err)
	}
	defer func() { _ = file.Close() }()
	hash := sha512.New()
	if _, err = io.Copy(hash, file); err != nil {
		return fmt.Errorf("hash npm artifact: %w", err)
	}
	if source.Integrity != "sha512-"+base64.StdEncoding.EncodeToString(hash.Sum(nil)) {
		return ErrArtifactInvalid
	}
	return nil
}

func mergeArtifactMembers(previous, target string, plan artifactPlan) error {
	identities := make([]memberIdentity, 0, len(plan.files))
	seen := map[string]bool{}
	for _, file := range plan.files {
		identities = append(identities, memberIdentity{Member: file.Member, SHA256: file.SHA256, SizeBytes: file.SizeBytes})
		seen[memberKey(file.Member)] = true
	}
	var old []memberIdentity
	raw, err := os.ReadFile(filepath.Join(previous, "members.json"))
	if err != nil || json.Unmarshal(raw, &old) != nil {
		return writeJSON(filepath.Join(target, "members.json"), identities)
	}
	for _, file := range old {
		if seen[memberKey(file.Member)] || !lowerDigest.MatchString(file.SHA256) || file.SizeBytes < 0 ||
			file.Member != nil && !distributionPath(*file.Member) {
			continue
		}
		source := filepath.Join(previous, "files", file.SHA256)
		if !regularIdentity(source, file.SizeBytes, file.SHA256, true) {
			continue
		}
		path := filepath.Join(target, "files", file.SHA256)
		if !exists(path) {
			if err = linkOrCopy(source, path); err != nil {
				return err
			}
		}
		identities = append(identities, file)
		seen[memberKey(file.Member)] = true
	}
	return writeJSON(filepath.Join(target, "members.json"), identities)
}
