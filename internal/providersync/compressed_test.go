package providersync

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/binary"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/andybalholm/brotli"
	"golang.org/x/sync/errgroup"
)

func TestCompressibleAssetPolicy(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		size int64
		want bool
	}{
		{"assets/mame/mame-common.wasm", 1024, true},
		{"assets/scummvm/plugins/libags.so", 4096, true},
		{"client.mjs", 256, true},
		{"assets/loader.js", 2048, true},
		{"assets/mame/mame-build.json", 512, true},
		{"assets/style.css", 512, true},
		{"assets/index.html", 512, true},
		{"assets/icon.svg", 512, true},
		{"assets/fbneo-arcade.dat", 4096, true},
		{"assets/font.ttf", 4096, true},
		{"assets/font.otf", 4096, true},
		{"assets/readme.txt", 512, true},
		{"assets/list.xml", 512, true},
		{"client.mjs", 255, false},
		{"licenses/mame/source.js", 4096, false},
		{"assets/core.data", 4096, false},
		{"assets/core.7z", 4096, false},
		{"assets/core.zip", 4096, false},
		{"assets/core.gz", 4096, false},
		{"assets/core.br", 4096, false},
		{"assets/core.wasm.br", 4096, false},
		{"assets/logo.png", 4096, false},
		{"assets/cover.webp", 4096, false},
		{"assets/scummvm/native/detector", 4096, false},
	}
	for _, tc := range cases {
		if got := CompressibleAsset(tc.name, tc.size); got != tc.want {
			t.Errorf("CompressibleAsset(%q, %d) = %v, want %v", tc.name, tc.size, got, tc.want)
		}
	}
}

func TestDistributionPrecompressVerifyAndUpgradeCleanup(t *testing.T) {
	t.Parallel()
	stablePayload := strings.Repeat("stable-wasm-section-0123456789abcdef", 256)
	changingOld := strings.Repeat("old-mame-core-payload-abcdef01234567", 256)
	changingNew := strings.Repeat("new-mame-core-payload-fedcba76543210", 256)
	incompressible := pseudoRandomPayload(8192)

	first := distributionRelease(t, "1.0.0", map[string]string{
		"stable":   stablePayload,
		"changing": changingOld,
		"random":   incompressible,
	})
	second := distributionRelease(t, "1.0.1", map[string]string{
		"stable":   stablePayload,
		"changing": changingNew,
	})

	root := t.TempDir()
	options := Options{Inputs: first.inputs, Root: root, Source: first.dir, Mode: ModeProduction}
	result, err := Sync(t.Context(), options)
	if err != nil {
		t.Fatal(err)
	}
	if result.CompressedAssets < 2 {
		t.Fatalf("expected precompressed assets on production install, got %+v", result)
	}
	assertNoSidecarsInInstalled(t, filepath.Join(root, "installed"))

	brDir := filepath.Join(root, CompressedDirName, EncodingBrotli)
	stableBR := filepath.Join(brDir, first.coreSHA["stable"])
	randomSkip := filepath.Join(brDir, first.coreSHA["random"]) + skipSuffix

	assertBrotliMatches(t, stableBR, []byte(stablePayload))
	assertBrotliMatches(t, filepath.Join(brDir, first.coreSHA["changing"]), []byte(changingOld))
	if exists(filepath.Join(brDir, first.coreSHA["random"])) || !validSkipMarker(randomSkip) {
		t.Fatalf("incompressible asset should write skip marker only")
	}

	assertCompressedRepeatReuse(t, options, stableBR)
	assertCompressedVerifyRepair(t, root, options, first, stablePayload)
	assertCompressedUpgradeCleanup(t, root, first, second, changingOld, changingNew)
}

func assertCompressedRepeatReuse(t *testing.T, options Options, stableBR string) {
	t.Helper()
	before, err := os.Stat(stableBR)
	if err != nil {
		t.Fatal(err)
	}
	repeatOpts := options
	repeatOpts.Source = "/unavailable"
	repeat, err := Sync(t.Context(), repeatOpts)
	if err != nil || !repeat.Reused || repeat.CompressedAssets != 0 {
		t.Fatalf("warm repeat should reuse precompressed assets: %+v err=%v", repeat, err)
	}
	after, err := os.Stat(stableBR)
	if err != nil || !os.SameFile(before, after) {
		t.Fatalf("warm repeat rewrote compressed asset: %v", err)
	}
}

func assertCompressedVerifyRepair(
	t *testing.T, root string, options Options, first distributionFixture, stablePayload string,
) {
	t.Helper()
	brDir := filepath.Join(root, CompressedDirName, EncodingBrotli)
	gzipDir := filepath.Join(root, CompressedDirName, EncodingGzip)
	stableBR := filepath.Join(brDir, first.coreSHA["stable"])
	randomSkip := filepath.Join(brDir, first.coreSHA["random"]) + skipSuffix

	writeFile(t, stableBR, []byte("corrupted-brotli"))
	if err := os.MkdirAll(gzipDir, 0o755); err != nil {
		t.Fatal(err)
	}
	corruptGzip := filepath.Join(gzipDir, first.coreSHA["stable"])
	writeFile(t, corruptGzip, []byte("corrupted-gzip"))
	writeFile(t, randomSkip, []byte("bad-skip"))

	verifyOpts := options
	verifyOpts.Source = "/unavailable"
	verifyOpts.Full = true
	verified, err := Sync(t.Context(), verifyOpts)
	if err != nil {
		t.Fatalf("verify failed: %v", err)
	}
	if verified.RepairedCompressed < 3 {
		t.Fatalf("expected >=3 repaired compressed entries, got %+v", verified)
	}
	assertBrotliMatches(t, stableBR, []byte(stablePayload))
	if exists(corruptGzip) || !validSkipMarker(randomSkip) {
		t.Fatal("verify did not repair corrupted compressed cache entries")
	}
}

func assertCompressedUpgradeCleanup(
	t *testing.T, root string, first, second distributionFixture, changingOld, changingNew string,
) {
	t.Helper()
	brDir := filepath.Join(root, CompressedDirName, EncodingBrotli)
	gzipDir := filepath.Join(root, CompressedDirName, EncodingGzip)
	stableBR := filepath.Join(brDir, first.coreSHA["stable"])
	changingOldBR := filepath.Join(brDir, first.coreSHA["changing"])
	randomSkip := filepath.Join(brDir, first.coreSHA["random"]) + skipSuffix

	store := NewCompressedStore(filepath.Join(root, CompressedDirName))
	installedChanging := findInstalledAsset(t, filepath.Join(root, "installed"), "assets/changing.wasm")
	changingOldGzip, ok, err := store.Ensure(
		t.Context(), EncodingGzip, first.coreSHA["changing"], installedChanging, int64(len(changingOld)),
	)
	if err != nil || !ok {
		t.Fatalf("build lazy gzip: ok=%v err=%v", ok, err)
	}
	assertGzipMatches(t, changingOldGzip, []byte(changingOld))

	stableBefore, err := os.Stat(stableBR)
	if err != nil {
		t.Fatal(err)
	}
	upgraded, err := Sync(t.Context(), Options{Inputs: second.inputs, Root: root, Source: second.dir, Mode: ModeProduction})
	if err != nil {
		t.Fatalf("upgrade failed: %v", err)
	}
	if upgraded.RemovedCompressed < 3 {
		t.Fatalf("expected retired br/gzip/skip removed, got %+v", upgraded)
	}
	stableAfter, err := os.Stat(stableBR)
	if err != nil || !os.SameFile(stableBefore, stableAfter) {
		t.Fatalf("unchanged core compressed asset was rewritten across upgrade: %v", err)
	}
	assertBrotliMatches(t, filepath.Join(brDir, second.coreSHA["changing"]), []byte(changingNew))
	if exists(changingOldBR) || exists(changingOldGzip) || exists(randomSkip) {
		t.Fatal("upgrade left orphaned compressed files behind")
	}
	if entries, _ := os.ReadDir(gzipDir); len(entries) != 0 {
		t.Fatalf("expected empty gzip dir after upgrade, got %d entries", len(entries))
	}
}

func TestCompressedStoreConcurrentEnsure(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	payload := bytes.Repeat([]byte("concurrent-provider-wasm-chunk-"), 512)
	source := filepath.Join(dir, "core.wasm")
	writeFile(t, source, payload)
	sum := digest(payload)
	store := NewCompressedStore(filepath.Join(dir, CompressedDirName))

	group, ctx := errgroup.WithContext(t.Context())
	for index := range 16 {
		encoding := EncodingBrotli
		if index%2 == 1 {
			encoding = EncodingGzip
		}
		group.Go(func() error {
			path, ok, err := store.Ensure(ctx, encoding, sum, source, int64(len(payload)))
			if err != nil {
				return err
			}
			if !ok || !exists(path) {
				t.Errorf("Ensure(%s) returned ok=%v path=%q", encoding, ok, path)
			}
			return nil
		})
	}
	if err := group.Wait(); err != nil {
		t.Fatal(err)
	}
	assertBrotliMatches(t, filepath.Join(dir, CompressedDirName, EncodingBrotli, sum), payload)
	assertGzipMatches(t, filepath.Join(dir, CompressedDirName, EncodingGzip, sum), payload)
}

func pseudoRandomPayload(length int) string {
	out := make([]byte, 0, length)
	var counter uint64
	var seed [8]byte
	for len(out) < length {
		binary.LittleEndian.PutUint64(seed[:], counter)
		sum := sha256.Sum256(seed[:])
		out = append(out, sum[:]...)
		counter++
	}
	return string(out[:length])
}

func assertNoSidecarsInInstalled(t *testing.T, installedRoot string) {
	t.Helper()
	err := filepath.WalkDir(installedRoot, func(path string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			return nil
		}
		ext := filepath.Ext(path)
		if ext == ".br" || ext == ".gz" || ext == ".skip" {
			t.Errorf("unexpected sidecar inside installed bundle: %s", path)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func findInstalledAsset(t *testing.T, installedRoot, rel string) string {
	t.Helper()
	matches, err := filepath.Glob(filepath.Join(installedRoot, "retrom-runtime", "*", filepath.FromSlash(rel)))
	if err != nil || len(matches) != 1 {
		t.Fatalf("locate %s: matches=%v err=%v", rel, matches, err)
	}
	return matches[0]
}

func assertBrotliMatches(t *testing.T, path string, expected []byte) {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read brotli %s: %v", path, err)
	}
	if len(raw) >= len(expected) {
		t.Fatalf("brotli output %d not smaller than raw %d", len(raw), len(expected))
	}
	decoded, err := io.ReadAll(brotli.NewReader(bytes.NewReader(raw)))
	if err != nil || !bytes.Equal(decoded, expected) {
		t.Fatalf("brotli decode mismatch: len=%d want=%d err=%v", len(decoded), len(expected), err)
	}
}

func assertGzipMatches(t *testing.T, path string, expected []byte) {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read gzip %s: %v", path, err)
	}
	if len(raw) >= len(expected) {
		t.Fatalf("gzip output %d not smaller than raw %d", len(raw), len(expected))
	}
	reader, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = reader.Close() }()
	decoded, err := io.ReadAll(reader)
	if err != nil || !bytes.Equal(decoded, expected) {
		t.Fatalf("gzip decode mismatch: len=%d want=%d err=%v", len(decoded), len(expected), err)
	}
}
