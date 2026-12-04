package providersync

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestReleasedChunkInputsRejectDistributionOnlyFields(t *testing.T) {
	release := writeRelease(t, "1.0.0", map[string]string{"a": "core-a"})
	raw, err := os.ReadFile(release.inputs)
	if err != nil {
		t.Fatal(err)
	}
	for _, scope := range []string{"root", "provider"} {
		t.Run(scope, func(t *testing.T) {
			var value map[string]any
			if decodeErr := json.Unmarshal(raw, &value); decodeErr != nil {
				t.Fatal(decodeErr)
			}
			if scope == "root" {
				value["artifacts"] = nil
			} else {
				providers, ok := value["providers"].([]any)
				if !ok || len(providers) != 1 {
					t.Fatal("invalid fixture providers")
				}
				provider, ok := providers[0].(map[string]any)
				if !ok {
					t.Fatal("invalid fixture provider")
				}
				provider["files"] = nil
			}
			encoded, encodeErr := json.Marshal(value)
			if encodeErr != nil {
				t.Fatal(encodeErr)
			}
			path := filepath.Join(t.TempDir(), "runtime-inputs.json")
			writeFile(t, path, encoded)
			if _, loadErr := LoadInputs(path); !errors.Is(loadErr, ErrInputsInvalid) {
				t.Fatalf("distribution fields changed the released chunk schema: %v", loadErr)
			}
		})
	}
}

func TestDistributionSourceAcceptsLockedUnicodeAssetName(t *testing.T) {
	root := t.TempDir()
	name := "core-测试.data"
	writeFile(t, filepath.Join(root, name), []byte("locked core bytes"))
	source, err := NewSource(root, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	reader, err := source.Fetch(context.Background(), name)
	if err != nil {
		t.Fatal(err)
	}
	contents, readErr := io.ReadAll(reader)
	if closeErr := reader.Close(); readErr != nil || closeErr != nil {
		t.Fatal(errors.Join(readErr, closeErr))
	}
	if string(contents) != "locked core bytes" {
		t.Fatalf("unexpected bytes: %q", contents)
	}
}
