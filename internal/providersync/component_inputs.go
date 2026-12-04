package providersync

import (
	"encoding/json"
	"slices"
	"unicode/utf8"
)

const maxComponentMetadata int64 = 16 << 20

var componentFormats = []string{
	"emulatorjs-component-v1", "retrom-release-assets-v1",
	"retrom-release-assets-v2", "retrom-release-files-v1",
}

// Component pins a core-owned release descriptor, independently of the runtime release.
type Component struct {
	ID         string              `json:"id"`
	Version    string              `json:"version"`
	Descriptor ComponentDescriptor `json:"descriptor"`
}

// ComponentDescriptor authenticates the original published JSON bytes.
type ComponentDescriptor struct {
	Source    json.RawMessage `json:"source"`
	Format    string          `json:"format"`
	SizeBytes int64           `json:"sizeBytes"`
	SHA256    string          `json:"sha256"`
}

func validateComponentShape(raw []byte) error {
	var top map[string]json.RawMessage
	if !utf8.Valid(raw) || json.Unmarshal(raw, &top) != nil ||
		!keys(top, "schemaVersion", "repository", "sourceTreeSha256", "release", "tool", "components", "providers") {
		return ErrInputsInvalid
	}
	if !artifactShape(top["tool"]) {
		return ErrInputsInvalid
	}
	componentFields := []string{"id", "version", "descriptor"}
	if err := arrayShape(top["components"], componentFields, componentDescriptorShape); err != nil {
		return err
	}
	return arrayShape(top["providers"], []string{
		"providerId", "providerVersion", "bundleSha256", "manifestSha256", "moduleSha256",
		"fileCount", "unpackedSizeBytes", "package", "components",
	}, func(value map[string]json.RawMessage) error {
		if !artifactShape(value["package"]) {
			return ErrInputsInvalid
		}
		return nil
	})
}

func componentDescriptorShape(value map[string]json.RawMessage) error {
	var descriptor map[string]json.RawMessage
	if json.Unmarshal(value["descriptor"], &descriptor) != nil ||
		!keys(descriptor, "source", "format", "sizeBytes", "sha256") {
		return ErrInputsInvalid
	}
	return nil
}

func artifactShape(raw []byte) bool {
	var fields map[string]json.RawMessage
	return json.Unmarshal(raw, &fields) == nil && keys(fields, "id", "source", "format", "sizeBytes", "sha256")
}

func (inputs *Inputs) validateComponents() error {
	if inputs.Repository != runtimeRepository || !lowerDigest.MatchString(inputs.SourceTreeSHA256) ||
		len(inputs.Providers) != 2 || len(inputs.Components) == 0 || len(inputs.Artifacts) != 0 {
		return ErrInputsInvalid
	}
	if inputs.Release != nil && (inputs.Release.Repository != runtimeRepository ||
		!gitCommit.MatchString(inputs.Release.Commit) || !releaseTag.MatchString(inputs.Release.Tag)) {
		return ErrInputsInvalid
	}
	components := map[string]bool{}
	for _, component := range inputs.Components {
		if !component.valid() || components[component.ID] {
			return ErrInputsInvalid
		}
		components[component.ID] = true
	}
	return inputs.validateComponentProviders(components)
}

func (inputs *Inputs) validateComponentProviders(components map[string]bool) error {
	var tool Artifact
	if strictDecode(inputs.Tool, &tool) != nil || !runtimeArtifact(tool) {
		return ErrInputsInvalid
	}
	artifacts := map[string]bool{tool.ID: true}
	locations := map[string]bool{}
	toolSource, _ := tool.source()
	locations[toolSource.Asset] = true
	used := map[string]bool{}
	ids := []string{}
	for _, provider := range inputs.Providers {
		if !inputs.validComponentProvider(provider) || artifacts[provider.Package.ID] {
			return ErrInputsInvalid
		}
		artifacts[provider.Package.ID] = true
		source, _ := provider.Package.source()
		if locations[source.Asset] {
			return ErrInputsInvalid
		}
		locations[source.Asset] = true
		ids = append(ids, provider.ProviderID)
		local := map[string]bool{}
		for _, id := range provider.Components {
			if !components[id] || local[id] {
				return ErrInputsInvalid
			}
			local[id], used[id] = true, true
		}
	}
	slices.Sort(ids)
	if !slices.Equal(ids, []string{"emulatorjs", "retrom-runtime"}) || len(used) != len(components) {
		return ErrInputsInvalid
	}
	return nil
}

func (component Component) valid() bool {
	artifact := component.metadataArtifact()
	source, err := artifact.source()
	return err == nil && source.Kind == "github-release" && component.Version == source.Tag &&
		opaqueID.MatchString(component.ID) && artifact.valid() && artifact.SizeBytes <= maxComponentMetadata &&
		slices.Contains(componentFormats, component.Descriptor.Format)
}

func (inputs *Inputs) validComponentProvider(provider ProviderRecord) bool {
	return provider.compactIdentity() && len(provider.Components) > 0 && provider.Package != nil &&
		runtimeArtifact(*provider.Package) && provider.ProviderVersion == inputs.Providers[0].ProviderVersion &&
		(inputs.Release == nil || inputs.Release.Tag == "v"+provider.ProviderVersion)
}

func runtimeArtifact(artifact Artifact) bool {
	source, err := artifact.source()
	return err == nil && source.Kind == "runtime" && artifact.Format == "tar.gz" && artifact.valid()
}

func (provider ProviderRecord) compactIdentity() bool {
	return providerID.MatchString(provider.ProviderID) && semver.MatchString(provider.ProviderVersion) &&
		lowerDigest.MatchString(provider.BundleSHA256) && lowerDigest.MatchString(provider.ManifestSHA256) &&
		lowerDigest.MatchString(provider.ModuleSHA256) && provider.FileCount > 0 &&
		provider.FileCount <= maxDistributionInteger && provider.UnpackedSizeBytes > 0 &&
		provider.UnpackedSizeBytes <= maxDistributionInteger && len(provider.Files) == 0
}

func (component Component) metadataArtifact() Artifact {
	return Artifact{
		ID: "descriptor:" + component.ID, Source: component.Descriptor.Source, Format: "raw",
		SizeBytes: component.Descriptor.SizeBytes, SHA256: component.Descriptor.SHA256,
	}
}
