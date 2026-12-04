package providersync

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
)

func registeredCacheRoots(cache string) ([]string, error) {
	raw, err := os.ReadFile(filepath.Join(cache, "roots.json"))
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read artifact cache roots: %w", err)
	}
	var roots []string
	if json.Unmarshal(raw, &roots) != nil {
		return nil, ErrInputsInvalid
	}
	for _, root := range roots {
		if !filepath.IsAbs(root) {
			return nil, ErrInputsInvalid
		}
	}
	return roots, nil
}

func registerCacheRoot(cache, root string) error {
	roots, err := registeredCacheRoots(cache)
	if err != nil {
		return err
	}
	if !slices.Contains(roots, root) {
		roots = append(roots, root)
	}
	slices.Sort(roots)
	return writeJSON(filepath.Join(cache, "roots.json"), roots)
}

func collectRegisteredArtifacts(cache string, roots []string) (int, error) {
	registered, err := registeredCacheRoots(cache)
	if err != nil {
		return 0, err
	}
	registered, err = mergeCacheRoots(registered, roots)
	if err != nil {
		return 0, err
	}

	keep := map[string]bool{}
	alive := make([]string, 0, len(registered))
	for _, root := range registered {
		marker, exists, readErr := artifactRootMarker(root)
		if readErr != nil {
			return 0, readErr
		}
		if !exists {
			continue
		}
		if err = keepMarkerArtifacts(marker, keep); err != nil {
			return 0, err
		}
		alive = append(alive, root)
	}

	slices.Sort(alive)
	if err = writeJSON(filepath.Join(cache, "roots.json"), alive); err != nil {
		return 0, err
	}
	entries, err := os.ReadDir(cache)
	if err != nil {
		return 0, fmt.Errorf("list artifacts: %w", err)
	}
	removed := 0
	for _, entry := range entries {
		if !entry.IsDir() || !lowerDigest.MatchString(entry.Name()) || keep[entry.Name()] {
			continue
		}
		if err = os.RemoveAll(filepath.Join(cache, entry.Name())); err != nil {
			return removed, fmt.Errorf("remove retired artifact: %w", err)
		}
		removed++
	}
	return removed, nil
}

func artifactRootMarker(root string) (readyMarker, bool, error) {
	var marker readyMarker
	raw, err := os.ReadFile(filepath.Join(root, "ready.json"))
	if os.IsNotExist(err) {
		return marker, false, nil
	}
	if err != nil || json.Unmarshal(raw, &marker) != nil || marker.SchemaVersion != 1 {
		return marker, false, fmt.Errorf("read artifact root marker: %w", ErrInputsInvalid)
	}
	if err = validateArtifactRootActive(root, marker); err != nil {
		return marker, false, err
	}
	return marker, true, nil
}

func keepMarkerArtifacts(marker readyMarker, keep map[string]bool) error {
	for _, provider := range marker.Providers {
		for _, hash := range append(provider.Artifacts, provider.Chunks...) {
			if !lowerDigest.MatchString(hash) {
				return ErrInputsInvalid
			}
			keep[hash] = true
		}
	}
	return nil
}

func mergeCacheRoots(registered, roots []string) ([]string, error) {
	for _, root := range roots {
		absolute, err := filepath.Abs(root)
		if err != nil {
			return nil, fmt.Errorf("resolve artifact root: %w", err)
		}
		if !slices.Contains(registered, absolute) {
			registered = append(registered, absolute)
		}
	}
	return registered, nil
}

func validateArtifactRootActive(root string, marker readyMarker) error {
	artifacts := false
	for _, provider := range marker.Providers {
		if len(provider.Artifacts) > 0 {
			artifacts = true
		}
	}
	if !artifacts {
		return nil
	}
	var active struct {
		Providers []activeProvider `json:"providers"`
	}
	raw, err := os.ReadFile(filepath.Join(root, "active.json"))
	if err != nil || json.Unmarshal(raw, &active) != nil || len(active.Providers) != len(marker.Providers) {
		return ErrInputsInvalid
	}
	for _, provider := range marker.Providers {
		matches := slices.ContainsFunc(active.Providers, func(entry activeProvider) bool {
			return entry.ProviderID == provider.ProviderID && entry.BundleSHA256 == provider.BundleSHA256 &&
				entry.ProviderVersion == provider.ProviderVersion && entry.InstallationPath == provider.InstallationPath
		})
		if !matches {
			return ErrInputsInvalid
		}
	}
	return nil
}
