package providersync

import (
	"encoding/json"
	"fmt"
	"slices"
)

// These decoders consume existing core-owned release JSON. Their additional
// provenance/build fields deliberately remain owned by the publishing core.
type componentAsset struct {
	Name            string
	SHA256          string
	SizeBytes       int64
	Format          string
	Members         map[string]integrityFile
	CompleteMembers bool
}

type componentInventory map[string]componentAsset

type componentMetadata struct {
	SchemaVersion int               `json:"schemaVersion"`
	Repository    string            `json:"repository"`
	Tag           string            `json:"tag"`
	Commit        string            `json:"commit"`
	ID            string            `json:"id"`
	Assets        []json.RawMessage `json:"assets"`
	Files         []json.RawMessage `json:"files"`
	SourceFiles   []json.RawMessage `json:"sourceFiles"`
	Archive       json.RawMessage   `json:"archive"`
	SourceArchive json.RawMessage   `json:"sourceArchive"`
	Artifact      json.RawMessage   `json:"artifact"`
}

func decodeComponent(component Component, raw []byte) (componentInventory, error) {
	if int64(len(raw)) != component.Descriptor.SizeBytes || digest(raw) != component.Descriptor.SHA256 {
		return nil, ErrArtifactInvalid
	}
	var value componentMetadata
	if json.Unmarshal(raw, &value) != nil {
		return nil, ErrInputsInvalid
	}
	source, err := component.metadataArtifact().source()
	if err != nil {
		return nil, err
	}
	if component.Descriptor.Format != "emulatorjs-component-v1" &&
		(value.Repository != source.Repository || value.Tag != source.Tag || value.Commit != source.Commit) {
		return nil, fmt.Errorf("component release identity: %w", ErrInputsInvalid)
	}
	assets := componentInventory{}
	switch component.Descriptor.Format {
	case "emulatorjs-component-v1":
		err = assets.decodeEmulator(component.ID, value)
	case "retrom-release-assets-v1":
		err = assets.decodeAssets(value)
	case "retrom-release-assets-v2":
		err = assets.decodeArchiveAssets(value)
	case "retrom-release-files-v1":
		err = assets.decodeFiles(value)
	default:
		err = ErrInputsInvalid
	}
	if err != nil {
		return nil, err
	}
	// Many cores install their release JSON as a license/build report. Its own
	// transport identity comes from the parent, avoiding impossible self hashes.
	self := componentAsset{
		Name: source.Asset, SHA256: component.Descriptor.SHA256,
		SizeBytes: component.Descriptor.SizeBytes,
	}
	if err = assets.add(self); err != nil {
		return nil, err
	}
	return assets, nil
}

func (assets componentInventory) decodeEmulator(id string, value componentMetadata) error {
	if value.SchemaVersion != 1 || value.ID != id || len(value.Files) == 0 {
		return ErrInputsInvalid
	}
	if err := assets.addRecord(value.Archive, false, true); err != nil {
		return err
	}
	var archive struct {
		Name   string `json:"name"`
		Format string `json:"format"`
	}
	if json.Unmarshal(value.Archive, &archive) != nil || archive.Format != "7z" {
		return ErrInputsInvalid
	}
	return assets.addMembers(archive.Name, value.Files, "path", "sha256", "", true)
}

func (assets componentInventory) decodeAssets(value componentMetadata) error {
	if value.SchemaVersion != 1 || len(value.Assets) == 0 {
		return ErrInputsInvalid
	}
	return assets.addRecords(value.Assets, true)
}

func (assets componentInventory) decodeArchiveAssets(value componentMetadata) error {
	if value.SchemaVersion != 2 || len(value.Assets) == 0 {
		return ErrInputsInvalid
	}
	if err := assets.addRecord(value.Artifact, true, false); err != nil {
		return err
	}
	var archive struct {
		Filename      string `json:"filename"`
		RootDirectory string `json:"rootDirectory"`
		Format        string `json:"format"`
	}
	if json.Unmarshal(value.Artifact, &archive) != nil || archive.Format != "zip" {
		return ErrInputsInvalid
	}
	// The old assets index is incomplete. Whole archive SHA plus Provider
	// integrity authenticates every selected member, including unindexed ones.
	return assets.addMembers(archive.Filename, value.Assets, "filename", "observedSha256", archive.RootDirectory, false)
}

func (assets componentInventory) decodeFiles(value componentMetadata) error {
	if value.SchemaVersion != 1 || len(value.Files) == 0 {
		return ErrInputsInvalid
	}
	if err := assets.addRecords(append(value.Files, value.SourceFiles...), false); err != nil {
		return err
	}
	if len(value.SourceArchive) > 0 && string(value.SourceArchive) != "null" {
		if err := assets.addRecord(value.SourceArchive, false, false); err != nil {
			return err
		}
	}
	if len(value.Archive) == 0 || string(value.Archive) == "null" {
		return nil
	}
	if err := assets.addRecord(value.Archive, false, false); err != nil {
		return err
	}
	var archive struct {
		Filename string   `json:"filename"`
		Files    []string `json:"files"`
	}
	if json.Unmarshal(value.Archive, &archive) != nil {
		return ErrInputsInvalid
	}
	members := make([]json.RawMessage, 0, len(value.Files))
	for _, record := range value.Files {
		var file struct {
			Filename string `json:"filename"`
		}
		if json.Unmarshal(record, &file) != nil {
			return ErrInputsInvalid
		}
		if slices.Contains(archive.Files, file.Filename) {
			members = append(members, record)
		}
	}
	return assets.addMembers(archive.Filename, members, "filename", "sha256", "", false)
}

func (assets componentInventory) addRecords(records []json.RawMessage, observed bool) error {
	for _, record := range records {
		if err := assets.addRecord(record, observed, false); err != nil {
			return err
		}
	}
	return nil
}

func (assets componentInventory) addMembers(name string, records []json.RawMessage,
	pathKey, hashKey, prefix string, complete bool,
) error {
	if prefix != "" && !distributionPath(prefix) {
		return ErrInputsInvalid
	}
	asset := assets[name]
	asset.Members, asset.CompleteMembers = map[string]integrityFile{}, complete
	for _, raw := range records {
		var record map[string]json.RawMessage
		var path, hash string
		var size int64
		if json.Unmarshal(raw, &record) != nil || json.Unmarshal(record[pathKey], &path) != nil ||
			json.Unmarshal(record[hashKey], &hash) != nil || json.Unmarshal(record["sizeBytes"], &size) != nil ||
			!distributionPath(path) || !lowerDigest.MatchString(hash) || size < 0 || size > maxDistributionInteger {
			return ErrInputsInvalid
		}
		if prefix != "" {
			path = prefix + "/" + path
		}
		if _, exists := asset.Members[path]; exists {
			return ErrInputsInvalid
		}
		asset.Members[path] = integrityFile{Path: path, SHA256: hash, SizeBytes: size}
	}
	assets[name] = asset
	return nil
}

func (assets componentInventory) addRecord(raw []byte, observed, named bool) error {
	var value struct {
		Filename       string `json:"filename"`
		Name           string `json:"name"`
		SHA256         string `json:"sha256"`
		ObservedSHA256 string `json:"observedSha256"`
		SizeBytes      int64  `json:"sizeBytes"`
		Format         string `json:"format"`
	}
	if json.Unmarshal(raw, &value) != nil {
		return ErrInputsInvalid
	}
	name, hash := value.Filename, value.SHA256
	if named {
		name = value.Name
	}
	if observed {
		hash = value.ObservedSHA256
	}
	return assets.add(componentAsset{Name: name, SHA256: hash, SizeBytes: value.SizeBytes, Format: value.Format})
}

func (assets componentInventory) add(asset componentAsset) error {
	if !asset.valid() {
		return ErrInputsInvalid
	}
	if previous, ok := assets[asset.Name]; ok {
		if previous.SHA256 != asset.SHA256 || previous.SizeBytes != asset.SizeBytes ||
			previous.Format != "" && asset.Format != "" && previous.Format != asset.Format {
			return fmt.Errorf("conflicting component asset: %w", ErrInputsInvalid)
		}
		if asset.Format == "" {
			asset.Format = previous.Format
		}
	}
	assets[asset.Name] = asset
	return nil
}

func (asset componentAsset) valid() bool {
	return flatAsset(asset.Name) && lowerDigest.MatchString(asset.SHA256) && asset.SizeBytes > 0 &&
		asset.SizeBytes <= maxDistributionInteger && slices.Contains([]string{"", "raw", "zip", "7z", "tar.gz"}, asset.Format)
}

func (component Component) artifact(asset componentAsset, format string) (Artifact, error) {
	if format != "raw" && asset.Format != "" && asset.Format != format {
		return Artifact{}, ErrInputsInvalid
	}
	source, err := component.metadataArtifact().source()
	if err != nil {
		return Artifact{}, err
	}
	source.Asset = asset.Name
	raw, err := json.Marshal(source)
	if err != nil {
		return Artifact{}, ErrInputsInvalid
	}
	return Artifact{
		ID: component.ID + ":" + asset.Name, Source: raw, Format: format,
		SizeBytes: asset.SizeBytes, SHA256: asset.SHA256,
	}, nil
}
