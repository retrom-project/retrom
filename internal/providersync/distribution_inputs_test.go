package providersync

import (
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
)

func TestDistributionRejectsUnsafeIdentityAndUnknownFields(t *testing.T) {
	tests := []struct {
		name   string
		mutate func(*testing.T, map[string]any)
	}{
		{"oversized archive", func(t *testing.T, m map[string]any) {
			fixtureObject(t, fixtureArray(t, m["artifacts"])[0])["sizeBytes"] = float64(maxDistributionInteger + 1)
		}},
		{"unsafe install path", func(t *testing.T, m map[string]any) {
			file := fixtureObject(t, fixtureArray(t, fixtureObject(t, fixtureArray(t, m["providers"])[0])["files"])[0])
			file["path"] = "../escape"
		}},
		{"unexpected provider fields", func(t *testing.T, m map[string]any) {
			fixtureObject(t, fixtureArray(t, m["providers"])[0])["chunkManifest"] = map[string]any{}
		}},
		{"floating source", func(t *testing.T, m map[string]any) {
			fixtureObject(t, fixtureObject(t, fixtureArray(t, m["artifacts"])[0])["source"])["tag"] = "latest"
		}},
		{"raw member", func(t *testing.T, m map[string]any) {
			for _, entry := range fixtureArray(t, fixtureObject(t, fixtureArray(t, m["providers"])[0])["files"]) {
				file := fixtureObject(t, entry)
				if file["member"] == nil {
					file["member"] = "unexpected"
					return
				}
			}
		}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			release := distributionRelease(t, "1.0.0", map[string]string{"core": "bytes"})
			raw, err := os.ReadFile(release.inputs)
			if err != nil {
				t.Fatal(err)
			}
			var manifest map[string]any
			if err = json.Unmarshal(raw, &manifest); err != nil {
				t.Fatal(err)
			}
			test.mutate(t, manifest)
			raw, err = json.Marshal(manifest)
			if err != nil {
				t.Fatal(err)
			}
			writeFile(t, release.inputs, raw)
			if _, err = LoadInputs(release.inputs); !errors.Is(err, ErrInputsInvalid) {
				t.Fatalf("invalid manifest accepted: %v", err)
			}
		})
	}
}

func TestDistributionArtifactSafeIntegerBoundary(t *testing.T) {
	artifact := Artifact{ID: "core", Format: "raw", SizeBytes: maxDistributionInteger, SHA256: strings.Repeat("a", 64)}
	if !artifact.valid() {
		t.Fatal("safe integer boundary rejected")
	}
	artifact.SizeBytes++
	if artifact.valid() {
		t.Fatal("unsafe JSON integer accepted")
	}
}

func fixtureObject(t *testing.T, value any) map[string]any {
	t.Helper()
	object, ok := value.(map[string]any)
	if !ok {
		t.Fatal("fixture object required")
	}
	return object
}

func fixtureArray(t *testing.T, value any) []any {
	t.Helper()
	array, ok := value.([]any)
	if !ok {
		t.Fatal("fixture array required")
	}
	return array
}
