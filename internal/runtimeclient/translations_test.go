package runtimeclient

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"retrom/internal/model"
)

func TestTranslationTargetMatchesEngineAndCapability(t *testing.T) {
	t.Parallel()
	var nilClient *Client
	if target, ok := nilClient.TranslationTarget("rpgmaker", "rpgmaker", "RPG_MAKER_PROJECT", "RPGMV"); ok || target != "" {
		t.Fatalf("nil client TranslationTarget = (%q, %t), want (\"\", false)", target, ok)
	}

	providerRaw := json.RawMessage(`{
		"providerId": "retrom-runtime",
		"targets": [
			{"id": "rpgmaker-2000", "inputs": [{"role": "game", "kind": "FILE_TREE"}, {"role": "translation", "kind": "ROM_BLOB"}]},
			{"id": "rpgmaker-2003", "inputs": [{"role": "game", "kind": "FILE_TREE"}, {"role": "translation", "kind": "ROM_BLOB"}]},
			{"id": "rpgmaker-xp", "inputs": [{"role": "game", "kind": "FILE_TREE"}, {"role": "translation", "kind": "ROM_BLOB"}]},
			{"id": "rpgmaker-vx", "inputs": [{"role": "game", "kind": "FILE_TREE"}]},
			{"id": "rpgmaker-vx-ace", "inputs": [{"role": "game", "kind": "FILE_TREE"}, {"role": "translation", "kind": "ROM_BLOB"}]},
			{"id": "rpgmaker-mv", "inputs": [{"role": "game", "kind": "ISOLATED_WEB"}, {"role": "translation", "kind": "ROM_BLOB"}]},
			{"id": "rpgmaker-mz", "inputs": [{"role": "game", "kind": "ISOLATED_WEB"}, {"role": "translation", "kind": "ROM_BLOB"}]},
			{"id": "wolf", "inputs": [{"role": "game", "kind": "FILE_TREE"}, {"role": "translation", "kind": "ROM_BLOB"}]},
			{"id": "nexas", "inputs": [{"role": "game", "kind": "FILE_TREE"}, {"role": "translation", "kind": "ROM_BLOB"}]},
			{"id": "fceumm", "inputs": [{"role": "game", "kind": "ROM_BLOB"}]}
		]
	}`)
	client := &Client{
		Catalog: model.Catalog{Providers: []json.RawMessage{providerRaw}},
		Bindings: []Binding{
			{CoreID: "rpgmaker", ProviderID: "retrom-runtime", TargetID: "rpgmaker-2000", PlatformIDs: []string{"rpgmaker"}, ContentKinds: []string{"RPG_MAKER_PROJECT"}, Engine: "RPG2000"},
			{CoreID: "rpgmaker", ProviderID: "retrom-runtime", TargetID: "rpgmaker-2003", PlatformIDs: []string{"rpgmaker"}, ContentKinds: []string{"RPG_MAKER_PROJECT"}, Engine: "RPG2003"},
			{CoreID: "rpgmaker", ProviderID: "retrom-runtime", TargetID: "rpgmaker-xp", PlatformIDs: []string{"rpgmaker"}, ContentKinds: []string{"RPG_MAKER_PROJECT"}, Engine: "RPGXP"},
			{CoreID: "rpgmaker", ProviderID: "retrom-runtime", TargetID: "rpgmaker-vx", PlatformIDs: []string{"rpgmaker"}, ContentKinds: []string{"RPG_MAKER_PROJECT"}, Engine: "RPGVX"},
			{CoreID: "rpgmaker", ProviderID: "retrom-runtime", TargetID: "rpgmaker-vx-ace", PlatformIDs: []string{"rpgmaker"}, ContentKinds: []string{"RPG_MAKER_PROJECT"}, Engine: "RPGVXACE"},
			{CoreID: "rpgmaker", ProviderID: "retrom-runtime", TargetID: "rpgmaker-mv", PlatformIDs: []string{"rpgmaker"}, ContentKinds: []string{"RPG_MAKER_PROJECT"}, Engine: "RPGMV"},
			{CoreID: "rpgmaker", ProviderID: "retrom-runtime", TargetID: "rpgmaker-mz", PlatformIDs: []string{"rpgmaker"}, ContentKinds: []string{"RPG_MAKER_PROJECT"}, Engine: "RPGMZ"},
			{CoreID: "wolf_web", ProviderID: "retrom-runtime", TargetID: "wolf", PlatformIDs: []string{"wolf"}, ContentKinds: []string{"WOLF_PROJECT"}},
			{CoreID: "opennexas", ProviderID: "retrom-runtime", TargetID: "nexas", PlatformIDs: []string{"nexas"}, ContentKinds: []string{"NEXAS_PROJECT"}},
			{CoreID: "fceumm", ProviderID: "retrom-runtime", TargetID: "fceumm", PlatformIDs: []string{"nes"}, ContentKinds: []string{"SINGLE_FILE"}},
		},
	}

	cases := []struct {
		name          string
		platformID    string
		coreID        string
		contentKind   string
		contentEngine string
		wantTarget    string
		wantOK        bool
	}{
		{"rpg2000", "rpgmaker", "rpgmaker", "RPG_MAKER_PROJECT", "RPG2000", "rpgmaker-2000", true},
		{"rpg2003", "rpgmaker", "rpgmaker", "RPG_MAKER_PROJECT", "RPG2003", "rpgmaker-2003", true},
		{"rpgxp", "rpgmaker", "rpgmaker", "RPG_MAKER_PROJECT", "RPGXP", "rpgmaker-xp", true},
		{"rpgvx_without_translation_input", "rpgmaker", "rpgmaker", "RPG_MAKER_PROJECT", "RPGVX", "", false},
		{"rpgvxace", "rpgmaker", "rpgmaker", "RPG_MAKER_PROJECT", "RPGVXACE", "rpgmaker-vx-ace", true},
		{"rpgmv", "rpgmaker", "rpgmaker", "RPG_MAKER_PROJECT", "RPGMV", "rpgmaker-mv", true},
		{"rpgmz", "rpgmaker", "rpgmaker", "RPG_MAKER_PROJECT", "RPGMZ", "rpgmaker-mz", true},
		{"rpg_missing_engine", "rpgmaker", "rpgmaker", "RPG_MAKER_PROJECT", "", "", false},
		{"rpg_unknown_engine", "rpgmaker", "rpgmaker", "RPG_MAKER_PROJECT", "RPG95", "", false},
		{"rpg_missing_kind", "rpgmaker", "rpgmaker", "", "RPGMV", "", false},
		{"rpg_wrong_kind", "rpgmaker", "rpgmaker", "WOLF_PROJECT", "RPGMV", "", false},
		{"wolf_no_binding_engine", "wolf", "wolf_web", "WOLF_PROJECT", "", "wolf", true},
		{"wolf_empty_kind", "wolf", "wolf_web", "", "", "wolf", true},
		{"nexas_opennexas", "nexas", "opennexas", "NEXAS_PROJECT", "", "nexas", true},
		{"nexas_empty_kind", "nexas", "opennexas", "", "", "nexas", true},
		{"nes_unsupported", "nes", "fceumm", "SINGLE_FILE", "", "", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			gotTarget, gotOK := client.TranslationTarget(tc.platformID, tc.coreID, tc.contentKind, tc.contentEngine)
			if gotTarget != tc.wantTarget || gotOK != tc.wantOK {
				t.Fatalf("TranslationTarget(%q, %q, %q, %q) = (%q, %t), want (%q, %t)",
					tc.platformID, tc.coreID, tc.contentKind, tc.contentEngine, gotTarget, gotOK, tc.wantTarget, tc.wantOK)
			}
		})
	}
}

func TestTranslationIPCValidateCompileAndTimeouts(t *testing.T) {
	t.Parallel()
	if got := commandTimeout("validate-translation-pack"); got != time.Minute {
		t.Fatalf("validate-translation-pack timeout=%v want=1m", got)
	}
	if got := commandTimeout("compile-translation-hook"); got != time.Minute {
		t.Fatalf("compile-translation-hook timeout=%v want=1m", got)
	}

	client := translationIPCClientFixture(t)
	assertValidateTranslationPackIPC(t, client)
	assertCompileTranslationHookIPC(t, client)
}

func translationIPCClientFixture(t *testing.T) *Client {
	t.Helper()
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "scripts"), 0o700); err != nil {
		t.Fatal(err)
	}
	script := `import hashlib, json, pathlib, sys
for line in sys.stdin:
    req = json.loads(line)
    cmd, val = req['command'], req['input']
    if cmd == 'validate-translation-pack':
        runtime_out = val.get('runtimeOutputPath')
        runtime_meta = None
        if runtime_out:
            raw = b'RTXTTHK1\x01\x00\x00\x00' + b'\x00' * 16
            pathlib.Path(runtime_out).write_bytes(raw)
            runtime_meta = {'format': 'rtxtthk1', 'sizeBytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()}
        result = {
            'format': 'retrom-vn-translation-v1',
            'engine': val['engine'],
            'sizeBytes': 10,
            'sha256': 'a' * 64,
            'stats': {'files': 1, 'entries': 1, 'speakers': 0},
            'report': {'inputMode': 'structured', 'totalEntries': 1, 'translatedEntries': 1,
                       'autoFixedEntries': 0, 'totalSpeakers': 0, 'translatedSpeakers': 0,
                       'warningCount': 0, 'warnings': []},
            'runtime': runtime_meta,
        }
    elif cmd == 'compile-translation-hook':
        if pathlib.Path(val['inputPath']).name == 'empty.json':
            result = {'format': None, 'sizeBytes': 0, 'sha256': ''}
        else:
            raw = b'RTXTTHK1' + b'X' * 32
            pathlib.Path(val['outputPath']).write_bytes(raw)
            result = {'format': 'rtxtthk1', 'sizeBytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()}
    else:
        raise ValueError(cmd)
    print(json.dumps({'id': req['id'], 'result': result}), flush=True)
`
	if err := os.WriteFile(filepath.Join(root, "scripts/runtime-cli.mjs"), []byte(script), 0o600); err != nil {
		t.Fatal(err)
	}
	pool := newWorkerPool(t.Context(), root, "python3")
	t.Cleanup(pool.Close)
	return &Client{pool: pool}
}

func assertValidateTranslationPackIPC(t *testing.T, client *Client) {
	t.Helper()
	hookOut := filepath.Join(t.TempDir(), "out.rthk")
	withRuntime, err := client.ValidateTranslationPack(t.Context(), "softpal", "/in.json", "/out.json", hookOut)
	if err != nil || withRuntime.Runtime == nil || withRuntime.Runtime.Format != "rtxtthk1" ||
		withRuntime.Runtime.SizeBytes != 28 {
		t.Fatalf("ValidateTranslationPack with runtimeOutputPath = (%+v, %v)", withRuntime, err)
	}
	withoutRuntime, err := client.ValidateTranslationPack(t.Context(), "tyranoscript", "/in.json", "/out.json", "")
	if err != nil || withoutRuntime.Runtime != nil {
		t.Fatalf("ValidateTranslationPack without runtimeOutputPath = (%+v, %v)", withoutRuntime, err)
	}
}

func assertCompileTranslationHookIPC(t *testing.T, client *Client) {
	t.Helper()
	compiledOut := filepath.Join(t.TempDir(), "compiled.rthk")
	compiled, err := client.CompileTranslationHook(t.Context(), "/nonempty.json", compiledOut)
	if err != nil || compiled.Format != "rtxtthk1" || compiled.SizeBytes != 40 || compiled.SHA256 == "" {
		t.Fatalf("CompileTranslationHook non-empty = (%+v, %v)", compiled, err)
	}
	empty, err := client.CompileTranslationHook(t.Context(), "/empty.json", filepath.Join(t.TempDir(), "none.rthk"))
	if err != nil || empty.Format != "" || empty.SizeBytes != 0 || empty.SHA256 != "" {
		t.Fatalf("CompileTranslationHook empty = (%+v, %v)", empty, err)
	}
}
