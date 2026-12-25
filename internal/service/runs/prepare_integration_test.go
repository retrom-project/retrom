//go:build integration

package runs

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/runtimeclient"
	"retrom/internal/storage"
	"retrom/internal/testsupport"
)

const originalOptions = `{"difficulty":"original"}`

func TestLaunchAndRestoreOptionsShareOneSaveProjection(t *testing.T) {
	t.Parallel()
	f, s, detail, directory := launchPreparationFixture(t)
	input := model.RunInput{GameID: f.Game.ID, Purpose: "play"}
	ordinary, noSave, noTranslation, err := s.prepare(t.Context(), f.Principal, input, detail, directory)
	if noTranslation != nil {
		t.Fatalf("unexpected translation=%+v", noTranslation)
	}
	assertOrdinaryPreparation(t, s.Runtime.Root, ordinary, noSave, err)
	save := model.Save{
		ID: uuid.NewString(), UserID: f.Principal.User.ID, Game: detail.Game, Kind: "checkpoint",
		Name: "Original options", StorageKey: "saves/original", PayloadHash: "original-payload",
		SizeBytes: 10, LastCommitID: uuid.NewString(), Extinfo: model.Extinfo{
			CoreID: ordinary.CoreID, ProviderID: ordinary.ProviderID, TargetID: ordinary.TargetID,
			CoreFingerprint: "old-core-fingerprint", ROMHash: ordinary.ROMHash,
			CheckpointFormat: ordinary.Checkpoint.WriteFormat, Content: json.RawMessage(`{"kind":"SINGLE_FILE",` +
				`"entryFile":"game.nes"}`), RuntimeOptions: json.RawMessage(originalOptions),
		},
	}
	if err = f.Repository.WriteSave(t.Context(), save, 2000, true); err != nil {
		t.Fatal(err)
	}
	input.SaveID, input.CoreID = save.ID, "different-requested-core"
	prepared, projection, translation, err := s.prepare(t.Context(), f.Principal, input, detail, directory)
	if err != nil || projection == nil || translation != nil || string(prepared.TargetOptions) != originalOptions ||
		prepared.CoreID != save.Extinfo.CoreID {
		t.Fatalf("restored options=%s save=%v translation=%v error=%v", prepared.TargetOptions, projection, translation, err)
	}
	assertSavedContext(t, recordedPrepare(t, s.Runtime.Root), save.Extinfo)
	// A concurrent overwrite between preparation and envelope assembly must not
	// combine the previous context with a second read of the replacement payload.
	replacement := save
	replacement.Version, replacement.PayloadHash = 1, "replacement-payload"
	replacement.StorageKey, replacement.LastCommitID = "saves/replacement", uuid.NewString()
	replacement.Extinfo.RuntimeOptions = json.RawMessage(`{"difficulty":"replacement"}`)
	if err = f.Repository.WriteSave(t.Context(), replacement, 3000, false); err != nil {
		t.Fatal(err)
	}
	run := Context{
		Run:    model.Run{ID: uuid.NewString(), GameID: f.Game.ID, Purpose: "play"},
		UserID: f.Principal.User.ID, Indexes: make(map[string][]Blob), Checkpoint: prepared.Checkpoint,
	}
	if err = s.envelope(t.Context(), &run, detail, prepared, projection, translation, "SINGLE"); err != nil {
		t.Fatal(err)
	}
	assertFrozenRestore(t, run.Run, save)
	assertPreparationWrites(t, f, detail, replacement)
}

func TestActiveTranslationAttachesBlobWithoutChangingROMHash(t *testing.T) {
	t.Parallel()
	f, s, detail, directory := launchPreparationFixture(t)
	trID := uuid.NewString()
	record := model.GameTranslation{
		ID: trID, GameID: f.Game.ID, CoreID: directory.DefaultCoreID, Engine: "softpal",
		Name: "简中翻译", Language: "zh-Hans",
		StorageKey: "games/" + f.Game.ID + "/" + trID, SizeBytes: 42, SHA256: hex.EncodeToString(make([]byte, 32)),
		TotalEntries: 2, TranslatedEntries: 2, Enabled: true, Version: 1,
		CreatedByUserID: f.Principal.User.ID, CreatedAtMs: 2000, UpdatedAtMs: 2000,
	}
	if err := f.Repository.InsertGameTranslation(t.Context(), record, true, 2000); err != nil {
		t.Fatal(err)
	}
	input := model.RunInput{GameID: f.Game.ID, Purpose: "play"}
	prepared, _, active, err := s.prepare(t.Context(), f.Principal, input, detail, directory)
	if err != nil || active == nil || active.ID != trID || prepared.ROMHash != detail.Game.ContentHash {
		t.Fatalf("prepared=%+v active=%+v err=%v", prepared, active, err)
	}
	run := Context{
		Run:    model.Run{ID: uuid.NewString(), GameID: f.Game.ID, Purpose: "play"},
		UserID: f.Principal.User.ID, Indexes: make(map[string][]Blob), Checkpoint: prepared.Checkpoint,
	}
	if err = s.envelope(t.Context(), &run, detail, prepared, nil, active, "SINGLE"); err != nil {
		t.Fatal(err)
	}
	var env struct {
		Resources []struct {
			Role   string `json:"role"`
			Kind   string `json:"kind"`
			URL    string `json:"url"`
			SHA256 string `json:"sha256"`
		} `json:"resources"`
	}
	if err = json.Unmarshal(run.Run.Envelope, &env); err != nil {
		t.Fatal(err)
	}
	if len(env.Resources) != 1 || env.Resources[0].Role != "translation" || env.Resources[0].Kind != "ROM_BLOB" ||
		env.Resources[0].SHA256 != record.SHA256 {
		t.Fatalf("envelope resources=%+v", env.Resources)
	}
	assertJSONTranslationRunBlob(t, run.Files, record)
}

func assertJSONTranslationRunBlob(t *testing.T, blobs []Blob, record model.GameTranslation) {
	t.Helper()
	if len(blobs) != 1 || blobs[0].Key != record.StorageKey || !blobs[0].Compressible ||
		blobs[0].CacheSourceSHA256 != record.SHA256 || blobs[0].CacheVariantPrefix != "json" {
		t.Fatalf("runFiles=%+v", blobs)
	}
}

func TestActiveTranslationDeliversPrecompiledRthkAndSkipsEmpty(t *testing.T) {
	t.Parallel()
	f, s, detail, directory := launchPreparationFixture(t)
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	s.Storage = store

	payload := []byte(`{"format":"retrom-vn-translation-v1","engine":"softpal","entries":[{"original":"Hi","translation":"你好"}]}`)
	written, err := store.Write(t.Context(), "games", f.Game.ID, bytes.NewReader(payload), 1024*1024)
	if err != nil {
		t.Fatal(err)
	}
	base := model.GameTranslation{
		ID: uuid.NewString(), GameID: f.Game.ID, CoreID: directory.DefaultCoreID, Engine: "softpal",
		Name: "简中翻译", Language: "zh-Hans", StorageKey: written.Key, SizeBytes: written.Size, SHA256: written.SHA256,
		TotalEntries: 1, TranslatedEntries: 1, Enabled: true, Version: 1,
		CreatedByUserID: f.Principal.User.ID, CreatedAtMs: 2000, UpdatedAtMs: 2000,
	}
	assertRthkRunDelivery(t, f, s, detail, directory, base)
	assertTyranoRunDelivery(t, f, s, detail, directory, base)
	assertEmptyTranslationSkipped(t, f, s, detail, directory, base)
}

func assertRthkRunDelivery(
	t *testing.T, f testsupport.Fixture, s *Service, detail model.GameDetail, directory model.Directory,
	record model.GameTranslation,
) {
	t.Helper()
	if err := f.Repository.InsertGameTranslation(t.Context(), record, true, 2000); err != nil {
		t.Fatal(err)
	}
	prepared, _, delivery, err := s.prepare(t.Context(), f.Principal, model.RunInput{GameID: f.Game.ID, Purpose: "play"}, detail, directory)
	if err != nil || delivery == nil || delivery.LogicalKey != "translations/"+record.ID+".rthk" ||
		prepared.ROMHash != detail.Game.ContentHash {
		t.Fatalf("rthk prepare=(%+v, %+v, %v)", prepared, delivery, err)
	}
	run := Context{
		Run:    model.Run{ID: uuid.NewString(), GameID: f.Game.ID, Purpose: "play"},
		UserID: f.Principal.User.ID, Indexes: make(map[string][]Blob), Checkpoint: prepared.Checkpoint,
	}
	if err = s.envelope(t.Context(), &run, detail, prepared, nil, delivery, "SINGLE"); err != nil {
		t.Fatal(err)
	}
	wantKey, err := model.TranslationCacheKey(model.TranslationTextHookVariant, record.SHA256)
	if err != nil {
		t.Fatal(err)
	}
	assertRthkBlobFields(t, run.Files, record.ID, wantKey, record.SHA256)
}

func assertRthkBlobFields(t *testing.T, blobs []Blob, trID, wantKey, sourceSHA string) {
	t.Helper()
	if len(blobs) != 1 || blobs[0].Key != wantKey || blobs[0].Filename != trID+".rthk" ||
		blobs[0].MediaType != "application/octet-stream" || !blobs[0].Compressible ||
		blobs[0].CacheSourceSHA256 != sourceSHA || blobs[0].CacheVariantPrefix != model.TranslationTextHookVariant ||
		blobs[0].SHA256 == sourceSHA {
		t.Fatalf("unexpected rthk run blob=%+v", blobs)
	}
}

func assertTyranoRunDelivery(
	t *testing.T, f testsupport.Fixture, s *Service, detail model.GameDetail, directory model.Directory,
	base model.GameTranslation,
) {
	t.Helper()
	tyranoRec := base
	tyranoRec.ID, tyranoRec.Engine = uuid.NewString(), "tyranoscript"
	if err := f.Repository.InsertGameTranslation(t.Context(), tyranoRec, true, 3000); err != nil {
		t.Fatal(err)
	}
	_, _, delivery, err := s.prepare(t.Context(), f.Principal, model.RunInput{GameID: f.Game.ID, Purpose: "play"}, detail, directory)
	if err != nil || delivery == nil || !strings.HasSuffix(delivery.LogicalKey, ".json") ||
		delivery.VariantPrefix != "json" || delivery.MediaType != "application/json" {
		t.Fatalf("tyranoscript delivery=(%+v, %v)", delivery, err)
	}
}

func assertEmptyTranslationSkipped(
	t *testing.T, f testsupport.Fixture, s *Service, detail model.GameDetail, directory model.Directory,
	base model.GameTranslation,
) {
	t.Helper()
	emptyRec := base
	emptyRec.ID, emptyRec.TranslatedEntries, emptyRec.TranslatedSpeakers = uuid.NewString(), 0, 0
	if err := f.Repository.InsertGameTranslation(t.Context(), emptyRec, true, 4000); err != nil {
		t.Fatal(err)
	}
	prepared, _, delivery, err := s.prepare(t.Context(), f.Principal, model.RunInput{GameID: f.Game.ID, Purpose: "play"}, detail, directory)
	if err != nil || delivery != nil || len(prepared.Resources) != 0 {
		t.Fatalf("empty translation should not attach: delivery=%+v resources=%+v err=%v",
			delivery, prepared.Resources, err)
	}
}

func launchPreparationFixture(t *testing.T) (testsupport.Fixture, *Service, model.GameDetail, model.Directory) {
	t.Helper()
	f := testsupport.Library(t)
	f.Game.Input.RuntimeConfig = json.RawMessage(`{"content":{"kind":"SINGLE_FILE","entryFile":"game.nes"},` +
		`"cores":{"fceumm":{"options":{"difficulty":"current"}}}}`)
	f.Publish(t)
	client, _ := prepareRuntimeFixture(t)
	s := &Service{Repository: f.Repository, Runtime: client}
	detail, err := f.Repository.GameRuntimeDetail(t.Context(), f.Principal.User.ID, f.Game.ID, "published")
	if err != nil {
		t.Fatal(err)
	}
	directory, err := f.Repository.Directory(t.Context(), f.DirectoryID)
	if err != nil {
		t.Fatal(err)
	}
	return f, s, detail, directory
}

func assertOrdinaryPreparation(t *testing.T, root string, prepared runtimeclient.Prepared, save *model.Save, err error) {
	t.Helper()
	if err != nil || save != nil || string(prepared.TargetOptions) != `{"difficulty":"current"}` {
		t.Fatalf("ordinary options=%s save=%v error=%v", prepared.TargetOptions, save, err)
	}
	if _, exists := recordedPrepare(t, root)["savedContext"]; exists {
		t.Fatal("ordinary launch sent a saved context")
	}
}

func assertPreparationWrites(t *testing.T, f testsupport.Fixture, detail model.GameDetail, replacement model.Save) {
	t.Helper()
	current, err := f.Repository.Save(t.Context(), f.Principal.User.ID, replacement.ID)
	if err != nil || current.Version != 2 || current.PayloadHash != replacement.PayloadHash {
		t.Fatalf("replacement not committed: save=%+v error=%v", current, err)
	}
	after, err := f.Repository.GameDetail(t.Context(), f.Principal.User.ID, f.Game.ID, "published")
	if err != nil || after.Game.Version != detail.Game.Version || after.Game.ContentHash != detail.Game.ContentHash {
		t.Fatalf("run preparation mutated game: game=%+v error=%v", after.Game, err)
	}
	if count, countErr := f.Repository.Count(t.Context(), "SELECT count(*) FROM scan_progress_tab"); countErr != nil || count != 0 {
		t.Fatalf("run preparation wrote scan state: count=%d error=%v", count, countErr)
	}
}

func assertFrozenRestore(t *testing.T, run model.Run, original model.Save) {
	t.Helper()
	if run.Save == nil || run.Save.Version != 1 || run.Save.PayloadHash != original.PayloadHash ||
		run.Save.RestoreWarning != "core_changed" || run.Extinfo.CoreFingerprint == original.Extinfo.CoreFingerprint ||
		string(run.Extinfo.RuntimeOptions) != originalOptions {
		t.Fatalf("mixed restore projection: save=%+v options=%s", run.Save, run.Extinfo.RuntimeOptions)
	}
	var envelope struct {
		TargetOptions json.RawMessage `json:"targetOptions"`
		Restore       struct {
			SHA256 string `json:"sha256"`
		} `json:"restore"`
	}
	if err := json.Unmarshal(run.Envelope, &envelope); err != nil {
		t.Fatal(err)
	}
	if string(envelope.TargetOptions) != originalOptions || envelope.Restore.SHA256 != original.PayloadHash {
		t.Fatalf("mixed restore envelope: %s", run.Envelope)
	}
}

func assertSavedContext(t *testing.T, request map[string]json.RawMessage, expected model.Extinfo) {
	t.Helper()
	var actual model.Extinfo
	if err := json.Unmarshal(request["savedContext"], &actual); err != nil {
		t.Fatal(err)
	}
	want, err := json.Marshal(expected)
	if err != nil {
		t.Fatal(err)
	}
	got, err := json.Marshal(actual)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(want) {
		t.Fatalf("saved context changed: actual=%s expected=%s", got, want)
	}
}

func recordedPrepare(t *testing.T, root string) map[string]json.RawMessage {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(root, "prepare-input.json"))
	if err != nil {
		t.Fatal(err)
	}
	var request map[string]json.RawMessage
	if err = json.Unmarshal(raw, &request); err != nil {
		t.Fatal(err)
	}
	return request
}

func prepareRuntimeFixture(t *testing.T) (*runtimeclient.Client, string) {
	t.Helper()
	root := t.TempDir()
	writePrepareFile(t, root, "dist/runtime/index.js", []byte("test runtime tool entry"))
	writePrepareFile(t, root, "scripts/runtime-cli.mjs", []byte(prepareWorker))
	fingerprint := hex.EncodeToString(make([]byte, 32))
	provider := runtimeclient.Provider{
		ProviderID: "emulatorjs", ProviderVersion: "test", BundleSHA256: fingerprint,
		ModuleSHA256: fingerprint, InstallationPath: "emulatorjs/" + fingerprint,
	}
	installed := filepath.Join(root, "providers/installed", provider.InstallationPath)
	files := map[string][]byte{
		"provider.json":             []byte(`{"providerId":"emulatorjs","targets":[{"id":"fceumm"}]}`),
		"runtime-fingerprints.json": []byte(`{"targets":{"fceumm":{"fingerprint":"` + fingerprint + `"}}}`),
	}
	entries := make([]map[string]any, 0, len(files))
	for name, raw := range files {
		writePrepareFile(t, installed, name, raw)
		hash := sha256.Sum256(raw)
		entries = append(entries, map[string]any{"path": name, "sha256": hex.EncodeToString(hash[:]), "sizeBytes": len(raw)})
	}
	writePrepareJSON(t, installed, "integrity.json", map[string]any{"files": entries})
	writePrepareJSON(t, root, "providers/active.json", map[string]any{"providers": []runtimeclient.Provider{provider}})
	client, err := runtimeclient.Open(t.Context(), root, "python3", filepath.Join(root, "providers"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	return client, root
}

func writePrepareJSON(t *testing.T, root, name string, value any) {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	writePrepareFile(t, root, name, raw)
}

func writePrepareFile(t *testing.T, root, name string, raw []byte) {
	t.Helper()
	full := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Dir(full), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, raw, 0o600); err != nil {
		t.Fatal(err)
	}
}

// The child models only the runtime IPC boundary, not core execution. Runtime's
// own tests verify content/options interpretation and identity rejection.
const prepareWorker = `import hashlib, json, pathlib, sys
root = pathlib.Path(__file__).resolve().parent.parent
for line in sys.stdin:
    request = json.loads(line)
    command, value = request['command'], request['input']
    if command == 'catalog':
        result = {'cores': [], 'platforms': [], 'bindings': [], 'providers': [], 'biosRequirements': []}
    elif command == 'compile-translation-hook':
        raw = pathlib.Path(value['inputPath']).read_bytes()
        hook = b'RTXTTHK1' + raw
        pathlib.Path(value['outputPath']).write_bytes(hook)
        result = {'format': 'rtxtthk1', 'sizeBytes': len(hook), 'sha256': hashlib.sha256(hook).hexdigest()}
    elif command == 'prepare':
        (root / 'prepare-input.json').write_text(json.dumps(value))
        saved = value.get('savedContext')
        core = value.get('coreId', value['directory']['defaultCoreId'])
        config = value['config']
        options = saved['runtimeOptions'] if saved else config['cores'][core]['options']
        content = saved['content'] if saved else config['content']
        resources = []
        if value.get('translation'):
            resources.append({'role': 'translation', 'kind': 'ROM_BLOB', 'ordinal': 0, 'files': [value['translation']['logicalKey']]})
        result = {'coreId': core, 'providerId': 'emulatorjs', 'targetId': core,
            'coreFingerprint': value['fingerprints']['emulatorjs/' + core],
            'romHash': value['files'][0]['sha256'], 'config': {'content': content},
            'targetOptions': options, 'capabilities': {}, 'resources': resources, 'biosRequirements': [],
            'checkpoint': {'writeFormat': 'state', 'readFormats': ['state'], 'maxBytes': 1024, 'semantics': 'INSTANT'}}
    elif command == 'restorable':
        result = {'restorable': value['current']['runtimeOptions'] == value['context']['runtimeOptions'], 'reason': None, 'warning': 'CORE_CHANGED' if value['current']['coreFingerprint'] != value['context']['coreFingerprint'] else None}
    else:
        raise ValueError(command)
    print(json.dumps({'id': request['id'], 'result': result}, separators=(',', ':')), flush=True)
`
