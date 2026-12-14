package runtimeclient

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAssetDigestAndActiveDigests(t *testing.T) {
	t.Parallel()
	providerRoot := t.TempDir()
	bundle := strings.Repeat("a", 64)
	installDir := filepath.Join(providerRoot, "installed", "retrom-runtime", bundle)
	if err := os.MkdirAll(filepath.Join(installDir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	wasm := []byte("formal-wasm-bytes")
	clientJS := []byte("export default {};\n")
	wasmSHA := sha256String(wasm)
	clientSHA := sha256String(clientJS)
	if err := os.WriteFile(filepath.Join(installDir, "assets", "core.wasm"), wasm, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(installDir, "client.mjs"), clientJS, 0o600); err != nil {
		t.Fatal(err)
	}
	integrity, err := json.Marshal(map[string]any{
		"schemaVersion": 1,
		"files": []map[string]any{
			{"path": "assets/core.wasm", "sha256": wasmSHA, "sizeBytes": len(wasm)},
			{"path": "client.mjs", "sha256": clientSHA, "sizeBytes": len(clientJS)},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(installDir, "integrity.json"), integrity, 0o600); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(installDir, "provider.json"), []byte(`{"providerId":"retrom-runtime"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(installDir, "runtime-fingerprints.json"), []byte(`{"targets":{}}`), 0o600); err != nil {
		t.Fatal(err)
	}

	devSHA := strings.Repeat("d", 64)
	client := &Client{
		ProviderRoot: providerRoot,
		Providers:    map[string]Provider{},
		Fingerprints: map[string]string{},
		Assets:       map[string]map[string]bool{},
		AssetDigests: map[string]map[string]string{},
		Overrides: map[string]map[string]DevelopmentAsset{
			"retrom-runtime": {"assets/core.wasm": {Root: providerRoot, Name: devSHA}},
		},
		hashFiles: true,
	}
	err = client.loadProvider(providerRoot, Provider{
		ProviderID:       "retrom-runtime",
		BundleSHA256:     bundle,
		ModuleSHA256:     clientSHA,
		InstallationPath: "retrom-runtime/" + bundle,
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := client.AssetDigest("retrom-runtime", "assets/core.wasm", false); got != wasmSHA {
		t.Fatalf("formal digest = %q, want %q", got, wasmSHA)
	}
	if got := client.AssetDigest("retrom-runtime", "assets/core.wasm", true); got != devSHA {
		t.Fatalf("dev override digest = %q, want %q", got, devSHA)
	}
	if got := client.AssetDigest("retrom-runtime", "client.mjs", true); got != clientSHA {
		t.Fatalf("dev fallback digest = %q, want %q", got, clientSHA)
	}
	if got := client.CompressedAssetRoot(); got != filepath.Join(providerRoot, "compressed") {
		t.Fatalf("CompressedAssetRoot = %q", got)
	}
	active := client.ActiveAssetDigests()
	for _, want := range []string{wasmSHA, clientSHA, devSHA} {
		if !active[want] {
			t.Errorf("ActiveAssetDigests missing %s", want)
		}
	}
}

func sha256String(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}
