package providersync

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
)

type artifactFileSeed struct {
	SchemaVersion  int    `json:"schemaVersion"`
	ArtifactSHA256 string `json:"artifactSha256"`
}

func fileSeeded(root, hash string) bool {
	var marker artifactFileSeed
	raw, err := os.ReadFile(filepath.Join(root, "seeded.json"))
	return err == nil && json.Unmarshal(raw, &marker) == nil && marker.SchemaVersion == 1 && marker.ArtifactSHA256 == hash
}

func (s *syncer) seedArtifactFiles(plan artifactPlan, staging string) (bool, error) {
	sources := make([]string, 0, len(plan.files))
	for _, file := range plan.files {
		source := s.seedDistributionFile(plan, file)
		if source == "" {
			return false, nil
		}
		sources = append(sources, source)
	}
	if err := os.MkdirAll(filepath.Join(staging, "files"), 0o755); err != nil {
		return false, fmt.Errorf("create seeded members: %w", err)
	}
	for index, source := range sources {
		target := filepath.Join(staging, "files", plan.files[index].SHA256)
		if !exists(target) {
			if err := linkOrCopy(source, target); err != nil {
				return false, err
			}
		}
	}
	return true, nil
}

func (s *syncer) seedDistributionFile(plan artifactPlan, file DistributionFile) string {
	roots := append([]string{s.root, s.cache}, s.options.Seeds...)
	for _, root := range roots {
		bundles, _ := filepath.Glob(filepath.Join(root, "installed", "*", "*"))
		candidates := make([]string, 0, 2+len(bundles))
		candidates = append(candidates,
			filepath.Join(root, plan.artifact.SHA256, "files", file.SHA256),
			filepath.Join(root, "artifacts", plan.artifact.SHA256, "files", file.SHA256))
		for _, bundle := range bundles {
			candidates = append(candidates, filepath.Join(bundle, filepath.FromSlash(file.Path)))
		}
		for _, source := range candidates {
			if regularIdentity(source, file.SizeBytes, file.SHA256, true) {
				return source
			}
		}
	}
	return ""
}

func (s *syncer) publishSeededArtifact(staging, destination string, plan artifactPlan) error {
	if err := mergeArtifactMembers(destination, staging, plan); err != nil {
		return err
	}
	marker := artifactFileSeed{SchemaVersion: 1, ArtifactSHA256: plan.artifact.SHA256}
	if err := writeJSON(filepath.Join(staging, "seeded.json"), marker); err != nil {
		return err
	}
	if err := publishDirectory(staging, destination); err != nil {
		return err
	}
	return syncDirectory(s.cache)
}

func (s *syncer) activeDistributionMatches() bool {
	var active struct {
		SchemaVersion int              `json:"schemaVersion"`
		Providers     []activeProvider `json:"providers"`
	}
	raw, err := os.ReadFile(filepath.Join(s.root, "active.json"))
	if err != nil || json.Unmarshal(raw, &active) != nil || active.SchemaVersion != 1 ||
		len(active.Providers) != len(s.inputs.Providers) {
		return false
	}
	for _, provider := range s.inputs.Providers {
		if !slices.ContainsFunc(active.Providers, func(entry activeProvider) bool {
			return entry.ProviderID == provider.ProviderID && entry.ProviderVersion == provider.ProviderVersion &&
				entry.BundleSHA256 == provider.BundleSHA256 && entry.InstallationPath == installationPath(provider) &&
				entry.ManifestSHA256 == provider.ManifestSHA256 && entry.ModuleSHA256 == provider.ModuleSHA256
		}) {
			return false
		}
	}
	return true
}
