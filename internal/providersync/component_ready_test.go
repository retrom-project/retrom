package providersync

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestReadyArtifactsDeclareOnlyEachProvidersDescriptorDependencies(t *testing.T) {
	frontend, core := strings.Repeat("a", 64), strings.Repeat("b", 64)
	compact := &Inputs{Components: []Component{
		{ID: "frontend", Descriptor: ComponentDescriptor{SHA256: frontend}},
		{ID: "core", Descriptor: ComponentDescriptor{SHA256: core}},
	}, Providers: []ProviderRecord{
		{ProviderID: "emulatorjs", Components: []string{"frontend"}},
		{ProviderID: "retrom-runtime", Components: []string{"core"}},
	}}
	s := &syncer{
		inputs: &Inputs{Providers: compact.Providers}, providerDescriptors: componentProviderDescriptors(compact),
		descriptors: componentDescriptorHashes(compact), options: Options{Now: time.Now},
	}
	marker := s.distributionMarker()
	if !slices.Equal(marker.Providers[0].Artifacts, []string{frontend}) ||
		!slices.Equal(marker.Providers[1].Artifacts, []string{core}) {
		t.Fatalf("descriptor dependencies escaped their Provider ownership: %+v", marker)
	}
}

func TestSamePinSyncReconcilesReadyDependenciesBeforeGC(t *testing.T) {
	f := compactRelease(t, "1.0.0", map[string]string{"core": "data"})
	root := t.TempDir()
	options := Options{Inputs: f.inputs, Root: root, Source: f.dir, Mode: ModeProduction}
	if _, err := Sync(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	inputs, err := LoadInputs(f.inputs)
	if err != nil {
		t.Fatal(err)
	}
	var marker readyMarker
	readyPath := filepath.Join(root, "ready.json")
	readFixtureJSON(t, readyPath, &marker)
	for index, provider := range marker.Providers {
		for _, hash := range componentProviderDescriptors(inputs)[provider.ProviderID] {
			if !slices.Contains(provider.Artifacts, hash) {
				t.Fatal("descriptor omitted from Provider artifact dependencies")
			}
			marker.Providers[index].Artifacts = slices.DeleteFunc(marker.Providers[index].Artifacts, func(value string) bool { return value == hash })
		}
	}
	writeFixtureJSON(t, readyPath, marker)
	options.Source = "/offline"
	result, err := Sync(context.Background(), options)
	if err != nil || result.Reused || result.DownloadedBytes != 0 {
		t.Fatalf("invalid Ready was not reconciled: %+v %v", result, err)
	}
	assertReadyDescriptorClosure(t, readyPath, inputs)
	before, err := os.ReadFile(readyPath)
	if err != nil {
		t.Fatal(err)
	}
	result, err = Sync(context.Background(), options)
	assertOfflineCompactReuse(t, result, err, 0)
	after, err := os.ReadFile(readyPath)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("healthy warm Ready was rewritten", err)
	}
}

func assertReadyDescriptorClosure(t *testing.T, path string, inputs *Inputs) {
	t.Helper()
	var marker readyMarker
	readFixtureJSON(t, path, &marker)
	for _, provider := range marker.Providers {
		for _, hash := range componentProviderDescriptors(inputs)[provider.ProviderID] {
			if !slices.Contains(provider.Artifacts, hash) {
				t.Fatal("reconciled Ready omitted a descriptor dependency")
			}
		}
	}
}
