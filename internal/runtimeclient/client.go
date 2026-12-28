package runtimeclient

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"

	"retrom/internal/model"
)

type Client struct {
	Root             string
	Node             string
	ProviderRoot     string
	Catalog          model.Catalog
	Bindings         []Binding
	Providers        map[string]Provider
	Fingerprints     map[string]string
	Assets           map[string]map[string]bool
	AssetDigests     map[string]map[string]string
	Overrides        map[string]map[string]DevelopmentAsset
	BiosRequirements []BiosRequirement
	Locate           func(string) (string, error)
	pool             *workerPool
	// hashFiles rehashes every Provider file at startup; a just-verified install skips it.
	hashFiles bool
}

// Option adjusts how Open trusts the installed Providers.
type Option func(*Client)

// VerifiedInstall skips per-file hashing for Providers that a chunk sync verified
// before this start; structure and file sizes are still checked.
func VerifiedInstall() Option { return func(c *Client) { c.hashFiles = false } }

type (
	Binding struct {
		CoreID            string           `json:"coreId"`
		ProviderID        string           `json:"providerId"`
		TargetID          string           `json:"targetId"`
		PlatformIDs       []string         `json:"platformIds"`
		ContentKinds      []string         `json:"contentKinds"`
		Engine            string           `json:"engine,omitempty"`
		ArchiveExtensions []string         `json:"archiveExtensions"`
		ROMSetSelection   *ROMSetSelection `json:"romSetSelection,omitempty"`
		DependencyFiles   *DependencyFiles `json:"dependencyFiles,omitempty"`
		ControlGuide      json.RawMessage  `json:"controlGuide,omitempty"`
		InputSchema       json.RawMessage  `json:"inputSchema,omitempty"`
		RemoteKeyMap      map[string]int   `json:"remoteKeyMap,omitempty"`
	}
	DependencyFiles struct {
		Extensions []string `json:"extensions"`
	}
	Provider struct {
		ProviderID       string          `json:"providerId"`
		ProviderVersion  string          `json:"providerVersion"`
		BundleSHA256     string          `json:"bundleSha256"`
		ModuleSHA256     string          `json:"moduleSha256"`
		InstallationPath string          `json:"installationPath"`
		Root             string          `json:"-"`
		Manifest         json.RawMessage `json:"-"`
	}
	File struct {
		LogicalKey string `json:"logicalKey"`
		Name       string `json:"name"`
		SHA256     string `json:"sha256"`
		SizeBytes  int64  `json:"sizeBytes"`
	}
	Checkpoint struct {
		WriteFormat string   `json:"writeFormat"`
		ReadFormats []string `json:"readFormats"`
		MaxBytes    int64    `json:"maxBytes"`
		Semantics   string   `json:"semantics"`
	}
	Resource struct {
		Role            string            `json:"role"`
		Kind            string            `json:"kind"`
		Ordinal         int               `json:"ordinal"`
		Files           []string          `json:"files"`
		EntryFile       string            `json:"entryFile,omitempty"`
		BridgeAssetPath string            `json:"bridgeAssetPath,omitempty"`
		Encoding        string            `json:"encoding,omitempty"`
		Paths           map[string]string `json:"paths,omitempty"`
		IndexDigest     string            `json:"indexDigest,omitempty"`
	}
	Prepared struct {
		CoreID           string            `json:"coreId"`
		ProviderID       string            `json:"providerId"`
		TargetID         string            `json:"targetId"`
		CoreFingerprint  string            `json:"coreFingerprint"`
		ROMHash          string            `json:"romHash"`
		Config           json.RawMessage   `json:"config"`
		TargetOptions    json.RawMessage   `json:"targetOptions"`
		ROMSet           string            `json:"romSet,omitempty"`
		Checkpoint       *Checkpoint       `json:"checkpoint"`
		BiosRequirements []BiosRequirement `json:"biosRequirements"`
		Dependencies     json.RawMessage   `json:"dependencies"`
		Capabilities     json.RawMessage   `json:"capabilities"`
		Resources        []Resource        `json:"resources"`
	}
)

func (c *Client) Call(ctx context.Context, command string, input, output any) error {
	return c.pool.Call(ctx, command, input, output)
}

func Files(files []model.ContentFile) []File {
	result := make([]File, 0, len(files))
	for _, file := range files {
		result = append(result,
			File{
				LogicalKey: file.LogicalKey,
				Name:       file.LogicalKey,
				SHA256:     file.SHA256,
				SizeBytes:  file.SizeBytes,
			})
	}
	return result
}

func (c *Client) Prepare(ctx context.Context,
	directory model.Directory,
	config json.RawMessage,
	files []model.ContentFile,
	core string,
	saved *model.Extinfo) (Prepared,
	error,
) {
	return c.PrepareWithTranslation(ctx, directory, config, files, core, saved, nil)
}

func (c *Client) PrepareWithTranslation(ctx context.Context,
	directory model.Directory,
	config json.RawMessage,
	files []model.ContentFile,
	core string,
	saved *model.Extinfo,
	translation *TranslationInput,
) (Prepared,
	error,
) {
	var result Prepared
	input := map[string]any{
		"directory": map[string]any{
			"platformId":     directory.PlatformID,
			"defaultCoreId":  directory.DefaultCoreID,
			"allowedCoreIds": directory.CoreIDs,
		},
		"config":       config,
		"files":        Files(files),
		"fingerprints": c.Fingerprints,
	}
	locators := make(map[string]Locator, len(files))
	if c.Locate != nil {
		for _, file := range files {
			absolute, locateErr := c.Locate(file.StorageKey)
			if locateErr != nil {
				return result, fmt.Errorf("runtime file locator: %w", locateErr)
			}
			locators[file.LogicalKey] = Locator{Path: absolute, Offset: file.Offset, SizeBytes: file.SizeBytes}
		}
	}
	input["locators"] = locators
	input["providerRoots"] = c.ProviderRoots()
	if core != "" {
		input["coreId"] = core
	}
	if saved != nil {
		input["savedContext"] = saved
	}
	if translation != nil {
		input["translation"] = translation
	}
	err := c.Call(ctx, "prepare", input, &result)
	if err == nil && result.Checkpoint != nil && result.Checkpoint.Semantics != "INSTANT" &&
		result.Checkpoint.Semantics != "GAME_SAVE" {
		return result, fmt.Errorf("runtime checkpoint semantics: %w", model.ErrInvalid)
	}
	return result, err
}

func (c *Client) Validate(ctx context.Context, platform string, config json.RawMessage,
	files []model.ContentFile,
) error {
	cores := make([]string, 0)
	for _, binding := range c.Bindings {
		for _, id := range binding.PlatformIDs {
			if id == platform && !slices.Contains(cores, binding.CoreID) {
				cores = append(cores, binding.CoreID)
			}
		}
	}
	if len(cores) == 0 {
		return model.ErrInvalid
	}
	_, err := c.Identity(ctx, model.Directory{PlatformID: platform, CoreIDs: cores, DefaultCoreID: cores[0]},
		config, files, "")
	return err
}
func (c *Client) GetCatalog(_ context.Context) (model.Catalog, error) { return c.Catalog, nil }

func Open(ctx context.Context, root, node, providerRoot string, options ...Option) (*Client, error) {
	for _, name := range []string{"scripts/runtime-cli.mjs", "dist/runtime/index.js"} {
		if _, err := os.Stat(filepath.Join(root, name)); err != nil {
			return nil, fmt.Errorf("runtime tool root: %w", err)
		}
	}
	c := &Client{
		Root:         root,
		Node:         node,
		ProviderRoot: providerRoot,
		Providers:    make(map[string]Provider),
		Fingerprints: make(map[string]string),
		Assets:       make(map[string]map[string]bool),
		AssetDigests: make(map[string]map[string]string),
		Overrides:    make(map[string]map[string]DevelopmentAsset),
		pool:         newWorkerPool(ctx, root, node),
		hashFiles:    true,
	}
	for _, option := range options {
		option(c)
	}
	ready := false
	defer func() {
		if !ready {
			c.Close()
		}
	}()
	if err := c.loadProviders(providerRoot); err != nil {
		return nil, err
	}
	if err := c.loadDevelopment(providerRoot); err != nil {
		return nil, err
	}
	var catalog struct {
		Cores []struct {
			ID          string   `json:"id"`
			DisplayName string   `json:"displayName"`
			PlatformIDs []string `json:"platformIds"`
		} `json:"cores"`
		Providers        []json.RawMessage `json:"providers"`
		Bindings         []Binding         `json:"bindings"`
		BiosRequirements []BiosRequirement `json:"biosRequirements"`
		Platforms        []struct {
			ID          string `json:"id"`
			DisplayName string `json:"displayName"`
		} `json:"platforms"`
	}
	if err := c.Call(ctx, "catalog", nil, &catalog); err != nil {
		return nil, err
	}
	c.BiosRequirements = catalog.BiosRequirements
	c.Bindings = catalog.Bindings
	c.Catalog.Providers = catalog.Providers
	c.Catalog.Bindings = catalog.Bindings
	c.projectCatalog()
	coreNames := make(map[string]string)
	for _, core := range catalog.Cores {
		coreNames[core.ID] = core.DisplayName
	}
	for i := range c.Catalog.Cores {
		if name := coreNames[c.Catalog.Cores[i].ID]; name != "" {
			c.Catalog.Cores[i].Name = name
		}
	}
	names := make(map[string]string)
	for _, platform := range catalog.Platforms {
		names[platform.ID] = platform.DisplayName
	}
	for i := range c.Catalog.Platforms {
		if name := names[c.Catalog.Platforms[i].ID]; name != "" {
			c.Catalog.Platforms[i].Name = name
		}
	}
	ready = true
	return c, nil
}

func (c *Client) AssetAllowed(provider, name string) bool { return c.Assets[provider][name] }

// AssetDigest returns the verified lowercase SHA-256 of the served Provider asset,
// honoring active development overrides when development is true.
func (c *Client) AssetDigest(provider, name string, development bool) string {
	if development {
		if asset, exists := c.Overrides[provider][name]; exists {
			if model.Hash(asset.Name) {
				return asset.Name
			}
			return ""
		}
	}
	if digest := c.AssetDigests[provider][name]; model.Hash(digest) {
		return digest
	}
	return ""
}

// CompressedAssetRoot returns the directory for cached compressed Provider assets,
// or "" when ProviderRoot is unset.
func (c *Client) CompressedAssetRoot() string {
	if c.ProviderRoot == "" {
		return ""
	}
	return filepath.Join(c.ProviderRoot, "compressed")
}

// ActiveAssetDigests returns all verified SHA-256 digests referenced by installed
// Providers and active development overrides.
func (c *Client) ActiveAssetDigests() map[string]bool {
	keep := make(map[string]bool)
	for _, assets := range c.AssetDigests {
		for _, digest := range assets {
			if model.Hash(digest) {
				keep[digest] = true
			}
		}
	}
	for _, overrides := range c.Overrides {
		for _, asset := range overrides {
			if model.Hash(asset.Name) {
				keep[asset.Name] = true
			}
		}
	}
	return keep
}

type Identity struct {
	CoreID          string   `json:"coreId"`
	ProviderID      string   `json:"providerId"`
	TargetID        string   `json:"targetId"`
	CoreFingerprint string   `json:"coreFingerprint"`
	ROMHash         string   `json:"romHash"`
	ReadFormats     []string `json:"readFormats"`
	Error           string   `json:"error"`
}

func (c *Client) Identity(ctx context.Context, directory model.Directory, config json.RawMessage,
	files []model.ContentFile, core string,
) (Identity, error) {
	input := map[string]any{
		"directory": map[string]any{
			"platformId":    directory.PlatformID,
			"defaultCoreId": directory.DefaultCoreID, "allowedCoreIds": directory.CoreIDs,
		}, "config": config,
		"files": Files(files), "fingerprints": c.Fingerprints,
	}
	if core != "" {
		input["coreId"] = core
	}
	var result []Identity
	if err := c.Call(ctx, "batch-identity", map[string]any{"items": []any{input}}, &result); err != nil {
		return Identity{}, err
	}
	if len(result) != 1 || result[0].Error != "" {
		return Identity{}, model.ErrInvalid
	}
	return result[0], nil
}
