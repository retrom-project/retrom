package providersync

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
)

type componentProfiles struct {
	SchemaVersion int                `json:"schemaVersion"`
	ProviderID    string             `json:"providerId"`
	Components    []profileComponent `json:"components"`
}

type profileComponent struct {
	ID     string         `json:"id"`
	Assets []profileAsset `json:"assets"`
}

type profileAsset struct {
	Asset  string         `json:"asset"`
	Format string         `json:"format"`
	Path   string         `json:"path,omitempty"`
	Mounts []profileMount `json:"mounts,omitempty"`
}

type profileMount struct {
	MemberPrefix *string `json:"memberPrefix,omitempty"`
	PathPrefix   *string `json:"pathPrefix,omitempty"`
	Member       *string `json:"member,omitempty"`
	Path         *string `json:"path,omitempty"`
}

func parseComponentProfiles(raw []byte, provider ProviderRecord) (*componentProfiles, error) {
	var profile componentProfiles
	if strictDecode(raw, &profile) != nil || profile.SchemaVersion != 1 || profile.ProviderID != provider.ProviderID ||
		len(profile.Components) != len(provider.Components) {
		return nil, ErrInputsInvalid
	}
	if err := validateComponentProfileShape(raw); err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	for _, component := range profile.Components {
		if !slices.Contains(provider.Components, component.ID) || seen[component.ID] || len(component.Assets) == 0 {
			return nil, ErrInputsInvalid
		}
		seen[component.ID] = true
		assets := map[string]bool{}
		for _, asset := range component.Assets {
			if err := asset.validate(); err != nil || assets[asset.Asset] {
				return nil, ErrInputsInvalid
			}
			assets[asset.Asset] = true
		}
	}
	if err := profile.validateSelections(); err != nil {
		return nil, err
	}
	return &profile, nil
}

func validateComponentProfileShape(raw []byte) error {
	var shape map[string]json.RawMessage
	if json.Unmarshal(raw, &shape) != nil || !keys(shape, "schemaVersion", "providerId", "components") {
		return ErrInputsInvalid
	}
	return arrayShape(shape["components"], []string{"id", "assets"}, func(component map[string]json.RawMessage) error {
		var values []map[string]json.RawMessage
		if json.Unmarshal(component["assets"], &values) != nil {
			return ErrInputsInvalid
		}
		for _, asset := range values {
			var format string
			if json.Unmarshal(asset["format"], &format) != nil ||
				format == "raw" && !keys(asset, "asset", "format", "path") ||
				format != "raw" && !keys(asset, "asset", "format", "mounts") {
				return ErrInputsInvalid
			}
		}
		return nil
	})
}

func (asset profileAsset) validate() error {
	if !flatAsset(asset.Asset) {
		return ErrInputsInvalid
	}
	if asset.Format == "raw" {
		if !componentFinalPath(asset.Path) || len(asset.Mounts) != 0 {
			return ErrInputsInvalid
		}
		return nil
	}
	if !slices.Contains([]string{"zip", "7z", "tar.gz"}, asset.Format) || len(asset.Mounts) == 0 || asset.Path != "" {
		return ErrInputsInvalid
	}
	for _, mount := range asset.Mounts {
		if !mount.valid() {
			return ErrInputsInvalid
		}
	}
	return nil
}

func (mount profileMount) valid() bool {
	if mount.MemberPrefix != nil && mount.PathPrefix != nil && mount.Member == nil && mount.Path == nil {
		return validProfilePrefix(*mount.MemberPrefix) && validProfilePrefix(*mount.PathPrefix) &&
			(*mount.PathPrefix == "" || componentFinalPath(*mount.PathPrefix+"/file"))
	}
	return mount.Member != nil && mount.Path != nil && mount.MemberPrefix == nil && mount.PathPrefix == nil &&
		distributionPath(*mount.Member) && componentFinalPath(*mount.Path)
}

func componentFinalPath(value string) bool {
	return distributionPath(value) && (strings.HasPrefix(value, "assets/") || strings.HasPrefix(value, "licenses/"))
}

func validProfilePrefix(value string) bool {
	return value == "" || distributionPath(value)
}

func (asset profileAsset) inverse(path string) ([]*string, error) {
	if asset.Format == "raw" {
		if path == asset.Path {
			return []*string{nil}, nil
		}
		return nil, nil
	}
	var matches []*string
	for _, mount := range asset.Mounts {
		if mount.Path != nil {
			if *mount.Path == path {
				member := *mount.Member
				matches = append(matches, &member)
			}
			continue
		}
		prefix := *mount.PathPrefix
		if prefix != "" {
			prefix += "/"
		}
		if !strings.HasPrefix(path, prefix) {
			continue
		}
		member := strings.TrimPrefix(path, prefix)
		if *mount.MemberPrefix != "" {
			member = *mount.MemberPrefix + "/" + member
		}
		if !distributionPath(member) {
			return nil, ErrInputsInvalid
		}
		matches = append(matches, &member)
	}
	return matches, nil
}

type componentSources struct {
	components  map[string]Component
	inventories map[string]componentInventory
}

// mapProfileFile derives each selected member from authenticated final integrity.
// It never trusts a component's optional/incomplete member inventory for closure.
func (sources componentSources) mapProfileFile(profile *componentProfiles, file integrityFile,
	used map[string]bool,
) (DistributionFile, Artifact, bool, error) {
	var selected DistributionFile
	var artifact Artifact
	found := false
	for _, component := range profile.Components {
		for index, rule := range component.Assets {
			selection, candidate, matches, err := sources.selectProfileAsset(component.ID, rule, file)
			if err != nil {
				return selected, artifact, false, err
			}
			if !matches {
				continue
			}
			if found {
				return selected, artifact, false, fmt.Errorf("ambiguous or missing component asset: %w", ErrInputsInvalid)
			}
			selected, artifact = selection, candidate
			used[component.ID+":"+stringSize(int64(index))] = true
			found = true
		}
	}
	return selected, artifact, found, nil
}

func (sources componentSources) selectProfileAsset(id string, rule profileAsset,
	file integrityFile,
) (DistributionFile, Artifact, bool, error) {
	matches, err := rule.inverse(file.Path)
	if err != nil || len(matches) == 0 {
		return DistributionFile{}, Artifact{}, false, err
	}
	asset, ok := sources.inventories[id][rule.Asset]
	if !ok || len(matches) != 1 {
		return DistributionFile{}, Artifact{}, false, ErrInputsInvalid
	}
	if !asset.matchesMember(matches[0], file) {
		return DistributionFile{}, Artifact{}, false, fmt.Errorf("component member identity: %w", ErrInputsInvalid)
	}
	artifact, err := sources.components[id].artifact(asset, rule.Format)
	if err != nil {
		return DistributionFile{}, Artifact{}, false, err
	}
	selected := DistributionFile{
		Path: file.Path, ArtifactID: artifact.ID, Member: matches[0],
		SizeBytes: file.SizeBytes, SHA256: file.SHA256, MediaType: file.MediaType,
	}
	return selected, artifact, true, nil
}

func (asset componentAsset) matchesMember(member *string, file integrityFile) bool {
	if member == nil {
		return true
	}
	expected, indexed := asset.Members[*member]
	if !indexed {
		return !asset.CompleteMembers
	}
	return expected.SHA256 == file.SHA256 && expected.SizeBytes == file.SizeBytes
}

func (profile componentProfiles) validateSelections() error {
	var selections []profileMount
	for _, component := range profile.Components {
		for _, asset := range component.Assets {
			if asset.Format == "raw" {
				path := asset.Path
				selections = append(selections, profileMount{Path: &path})
			} else {
				selections = append(selections, asset.Mounts...)
			}
		}
	}
	for index, left := range selections {
		for _, right := range selections[index+1:] {
			if profileSelectionsOverlap(left, right) {
				return ErrInputsInvalid
			}
		}
	}
	return nil
}

func profileSelectionsOverlap(left, right profileMount) bool {
	if left.Path != nil && right.Path != nil {
		return *left.Path == *right.Path
	}
	if left.Path != nil {
		return underProfilePrefix(*left.Path, *right.PathPrefix)
	}
	if right.Path != nil {
		return underProfilePrefix(*right.Path, *left.PathPrefix)
	}
	return *left.PathPrefix == *right.PathPrefix || underProfilePrefix(*left.PathPrefix, *right.PathPrefix) ||
		underProfilePrefix(*right.PathPrefix, *left.PathPrefix)
}

func underProfilePrefix(path, prefix string) bool {
	return prefix == "" || strings.HasPrefix(path, prefix+"/")
}
