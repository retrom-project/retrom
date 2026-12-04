package providersync

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestArtifactSelectedArchiveFormats(t *testing.T) {
	contents := []byte("fixture-wasm")
	member := "core/game.wasm"
	seven, err := base64.StdEncoding.DecodeString("N3q8ryccAATi5jzLEAAAAAAAAABaAAAAAAAAADKzBuMBAAtmaXh0dXJlLXdhc20AAQQGAAEJEAAHCwEAASEhAQAMDAAICgHH1TGpAAAFARkMAAAAAAAAAAAAAAAAER8AYwBvAHIAZQAvAGcAYQBtAGUALgB3AGEAcwBtAAAAGQAVBgEAIIC0gQAA")
	if err != nil {
		t.Fatal(err)
	}
	cases := map[string][]byte{"tar.gz": distributionTar(t, map[string][]byte{member: contents}), "zip": artifactZip(t, member, contents), "7z": seven}
	for format, data := range cases {
		t.Run(format, func(t *testing.T) {
			archive := filepath.Join(t.TempDir(), "archive")
			writeFile(t, archive, data)
			target := t.TempDir()
			plan := artifactPlan{artifact: Artifact{Format: format}, files: []DistributionFile{{Path: "assets/game.wasm", Member: &member, SHA256: digest(contents), SizeBytes: int64(len(contents))}}}
			if err = extractArtifact(context.Background(), archive, target, plan); err != nil {
				t.Fatal(err)
			}
			if hashFile(filepath.Join(target, "files", digest(contents))) != digest(contents) {
				t.Fatal("selected bytes changed")
			}
		})
	}
}

func artifactZip(t *testing.T, name string, data []byte) []byte {
	t.Helper()
	var out bytes.Buffer
	writer := zip.NewWriter(&out)
	file, err := writer.Create(name)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = file.Write(data); err != nil {
		t.Fatal(err)
	}
	if err = writer.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func TestArtifactTarRootPrefixIsNormalizedWithoutTraversal(t *testing.T) {
	content := []byte("frontend")
	member := "assets/index.html"
	for _, name := range []string{"./assets/index.html", "../../escape", "./../escape"} {
		t.Run(name, func(t *testing.T) {
			archive := filepath.Join(t.TempDir(), "archive")
			writeFile(t, archive, distributionTar(t, map[string][]byte{name: content}))
			target := t.TempDir()
			plan := artifactPlan{artifact: Artifact{Format: "tar.gz"}, files: []DistributionFile{{Member: &member, SHA256: digest(content), SizeBytes: int64(len(content))}}}
			err := extractArtifact(context.Background(), archive, target, plan)
			if name == "./assets/index.html" {
				if err != nil {
					t.Fatal(err)
				}
			} else if !errors.Is(err, ErrArtifactInvalid) {
				t.Fatalf("unsafe name accepted: %v", err)
			}
		})
	}
}

func TestArtifactRejectsDuplicateNormalizedNamesAndLinks(t *testing.T) {
	for _, link := range []bool{false, true} {
		var out bytes.Buffer
		gzipWriter := gzip.NewWriter(&out)
		writer := tar.NewWriter(gzipWriter)
		headers := []tar.Header{{Name: "./member", Typeflag: tar.TypeReg, Mode: 0o644, Size: 1}, {Name: "member", Typeflag: tar.TypeReg, Mode: 0o644, Size: 1}}
		if link {
			headers = []tar.Header{{Name: "member", Typeflag: tar.TypeSymlink, Linkname: "/private", Mode: 0o777}}
		}
		for _, header := range headers {
			if err := writer.WriteHeader(&header); err != nil {
				t.Fatal(err)
			}
			if header.Typeflag == tar.TypeReg {
				if _, err := writer.Write([]byte("x")); err != nil {
					t.Fatal(err)
				}
			}
		}
		if err := writer.Close(); err != nil {
			t.Fatal(err)
		}
		if err := gzipWriter.Close(); err != nil {
			t.Fatal(err)
		}
		archive := filepath.Join(t.TempDir(), "archive")
		writeFile(t, archive, out.Bytes())
		member := "member"
		plan := artifactPlan{artifact: Artifact{Format: "tar.gz"}, files: []DistributionFile{{Member: &member, SHA256: digest([]byte("x")), SizeBytes: 1}}}
		if err := extractArtifact(context.Background(), archive, t.TempDir(), plan); !errors.Is(err, ErrArtifactInvalid) {
			t.Fatalf("bad archive accepted: %v", err)
		}
	}
}

func TestArtifactLocalSourceRejectsSymlink(t *testing.T) {
	release := distributionRelease(t, "1.0.0", map[string]string{"core": "bytes"})
	root := t.TempDir()
	target := filepath.Join(release.dir, release.coreSHA["core"])
	original := target + ".original"
	if err := os.Rename(target, original); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(original, target); err != nil {
		t.Fatal(err)
	}
	if _, err := Sync(context.Background(), Options{Inputs: release.inputs, Root: root, Source: release.dir, Mode: ModeProduction}); err == nil {
		t.Fatal("symlink source accepted")
	}
}
