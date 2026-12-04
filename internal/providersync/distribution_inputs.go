package providersync

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

const runtimeRepository = "https://github.com/retrom-project/retrom-runtime"

const maxDistributionInteger int64 = 1<<53 - 1

// Artifact fixes one immutable whole transport asset, independently of its selected members.
type Artifact struct {
	ID        string          `json:"id"`
	Source    json.RawMessage `json:"source"`
	Format    string          `json:"format"`
	SizeBytes int64           `json:"sizeBytes"`
	SHA256    string          `json:"sha256"`
}

// DistributionFile identifies final bytes and the exact source archive member (nil for raw).
type DistributionFile struct {
	Path       string  `json:"path"`
	ArtifactID string  `json:"artifactId"`
	Member     *string `json:"member"`
	SizeBytes  int64   `json:"sizeBytes"`
	SHA256     string  `json:"sha256"`
	MediaType  string  `json:"mediaType"`
}

type artifactSource struct {
	Kind       string `json:"kind"`
	Repository string `json:"repository,omitempty"`
	Tag        string `json:"tag,omitempty"`
	Commit     string `json:"commit,omitempty"`
	Asset      string `json:"asset,omitempty"`
	Package    string `json:"package,omitempty"`
	Version    string `json:"version,omitempty"`
	Integrity  string `json:"integrity,omitempty"`
}

var (
	githubRepository = regexp.MustCompile(`^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`)
	gitCommit        = regexp.MustCompile(`^[a-f0-9]{40}$`)
	opaqueID         = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:@/-]*$`)
	immutableTag     = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)
	npmPackage       = regexp.MustCompile(`^(?:@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*$`)
	releaseTag       = regexp.MustCompile(`^v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.` +
		`(?:0|[1-9][0-9]*)(?:-rc\.[1-9][0-9]*)?$`)
)

func validateDistributionShape(raw []byte) error {
	var top map[string]json.RawMessage
	if !utf8.Valid(raw) || json.Unmarshal(raw, &top) != nil {
		return ErrInputsInvalid
	}
	if !keys(top, "schemaVersion", "repository", "sourceTreeSha256", "release", "tool", "artifacts", "providers") {
		return ErrInputsInvalid
	}
	var tool map[string]json.RawMessage
	if json.Unmarshal(top["tool"], &tool) != nil || !keys(tool, "artifactId") {
		return ErrInputsInvalid
	}
	if err := arrayShape(top["artifacts"], []string{"id", "source", "format", "sizeBytes", "sha256"}, nil); err != nil {
		return err
	}
	fields := []string{
		"providerId", "providerVersion", "bundleSha256", "manifestSha256",
		"moduleSha256", "fileCount", "unpackedSizeBytes", "files",
	}
	if err := arrayShape(top["providers"], fields, func(provider map[string]json.RawMessage) error {
		fileFields := []string{"path", "artifactId", "member", "sizeBytes", "sha256", "mediaType"}
		return arrayShape(provider["files"], fileFields, nil)
	}); err != nil {
		return err
	}
	if string(top["release"]) == "null" {
		return nil
	}
	var release map[string]json.RawMessage
	if json.Unmarshal(top["release"], &release) != nil || !keys(release, "repository", "tag", "commit") {
		return ErrInputsInvalid
	}
	return nil
}

func arrayShape(raw []byte, fields []string, check func(map[string]json.RawMessage) error) error {
	var values []map[string]json.RawMessage
	if json.Unmarshal(raw, &values) != nil {
		return ErrInputsInvalid
	}
	for _, value := range values {
		if !keys(value, fields...) {
			return ErrInputsInvalid
		}
		if check != nil {
			if err := check(value); err != nil {
				return err
			}
		}
	}
	return nil
}

func keys(value map[string]json.RawMessage, names ...string) bool {
	if len(value) != len(names) {
		return false
	}
	for _, name := range names {
		if _, ok := value[name]; !ok {
			return false
		}
	}
	return true
}

func (inputs *Inputs) validateDistribution() error {
	if inputs.Repository != runtimeRepository || !lowerDigest.MatchString(inputs.SourceTreeSHA256) ||
		len(inputs.Providers) != 2 {
		return ErrInputsInvalid
	}
	if inputs.Release != nil && (inputs.Release.Repository != runtimeRepository ||
		!gitCommit.MatchString(inputs.Release.Commit) || !releaseTag.MatchString(inputs.Release.Tag)) {
		return ErrInputsInvalid
	}
	artifacts, err := inputs.distributionArtifacts()
	if err != nil {
		return err
	}
	toolID, err := inputs.distributionTool(artifacts)
	if err != nil {
		return err
	}
	return inputs.validateDistributionProviders(artifacts, toolID)
}

func (inputs *Inputs) distributionTool(artifacts map[string]Artifact) (string, error) {
	var tool struct {
		ArtifactID string `json:"artifactId"`
	}
	if json.Unmarshal(inputs.Tool, &tool) != nil || artifacts[tool.ArtifactID].ID == "" {
		return "", ErrInputsInvalid
	}
	source, _ := artifacts[tool.ArtifactID].source()
	if source.Kind != "runtime" {
		return "", ErrInputsInvalid
	}
	return tool.ArtifactID, nil
}

func (inputs *Inputs) validateDistributionProviders(artifacts map[string]Artifact, toolID string) error {
	state := fileValidation{
		artifacts: artifacts, used: map[string]bool{toolID: true},
		members: map[string]string{},
	}
	ids := make([]string, 0, 2)
	own := map[string]bool{}
	for _, provider := range inputs.Providers {
		if err := provider.validateFiles(&state, own, toolID); err != nil {
			return err
		}
		ids = append(ids, provider.ProviderID)
		if provider.ProviderVersion != inputs.Providers[0].ProviderVersion ||
			inputs.Release != nil && inputs.Release.Tag != "v"+provider.ProviderVersion {
			return ErrInputsInvalid
		}
	}
	slices.Sort(ids)
	if !slices.Equal(ids, []string{"emulatorjs", "retrom-runtime"}) || len(state.used) != len(artifacts) {
		return ErrInputsInvalid
	}
	return nil
}

func (inputs *Inputs) distributionArtifacts() (map[string]Artifact, error) {
	artifacts := map[string]Artifact{}
	locations := map[string]bool{}
	ownCount := 0
	for _, artifact := range inputs.Artifacts {
		source, err := artifact.source()
		if err != nil || !artifact.valid() || artifacts[artifact.ID].ID != "" {
			return nil, ErrInputsInvalid
		}
		location := "runtime:" + source.Asset
		if source.Kind == "runtime" {
			ownCount++
		} else {
			location, err = artifact.URL(inputs.Release)
			if err != nil {
				return nil, err
			}
		}
		if locations[location] || (source.Kind == "runtime" || source.Kind == "npm") && artifact.Format != "tar.gz" {
			return nil, ErrInputsInvalid
		}
		locations[location] = true
		artifacts[artifact.ID] = artifact
	}
	if ownCount != 3 {
		return nil, ErrInputsInvalid
	}
	return artifacts, nil
}

func (artifact Artifact) valid() bool {
	return opaqueID.MatchString(artifact.ID) && lowerDigest.MatchString(artifact.SHA256) &&
		artifact.SizeBytes > 0 && artifact.SizeBytes <= maxDistributionInteger &&
		slices.Contains([]string{"raw", "zip", "7z", "tar.gz"}, artifact.Format)
}

type fileValidation struct {
	artifacts map[string]Artifact
	used      map[string]bool
	members   map[string]string
}

func (record ProviderRecord) validateFiles(state *fileValidation, own map[string]bool, tool string) error {
	if !record.validDistributionIdentity() {
		return ErrInputsInvalid
	}
	files := map[string]DistributionFile{}
	var total int64
	for _, file := range record.Files {
		if err := state.add(file); err != nil {
			return err
		}
		if files[file.Path].Path != "" || file.SizeBytes > record.UnpackedSizeBytes-total {
			return ErrInputsInvalid
		}
		files[file.Path] = file
		total += file.SizeBytes
	}
	if total != record.UnpackedSizeBytes {
		return ErrInputsInvalid
	}
	if err := validateOwnFiles(files, state.artifacts, own, tool); err != nil {
		return err
	}
	raw, err := distributionIntegrity(record.Files)
	if err != nil || digest(raw) != record.BundleSHA256 || files["integrity.json"].SHA256 != record.BundleSHA256 ||
		files["integrity.json"].SizeBytes != int64(len(raw)) || files["provider.json"].SHA256 != record.ManifestSHA256 ||
		files["client.mjs"].SHA256 != record.ModuleSHA256 {
		return ErrInputsInvalid
	}
	return nil
}

func (record ProviderRecord) validDistributionIdentity() bool {
	return semver.MatchString(record.ProviderVersion) && record.FileCount == int64(len(record.Files)) &&
		record.FileCount > 0 &&
		lowerDigest.MatchString(record.BundleSHA256) && lowerDigest.MatchString(record.ManifestSHA256) &&
		lowerDigest.MatchString(record.ModuleSHA256) && record.UnpackedSizeBytes > 0 &&
		record.UnpackedSizeBytes <= maxDistributionInteger
}

func (state *fileValidation) add(file DistributionFile) error {
	artifact, ok := state.artifacts[file.ArtifactID]
	if !ok || !distributionPath(file.Path) || !lowerDigest.MatchString(file.SHA256) ||
		file.SizeBytes < 0 || file.SizeBytes > maxDistributionInteger || file.MediaType != mediaType(file.Path) {
		return ErrInputsInvalid
	}
	if artifact.Format == "raw" {
		if file.Member != nil || file.SHA256 != artifact.SHA256 || file.SizeBytes != artifact.SizeBytes {
			return ErrInputsInvalid
		}
	} else if file.Member == nil || !distributionPath(*file.Member) {
		return ErrInputsInvalid
	}
	key := file.ArtifactID + "\x00" + memberKey(file.Member)
	identity := file.SHA256 + ":" + stringSize(file.SizeBytes)
	if previous, exists := state.members[key]; exists && previous != identity {
		return ErrInputsInvalid
	}
	state.members[key] = identity
	state.used[file.ArtifactID] = true
	return nil
}

func validateOwnFiles(files map[string]DistributionFile, artifacts map[string]Artifact,
	own map[string]bool, tool string,
) error {
	ownID := ""
	for _, file := range files {
		source, _ := artifacts[file.ArtifactID].source()
		if source.Kind != "runtime" {
			if !strings.HasPrefix(file.Path, "assets/") && !strings.HasPrefix(file.Path, "licenses/") {
				return ErrInputsInvalid
			}
			continue
		}
		if file.ArtifactID == tool || file.Member == nil || *file.Member != file.Path ||
			ownID != "" && ownID != file.ArtifactID {
			return ErrInputsInvalid
		}
		ownID = file.ArtifactID
	}
	if ownID == "" || own[ownID] {
		return ErrInputsInvalid
	}
	own[ownID] = true
	required := []string{"client.mjs", "provider.json", "integrity.json", "provenance.json", "runtime-fingerprints.json"}
	for _, name := range required {
		if files[name].ArtifactID != ownID {
			return ErrInputsInvalid
		}
	}
	return nil
}

func distributionIntegrity(files []DistributionFile) ([]byte, error) {
	entries := make([]integrityFile, 0, len(files)-1)
	for _, file := range files {
		if file.Path != "integrity.json" {
			entries = append(entries, integrityFile{
				Path: file.Path, SizeBytes: file.SizeBytes, SHA256: file.SHA256, MediaType: file.MediaType,
			})
		}
	}
	slices.SortFunc(entries, func(a, b integrityFile) int { return strings.Compare(a.Path, b.Path) })
	value := struct {
		SchemaVersion int             `json:"schemaVersion"`
		Files         []integrityFile `json:"files"`
	}{1, entries}
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	encoder.SetIndent("", "  ")
	if err := encoder.Encode(value); err != nil {
		return nil, ErrInputsInvalid
	}
	raw := bytes.ReplaceAll(buffer.Bytes(), []byte(`\u2028`), []byte("\u2028"))
	return bytes.ReplaceAll(raw, []byte(`\u2029`), []byte("\u2029")), nil
}

func (artifact Artifact) source() (artifactSource, error) {
	var fields map[string]json.RawMessage
	var source artifactSource
	if json.Unmarshal(artifact.Source, &fields) != nil || json.Unmarshal(artifact.Source, &source) != nil {
		return source, ErrInputsInvalid
	}
	valid := false
	switch source.Kind {
	case "runtime":
		valid = keys(fields, "kind", "asset") && flatAsset(source.Asset)
	case "github-release":
		valid = validGithubSource(source, fields)
	case "npm":
		valid = validNPMSource(source, fields)
	}
	if !valid {
		return source, ErrInputsInvalid
	}
	return source, nil
}

func validGithubSource(source artifactSource, fields map[string]json.RawMessage) bool {
	floating := []string{"latest", "stable", "main", "master", "head", "develop", "canary"}
	return keys(fields, "kind", "repository", "tag", "commit", "asset") &&
		githubRepository.MatchString(source.Repository) &&
		!strings.HasSuffix(source.Repository, ".git") && immutableTag.MatchString(source.Tag) &&
		gitCommit.MatchString(source.Commit) &&
		flatAsset(source.Asset) && !slices.Contains(floating, strings.ToLower(source.Tag))
}

func validNPMSource(source artifactSource, fields map[string]json.RawMessage) bool {
	integrity, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(source.Integrity, "sha512-"))
	return keys(fields, "kind", "package", "version", "integrity") && npmPackage.MatchString(source.Package) &&
		semver.MatchString(source.Version) && err == nil && len(integrity) == 64 &&
		source.Integrity == "sha512-"+base64.StdEncoding.EncodeToString(integrity)
}

// URL resolves the exact fixed origin, never an inferred latest release.
func (artifact Artifact) URL(release *Release) (string, error) {
	source, err := artifact.source()
	if err != nil {
		return "", err
	}
	if source.Kind == "npm" {
		return "https://registry.npmjs.org/" + source.Package + "/-/" +
			path.Base(source.Package) + "-" + source.Version + ".tgz", nil
	}
	if source.Kind == "runtime" {
		if release == nil {
			return "", ErrSourceRequired
		}
		source.Repository, source.Tag = release.Repository, release.Tag
	}
	return source.Repository + "/releases/download/" + url.PathEscape(source.Tag) + "/" + url.PathEscape(source.Asset), nil
}

func flatAsset(value string) bool { return distributionPath(value) && !strings.Contains(value, "/") }

func distributionPath(value string) bool {
	return safeRelative(value) && utf8.ValidString(value) && !strings.ContainsAny(value, ":?#") &&
		!strings.ContainsFunc(value, unicode.IsControl)
}
