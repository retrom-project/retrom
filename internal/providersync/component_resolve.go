package providersync

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
)

type resolvedComponents struct {
	SchemaVersion int      `json:"schemaVersion"`
	InputsSHA256  string   `json:"inputsSha256"`
	PlanSHA256    string   `json:"planSha256"`
	Descriptors   []string `json:"descriptors"`
	Inputs        Inputs   `json:"inputs"`
}

func (s *syncer) resolveComponents(ctx context.Context) error {
	compact := s.inputs
	s.descriptors = componentDescriptorHashes(compact)
	s.providerDescriptors = componentProviderDescriptors(compact)
	if normalized := s.cachedComponents(compact); normalized != nil {
		s.inputs = normalized
		return s.saveResolvedComponents(compact.Digest)
	}
	if err := s.componentMetadataSpace(compact); err != nil {
		return err
	}
	sources := componentSources{components: map[string]Component{}, inventories: map[string]componentInventory{}}
	for _, component := range compact.Components {
		artifact := component.metadataArtifact()
		file := DistributionFile{SHA256: artifact.SHA256, SizeBytes: artifact.SizeBytes}
		if err := s.ensureArtifact(ctx, artifactPlan{artifact: artifact, files: []DistributionFile{file}}); err != nil {
			return fmt.Errorf("component %s descriptor: %w", component.ID, err)
		}
		raw, err := os.ReadFile(filepath.Join(s.cache, artifact.SHA256, "files", artifact.SHA256))
		if err != nil {
			return fmt.Errorf("read component descriptor: %w", err)
		}
		inventory, err := decodeComponent(component, raw)
		if err != nil {
			return fmt.Errorf("component %s descriptor: %w", component.ID, err)
		}
		sources.components[component.ID], sources.inventories[component.ID] = component, inventory
	}
	var tool Artifact
	if strictDecode(compact.Tool, &tool) != nil {
		return ErrInputsInvalid
	}
	normalized := *compact
	normalized.SchemaVersion, normalized.Components = 2, nil
	normalized.Artifacts = []Artifact{tool}
	normalized.Providers = make([]ProviderRecord, 0, len(compact.Providers))
	normalized.Tool, _ = json.Marshal(map[string]string{"artifactId": tool.ID})
	for _, provider := range compact.Providers {
		files, artifacts, err := s.resolveComponentProvider(ctx, provider, sources)
		if err != nil {
			return fmt.Errorf("provider %s components: %w", provider.ProviderID, err)
		}
		provider.Files, provider.Package, provider.Components = files, nil, nil
		normalized.Providers = append(normalized.Providers, provider)
		for _, artifact := range artifacts {
			if err = mergeResolvedArtifact(&normalized, artifact); err != nil {
				return err
			}
		}
	}
	if err := normalized.validateDistribution(); err != nil {
		return fmt.Errorf("resolved component plan: %w", err)
	}
	s.inputs = &normalized
	return s.saveResolvedComponents(compact.Digest)
}

func (s *syncer) resolveComponentProvider(ctx context.Context, provider ProviderRecord,
	sources componentSources,
) ([]DistributionFile, []Artifact, error) {
	if err := s.ensureArtifact(ctx, artifactPlan{artifact: *provider.Package}); err != nil {
		return nil, nil, err
	}
	archive := filepath.Join(s.cache, provider.Package.SHA256, "archive")
	bootstrap, err := readComponentPackage(ctx, archive, provider)
	if err != nil {
		return nil, nil, err
	}
	profile, err := parseComponentProfiles(bootstrap.profile, provider)
	if err != nil {
		return nil, nil, err
	}
	files := make([]DistributionFile, 0, len(bootstrap.files))
	artifacts := []Artifact{*provider.Package}
	used := map[string]bool{}
	for _, file := range bootstrap.files {
		selected, artifact, found, mapErr := sources.mapProfileFile(profile, file, used)
		if mapErr != nil {
			return nil, nil, mapErr
		}
		if bootstrap.own[file.Path] {
			if found {
				return nil, nil, fmt.Errorf("component overlaps own package: %w", ErrInputsInvalid)
			}
			member := file.Path
			selected = DistributionFile{
				Path: file.Path, Member: &member, ArtifactID: provider.Package.ID,
				SizeBytes: file.SizeBytes, SHA256: file.SHA256, MediaType: file.MediaType,
			}
		} else {
			if !found {
				return nil, nil, fmt.Errorf("unmapped Provider file: %w", ErrInputsInvalid)
			}
			artifacts = append(artifacts, artifact)
		}
		files = append(files, selected)
	}
	for _, component := range profile.Components {
		for index := range component.Assets {
			if !used[component.ID+":"+stringSize(int64(index))] {
				return nil, nil, fmt.Errorf("unused component mapping: %w", ErrInputsInvalid)
			}
		}
	}
	return files, artifacts, nil
}

func mergeResolvedArtifact(inputs *Inputs, artifact Artifact) error {
	location, err := artifact.URL(inputs.Release)
	if err != nil {
		// Candidate runtime packages intentionally have no public origin yet.
		source, sourceErr := artifact.source()
		if sourceErr != nil || source.Kind != "runtime" {
			return err
		}
		location = "runtime:" + source.Asset
	}
	for _, existing := range inputs.Artifacts {
		origin, originErr := existing.URL(inputs.Release)
		if originErr != nil {
			source, _ := existing.source()
			origin = "runtime:" + source.Asset
		}
		if origin != location {
			if existing.ID == artifact.ID {
				return ErrInputsInvalid
			}
			continue
		}
		if existing.SHA256 != artifact.SHA256 || existing.SizeBytes != artifact.SizeBytes ||
			existing.Format != artifact.Format {
			return fmt.Errorf("conflicting component transport: %w", ErrInputsInvalid)
		}
		for index := range inputs.Providers {
			for file := range inputs.Providers[index].Files {
				if inputs.Providers[index].Files[file].ArtifactID == artifact.ID {
					inputs.Providers[index].Files[file].ArtifactID = existing.ID
				}
			}
		}
		return nil
	}
	inputs.Artifacts = append(inputs.Artifacts, artifact)
	return nil
}

func componentDescriptorHashes(inputs *Inputs) []string {
	hashes := make([]string, 0, len(inputs.Components))
	for _, component := range inputs.Components {
		hashes = append(hashes, component.Descriptor.SHA256)
	}
	slices.Sort(hashes)
	return slices.Compact(hashes)
}

func componentProviderDescriptors(inputs *Inputs) map[string][]string {
	byID := make(map[string]string, len(inputs.Components))
	for _, component := range inputs.Components {
		byID[component.ID] = component.Descriptor.SHA256
	}
	providers := make(map[string][]string, len(inputs.Providers))
	for _, provider := range inputs.Providers {
		hashes := make([]string, 0, len(provider.Components))
		for _, id := range provider.Components {
			hashes = append(hashes, byID[id])
		}
		slices.Sort(hashes)
		providers[provider.ProviderID] = slices.Compact(hashes)
	}
	return providers
}

func (s *syncer) cachedComponents(compact *Inputs) *Inputs {
	name := compact.Digest + ".json"
	paths := make([]string, 0, 2+len(s.options.Seeds))
	paths = append(paths, filepath.Join(s.root, "resolved", name), filepath.Join(s.cache, "resolved", name))
	for _, seed := range s.options.Seeds {
		paths = append(paths, filepath.Join(seed, "resolved", name))
	}
	for _, path := range paths {
		raw, err := os.ReadFile(path)
		if os.IsNotExist(err) {
			continue
		}
		var resolved resolvedComponents
		if err != nil || strictDecode(raw, &resolved) != nil || !resolved.matches(compact) {
			s.logger.Warn("Invalid cached component plan; resolving pinned descriptors again")
			continue
		}
		resolved.Inputs.Digest = compact.Digest
		return &resolved.Inputs
	}
	return nil
}

func (resolved resolvedComponents) matches(compact *Inputs) bool {
	inputs := &resolved.Inputs
	if resolved.SchemaVersion != 1 || resolved.InputsSHA256 != compact.Digest || inputs.SchemaVersion != 2 ||
		!lowerDigest.MatchString(resolved.PlanSHA256) || resolved.PlanSHA256 != normalizedPlanSHA256(*inputs) ||
		!slices.Equal(resolved.Descriptors, componentDescriptorHashes(compact)) || inputs.Repository != compact.Repository ||
		inputs.SourceTreeSHA256 != compact.SourceTreeSHA256 || !reflect.DeepEqual(inputs.Release, compact.Release) ||
		len(inputs.Components) != 0 || len(inputs.Providers) != len(compact.Providers) {
		return false
	}
	if inputs.validateDistribution() != nil {
		return false
	}
	return resolved.matchesArtifactsAndProviders(compact)
}

func (resolved resolvedComponents) matchesArtifactsAndProviders(compact *Inputs) bool {
	inputs := &resolved.Inputs
	var tool Artifact
	if strictDecode(compact.Tool, &tool) != nil {
		return false
	}
	artifacts, err := inputs.distributionArtifacts()
	if err != nil || !sameArtifact(artifacts[tool.ID], tool) {
		return false
	}
	toolID, err := inputs.distributionTool(artifacts)
	if err != nil || toolID != tool.ID {
		return false
	}
	for index, provider := range compact.Providers {
		actual := inputs.Providers[index]
		if !sameProviderIdentity(actual, provider) || actual.Package != nil || len(actual.Components) != 0 ||
			!sameArtifact(artifacts[provider.Package.ID], *provider.Package) {
			return false
		}
	}
	return true
}

func sameProviderIdentity(left, right ProviderRecord) bool {
	return left.ProviderID == right.ProviderID && left.ProviderVersion == right.ProviderVersion &&
		left.BundleSHA256 == right.BundleSHA256 && left.ManifestSHA256 == right.ManifestSHA256 &&
		left.ModuleSHA256 == right.ModuleSHA256 && left.FileCount == right.FileCount &&
		left.UnpackedSizeBytes == right.UnpackedSizeBytes
}

func (s *syncer) componentMetadataSpace(compact *Inputs) error {
	plans := make([]artifactPlan, 0, len(compact.Components)+len(compact.Providers))
	for _, component := range compact.Components {
		artifact := component.metadataArtifact()
		plans = append(plans, artifactPlan{artifact: artifact, files: []DistributionFile{
			{SHA256: artifact.SHA256, SizeBytes: artifact.SizeBytes},
		}})
	}
	for _, provider := range compact.Providers {
		plans = append(plans, artifactPlan{artifact: *provider.Package})
	}
	return s.distributionSpace(plans)
}

func sameArtifact(left, right Artifact) bool {
	l, le := left.source()
	r, re := right.source()
	return le == nil && re == nil && l == r && left.ID == right.ID && left.SHA256 == right.SHA256 &&
		left.SizeBytes == right.SizeBytes && left.Format == right.Format
}

func (s *syncer) saveResolvedComponents(digest string) error {
	value := resolvedComponents{SchemaVersion: 1, InputsSHA256: digest, Descriptors: s.descriptors, Inputs: *s.inputs}
	value.Inputs.Digest = ""
	value.PlanSHA256 = normalizedPlanSHA256(value.Inputs)
	if value.PlanSHA256 == "" {
		return ErrInputsInvalid
	}
	for _, directory := range []string{filepath.Join(s.cache, "resolved"), filepath.Join(s.root, "resolved")} {
		if err := os.MkdirAll(directory, 0o755); err != nil {
			return fmt.Errorf("create resolved component plan directory: %w", err)
		}
		path := filepath.Join(directory, digest+".json")
		if raw, err := os.ReadFile(path); err == nil {
			var existing resolvedComponents
			if strictDecode(raw, &existing) == nil && reflect.DeepEqual(existing, value) {
				continue
			}
		}
		if err := writeJSON(path, value); err != nil {
			return err
		}
	}
	return nil
}

func normalizedPlanSHA256(inputs Inputs) string {
	raw, err := json.Marshal(inputs)
	if err != nil {
		return ""
	}
	return digest(raw)
}
