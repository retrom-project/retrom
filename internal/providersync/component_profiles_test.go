package providersync

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestComponentProfileRejectsAmbiguousAndUnsafeMappings(t *testing.T) {
	valid := `{"schemaVersion":1,"providerId":"emulatorjs","components":[{"id":"core","assets":[{"asset":"core.zip","format":"zip","mounts":[{"memberPrefix":"package","pathPrefix":"assets/core"}]}]}]}`
	provider := ProviderRecord{ProviderID: "emulatorjs", Components: []string{"core"}}
	for _, raw := range []string{
		strings.Replace(valid, `"assets/core"`, `"assets/core/"`, 1),
		strings.Replace(valid, `"package"`, `"../package"`, 1),
		strings.Replace(valid, `"memberPrefix":"package"`, `"memberPrefix":"package","unexpected":true`, 1),
		strings.Replace(valid, `"pathPrefix":"assets/core"}`, `"pathPrefix":"assets/core"},{"member":"other","path":"assets/core/file.wasm"}`, 1),
	} {
		if _, err := parseComponentProfiles([]byte(raw), provider); err == nil {
			t.Fatal("unsafe or ambiguous profile accepted")
		}
	}
	profile, err := parseComponentProfiles([]byte(valid), provider)
	if err != nil {
		t.Fatal(err)
	}
	rule := profile.Components[0].Assets[0]
	matches, err := rule.inverse("assets/core/main.wasm")
	if err != nil || len(matches) != 1 || *matches[0] != "package/main.wasm" {
		t.Fatal("directory mapping failed", matches, err)
	}
	if matches, err = rule.inverse("assets/core-other/main.wasm"); err != nil || len(matches) != 0 {
		t.Fatal("prefix matched across a directory boundary", matches, err)
	}
}

func TestComponentPublishedIndexesAreCheckedButMayBeIncomplete(t *testing.T) {
	file := integrityFile{Path: "assets/core/extra.wasm", SHA256: digest([]byte("extra")), SizeBytes: 5}
	member := "package/extra.wasm"
	asset := componentAsset{Members: map[string]integrityFile{}, CompleteMembers: true}
	if asset.matchesMember(&member, file) {
		t.Fatal("complete index omitted a selected member")
	}
	asset.CompleteMembers = false
	if !asset.matchesMember(&member, file) {
		t.Fatal("an incomplete historical index cannot exclude authenticated Provider files")
	}
	asset.Members[member] = integrityFile{SHA256: strings.Repeat("0", 64), SizeBytes: 5}
	if asset.matchesMember(&member, file) {
		t.Fatal("a known contradictory member identity was ignored")
	}
}

func TestCompactInvalidOwnProfilePreservesPreviousInstallation(t *testing.T) {
	first := compactRelease(t, "1.0.0", map[string]string{"core": "old"})
	second := compactRelease(t, "1.0.1", map[string]string{"core": "new"})
	root := t.TempDir()
	options := Options{Inputs: first.inputs, Root: root, Source: first.dir, Mode: ModeProduction}
	if _, err := Sync(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(filepath.Join(root, "active.json"))
	if err != nil {
		t.Fatal(err)
	}
	var manifest Inputs
	readFixtureJSON(t, second.inputs, &manifest)
	provider := &manifest.Providers[0]
	own := unpackFixtureTar(t, second.artifacts[provider.Package.SHA256])
	// Transport is authentic, but the profile bytes contradict the Provider's
	// authenticated integrity. This must fail before replacing active/ready.
	own["component-profiles.json"] = []byte(`{"schemaVersion":1}`)
	archive := distributionTar(t, own)
	provider.Package.SHA256, provider.Package.SizeBytes = digest(archive), int64(len(archive))
	writeFile(t, filepath.Join(second.dir, digest(archive)), archive)
	var top map[string]any
	readFixtureJSON(t, second.inputs, &top)
	fixtureObject(t, fixtureArray(t, top["providers"])[0])["package"] = provider.Package
	writeFixtureJSON(t, second.inputs, top)
	options.Inputs, options.Source = second.inputs, second.dir
	if _, err = Sync(context.Background(), options); err == nil {
		t.Fatal("own profile not authenticated")
	}
	after, err := os.ReadFile(filepath.Join(root, "active.json"))
	if err != nil || string(before) != string(after) {
		t.Fatal("invalid profile changed active", err)
	}
}
