package providersync

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

type artifactPlan struct {
	artifact Artifact
	files    []DistributionFile
}

func stringSize(size int64) string { return strconv.FormatInt(size, 10) }

func (s *syncer) distributionPlans() []artifactPlan {
	byID := map[string]Artifact{}
	for _, artifact := range s.inputs.Artifacts {
		byID[artifact.ID] = artifact
	}
	plans := map[string]*artifactPlan{}
	seen := map[string]bool{}
	for _, provider := range s.inputs.Providers {
		for _, file := range provider.Files {
			artifact := byID[file.ArtifactID]
			plan := plans[artifact.SHA256]
			if plan == nil {
				plan = &artifactPlan{artifact: artifact}
				plans[artifact.SHA256] = plan
			}
			key := artifact.SHA256 + ":" + memberKey(file.Member)
			if !seen[key] {
				plan.files = append(plan.files, file)
				seen[key] = true
			}
			if file.Member != nil {
				plan.artifact.Format = artifact.Format
			}
		}
	}
	hashes := make([]string, 0, len(plans))
	for hash := range plans {
		hashes = append(hashes, hash)
	}
	slices.Sort(hashes)
	out := make([]artifactPlan, 0, len(plans))
	for _, hash := range hashes {
		out = append(out, *plans[hash])
	}
	return out
}

func (s *syncer) runDistribution(ctx context.Context) error {
	plans := s.distributionPlans()
	var marker readyMarker
	raw, err := os.ReadFile(filepath.Join(s.root, "ready.json"))
	ready := err == nil && json.Unmarshal(raw, &marker) == nil &&
		marker.SchemaVersion == 1 && marker.InputsSHA256 == s.inputs.Digest
	if ready && sameReadyDependencies(marker, s.distributionMarker()) &&
		s.activeDistributionMatches() && s.distributionHealthy(plans) {
		s.result.Reused = true
		return s.finishDistribution(ctx, &marker)
	}
	if err = s.distributionSpace(plans); err != nil {
		return err
	}
	for _, plan := range plans {
		if err = s.ensureArtifact(ctx, plan); err != nil {
			return err
		}
	}
	entries := make([]activeProvider, 0, len(s.inputs.Providers))
	for _, provider := range s.inputs.Providers {
		entry, assembleErr := s.assembleDistribution(ctx, provider)
		if assembleErr != nil {
			return assembleErr
		}
		entries = append(entries, entry)
	}
	if err = ctx.Err(); err != nil {
		return fmt.Errorf("finish Provider installation: %w", err)
	}
	marker = s.distributionMarker()
	if err = s.publishDistribution(entries, marker); err != nil {
		return err
	}
	return s.finishDistribution(ctx, &marker)
}

func (s *syncer) finishDistribution(ctx context.Context, marker *readyMarker) error {
	assets := s.distributionAssets()
	if err := s.syncCompressed(ctx, assets); err != nil {
		return err
	}
	return s.cleanupDistribution(marker, assetDigestSet(assets))
}

func (s *syncer) distributionAssets() []activeAsset {
	assets := make([]activeAsset, 0)
	for _, provider := range s.inputs.Providers {
		bundle := filepath.Join(s.root, "installed", filepath.FromSlash(installationPath(provider)))
		for _, file := range provider.Files {
			assets = append(assets, activeAsset{
				path:      file.Path,
				diskPath:  filepath.Join(bundle, filepath.FromSlash(file.Path)),
				sha256:    file.SHA256,
				sizeBytes: file.SizeBytes,
			})
		}
	}
	return assets
}

func (s *syncer) publishDistribution(entries []activeProvider, marker readyMarker) error {
	path := filepath.Join(s.root, "ready.json")
	previous, readErr := os.ReadFile(path)
	if readErr != nil && !os.IsNotExist(readErr) {
		return fmt.Errorf("read previous completion marker: %w", readErr)
	}
	if err := writeJSON(path, marker); err != nil {
		return err
	}
	if err := s.writeActive(entries); err != nil {
		var restoreErr error
		if readErr == nil {
			restoreErr = writeAtomic(path, previous)
		} else {
			restoreErr = os.Remove(path)
		}
		return errors.Join(err, restoreErr)
	}
	return nil
}

func (s *syncer) distributionMarker() readyMarker {
	marker := readyMarker{
		SchemaVersion: 1, InputsSHA256: s.inputs.Digest,
		CompletedAtMs: s.options.Now().UnixMilli(), Descriptors: s.descriptors,
	}
	for _, provider := range s.inputs.Providers {
		hashes := map[string]bool{}
		for _, file := range provider.Files {
			hashes[s.artifactByID(file.ArtifactID).SHA256] = true
		}
		for _, hash := range s.providerDescriptors[provider.ProviderID] {
			hashes[hash] = true
		}
		names := make([]string, 0, len(hashes))
		for hash := range hashes {
			names = append(names, hash)
		}
		slices.Sort(names)
		marker.Providers = append(marker.Providers, readyProvider{
			ProviderID: provider.ProviderID, ProviderVersion: provider.ProviderVersion, BundleSHA256: provider.BundleSHA256,
			InstallationPath: installationPath(provider), Artifacts: names,
		})
	}
	return marker
}

func sameReadyDependencies(marker, expected readyMarker) bool {
	if !slices.Equal(marker.Descriptors, expected.Descriptors) || len(marker.Providers) != len(expected.Providers) {
		return false
	}
	for index, provider := range marker.Providers {
		other := expected.Providers[index]
		if provider.ProviderID != other.ProviderID || provider.ProviderVersion != other.ProviderVersion ||
			provider.BundleSHA256 != other.BundleSHA256 || provider.InstallationPath != other.InstallationPath ||
			!slices.Equal(provider.Artifacts, other.Artifacts) || !slices.Equal(provider.Chunks, other.Chunks) {
			return false
		}
	}
	return true
}

func (s *syncer) artifactByID(id string) Artifact {
	for _, artifact := range s.inputs.Artifacts {
		if artifact.ID == id {
			return artifact
		}
	}
	return Artifact{}
}

func (s *syncer) distributionHealthy(plans []artifactPlan) bool {
	start := time.Now()
	defer func() { s.result.QuickCheckElapsed = time.Since(start) }()
	for _, plan := range plans {
		if !artifactComplete(s.cache, plan, s.options.Full) {
			return false
		}
	}
	for _, provider := range s.inputs.Providers {
		root := filepath.Join(s.root, "installed", filepath.FromSlash(installationPath(provider)))
		if _, err := describeDistribution(root, provider); err != nil {
			return false
		}
		for _, file := range provider.Files {
			s.result.CheckedFiles++
			cached := filepath.Join(s.cache, s.artifactByID(file.ArtifactID).SHA256, "files", file.SHA256)
			expected := ChunkFile{Path: file.Path, SHA256: file.SHA256, SizeBytes: file.SizeBytes}
			if !s.fileMatches(filepath.Join(root, filepath.FromSlash(file.Path)), expected, cached) {
				return false
			}
		}
	}
	return true
}

func (s *syncer) distributionSpace(plans []artifactPlan) error {
	var needed int64
	for _, plan := range plans {
		if artifactComplete(s.cache, plan, false) {
			continue
		}
		if needed > maxDistributionInteger-plan.artifact.SizeBytes {
			return ErrSpace
		}
		needed += plan.artifact.SizeBytes
		for _, file := range plan.files {
			if needed > maxDistributionInteger-file.SizeBytes {
				return ErrSpace
			}
			needed += file.SizeBytes
		}
	}
	available, err := freeSpace(s.cache)
	if err != nil {
		return err
	}
	if needed > 0 && available < needed+spaceMargin {
		return fmt.Errorf("need %d bytes, %d available: %w", needed+spaceMargin, available, ErrSpace)
	}
	return nil
}

func describeDistribution(root string, record ProviderRecord) (activeProvider, error) {
	manifest := &ChunkManifest{
		SchemaVersion: 1, ProviderID: record.ProviderID,
		ProviderVersion: record.ProviderVersion, BundleSHA256: record.BundleSHA256,
	}
	files := make([]ChunkFile, 0, len(record.Files))
	for _, file := range record.Files {
		files = append(files, ChunkFile{Path: file.Path, SizeBytes: file.SizeBytes, SHA256: file.SHA256})
	}
	manifest.Chunks = []Chunk{{Files: files}}
	return describeBundle(root, record, manifest)
}

func (s *syncer) assembleDistribution(ctx context.Context, record ProviderRecord) (activeProvider, error) {
	final := filepath.Join(s.root, "installed", filepath.FromSlash(installationPath(record)))
	if entry, err := describeDistribution(final, record); err == nil && s.distributionBundleComplete(final, record) {
		return entry, nil
	}
	staging, err := os.MkdirTemp(s.root, ".bundle-"+record.ProviderID+"-")
	if err != nil {
		return activeProvider{}, fmt.Errorf("create bundle staging: %w", err)
	}
	defer func() { _ = os.RemoveAll(staging) }()
	for _, file := range record.Files {
		if err = ctx.Err(); err != nil {
			return activeProvider{}, fmt.Errorf("assemble Provider: %w", err)
		}
		target := filepath.Join(staging, filepath.FromSlash(file.Path))
		if err = os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return activeProvider{}, fmt.Errorf("create bundle directory: %w", err)
		}
		source := filepath.Join(s.cache, s.artifactByID(file.ArtifactID).SHA256, "files", file.SHA256)
		if err = linkOrCopy(source, target); err != nil {
			return activeProvider{}, err
		}
	}
	entry, err := describeDistribution(staging, record)
	if err != nil {
		return activeProvider{}, err
	}
	if err = os.MkdirAll(filepath.Dir(final), 0o755); err != nil {
		return activeProvider{}, fmt.Errorf("create installed Provider directory: %w", err)
	}
	if err = publishDirectory(staging, final); err != nil {
		return activeProvider{}, err
	}
	return entry, syncDirectory(filepath.Dir(final))
}

func (s *syncer) distributionBundleComplete(root string, record ProviderRecord) bool {
	for _, file := range record.Files {
		installed := filepath.Join(root, filepath.FromSlash(file.Path))
		cached := filepath.Join(s.cache, s.artifactByID(file.ArtifactID).SHA256, "files", file.SHA256)
		info, err := os.Lstat(installed)
		if err != nil || !info.Mode().IsRegular() || info.Size() != file.SizeBytes {
			return false
		}
		twin, twinErr := os.Lstat(cached)
		if twinErr == nil && os.SameFile(info, twin) {
			continue
		}
		if hashFile(installed) != file.SHA256 {
			return false
		}
	}
	return true
}

func publishDirectory(staging, final string) error {
	old := final + ".retired"
	if exists(final) {
		if err := os.Rename(final, old); err != nil {
			return fmt.Errorf("retire damaged Provider data: %w", err)
		}
	}
	if err := os.Rename(staging, final); err != nil {
		if exists(old) {
			_ = os.Rename(old, final)
		}
		return fmt.Errorf("publish Provider data: %w", err)
	}
	if err := os.RemoveAll(old); err != nil {
		return fmt.Errorf("remove retired Provider data: %w", err)
	}
	return nil
}

func (s *syncer) cleanupDistribution(marker *readyMarker, keepCompressed map[string]bool) error {
	keep := map[string]bool{}
	if err := keepMarkerArtifacts(*marker, keep); err != nil {
		return err
	}
	bundles := map[string]map[string]bool{}
	for _, provider := range marker.Providers {
		for _, hash := range provider.Artifacts {
			keep[hash] = true
		}
		if bundles[provider.ProviderID] == nil {
			bundles[provider.ProviderID] = map[string]bool{}
		}
		bundles[provider.ProviderID][provider.BundleSHA256] = true
	}
	removed, err := s.cleanupDistributionCache(marker, keep)
	if err != nil {
		return err
	}
	s.result.RemovedArtifacts = removed
	directories, err := os.ReadDir(filepath.Join(s.root, "installed"))
	if err != nil {
		return fmt.Errorf("read installed Providers: %w", err)
	}
	for _, directory := range directories {
		directoryRoot := filepath.Join(s.root, "installed", directory.Name())
		s.result.RemovedBundles += s.removeUnreferenced(directoryRoot, bundles[directory.Name()], true)
	}
	if s.options.Mode == ModeProduction {
		s.result.RemovedChunks = s.removeUnreferenced(filepath.Join(s.root, "chunks"), map[string]bool{}, true)
		s.removeUnreferenced(filepath.Join(s.root, "manifests"), map[string]bool{}, false)
	}
	s.result.RemovedCompressed = CleanupCompressed(s.root, keepCompressed)
	return collectResolvedPlans(s.root, map[string]bool{marker.InputsSHA256 + ".json": true})
}

func (s *syncer) cleanupDistributionCache(marker *readyMarker, keep map[string]bool) (int, error) {
	if s.options.Mode == ModeTooling {
		if err := registerCacheRoot(s.cache, s.root); err != nil {
			return 0, err
		}
		return collectRegisteredArtifacts(s.cache, nil)
	}
	removed := s.removeUnreferenced(s.cache, keep, true)
	return removed, collectResolvedPlans(s.cache, map[string]bool{marker.InputsSHA256 + ".json": true})
}

var providerMediaTypes = map[string]string{
	".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
	".wasm": "application/wasm", ".zip": "application/zip", ".7z": "application/x-7z-compressed",
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
	".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".ogg": "audio/ogg",
	".mp3": "audio/mpeg", ".wav": "audio/wav", ".woff": "font/woff", ".woff2": "font/woff2",
}

func mediaType(value string) string {
	if value == "assets/jsbeeb/site/index.html" || value == "assets/apple2js/site/index.html" {
		return "text/html; charset=utf-8"
	}
	if media, ok := providerMediaTypes[filepath.Ext(value)]; ok {
		return media
	}
	lower := strings.ToLower(value)
	if strings.HasSuffix(lower, ".md") || strings.HasSuffix(lower, ".rb") || strings.HasSuffix(lower, ".txt") ||
		filepath.Base(value) == "LICENSE" || filepath.Base(value) == "COPYING" {
		return "text/plain; charset=utf-8"
	}
	return "application/octet-stream"
}
