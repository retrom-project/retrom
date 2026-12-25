package runtimeclient

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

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
