package scans

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"hash/crc32"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"golang.org/x/text/encoding"
	"golang.org/x/text/encoding/japanese"
	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/encoding/traditionalchinese"

	"retrom/internal/model"
	"retrom/internal/storage"
)

func TestZIPUnicodeNamesSurviveImport(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		raw  string
	}{
		{"怒.png", "\xc5\xad.png"},
		{"微笑.png", "\xce\xa2\xd0\xa6.png"},
		{"平原.png", "\xc6\xbd\xd4\xad.png"},
		{"学校.png", "\xd1\xa7\xd0\xa3.png"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			store, err := storage.Open(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				if closeErr := store.Close(); closeErr != nil {
					t.Error(closeErr)
				}
			})
			source := writeZIPNameFixture(t, zip.FileHeader{
				Name: test.raw, NonUTF8: true, Extra: unicodePathExtra(test.raw, []byte(test.name)),
			})
			root, err := os.OpenRoot(filepath.Dir(source))
			if err != nil {
				t.Fatal(err)
			}
			defer closeRoot(root)
			s := &Service{Storage: store}
			files, err := s.archive(t.Context(), root, "11111111-1111-4111-8111-111111111111", "source.zip", ".zip")
			if err != nil || len(files) != 1 || files[0].LogicalKey != test.name {
				t.Fatalf("files=%+v error=%v; expected Unicode name %q", files, err, test.name)
			}
			assertStoredBytes(t, store, files[0].StorageKey, []byte("image payload"))
		})
	}
}

func TestZIPNameMetadataPrecedence(t *testing.T) {
	t.Parallel()
	raw := "\xc5\xad.png"
	valid := unicodePathExtra(raw, []byte("怒.png"))
	badCRC := bytes.Clone(valid)
	badCRC[5] ^= 1
	unknownVersion := bytes.Clone(valid)
	unknownVersion[4] = 2
	cases := []struct {
		name   string
		header zip.FileHeader
		want   string
	}{
		{"Unicode metadata", zip.FileHeader{Name: raw, NonUTF8: true, Extra: valid}, "怒.png"},
		{"UTF8 flag", zip.FileHeader{Name: "雪.png", Flags: 0x800, Extra: unicodePathExtra("雪.png", []byte("other.png"))}, "雪.png"},
		{"checksum mismatch", zip.FileHeader{Name: raw, NonUTF8: true, Extra: badCRC}, "ŭ.png"},
		{"unknown version", zip.FileHeader{Name: raw, NonUTF8: true, Extra: unknownVersion}, "ŭ.png"},
		{"unmarked UTF8", zip.FileHeader{Name: "雪.png", NonUTF8: true}, "雪.png"},
		{"unmarked GB18030", zip.FileHeader{Name: "\xd3\xce\xcf\xb7.png", NonUTF8: true}, "游戏.png"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			entries, err := readZIPNameFixture(t, test.header)
			if err != nil || len(entries) != 1 || entries[0].name != test.want {
				t.Fatalf("entries=%+v error=%v; expected %q", entries, err, test.want)
			}
		})
	}
}

func TestZIPUnicodeNamesKeepContentValidation(t *testing.T) {
	t.Parallel()
	for _, name := range []string{"../escape.png", "/escape.png", "directory\\escape.png"} {
		t.Run(name, func(t *testing.T) {
			entries, err := readZIPNameFixture(t, zip.FileHeader{
				Name: "safe.png", Extra: unicodePathExtra("safe.png", []byte(name)),
			})
			if err != nil {
				t.Fatal(err)
			}
			_, err = (&Service{}).extract(t.Context(), "unused", entries)
			if !errors.Is(err, model.ErrInvalid) {
				t.Fatalf("unsafe Unicode path accepted: %q; error=%v", name, err)
			}
		})
	}
}

func TestZIPRejectsInvalidUnicodeNameMetadata(t *testing.T) {
	t.Parallel()
	for _, extra := range [][]byte{
		unicodePathExtra("safe.png", []byte{0xff}),
		unicodePathExtra("safe.png", nil),
		{0x75, 0x70, 0x08, 0x00, 1},
	} {
		if _, err := readZIPNameFixture(t, zip.FileHeader{Name: "safe.png", Extra: extra}); !errors.Is(err, model.ErrInvalid) {
			t.Fatalf("invalid Unicode metadata accepted: %x; error=%v", extra, err)
		}
	}
	if _, err := readZIPNameFixture(t, zip.FileHeader{Name: "\xff.png", NonUTF8: true, Flags: 0x800}); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("invalid explicitly UTF-8 name accepted: %v", err)
	}
}

func TestZIPRejectsDuplicateUnicodeNames(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		closeErr := store.Close()
		if closeErr != nil {
			t.Error(closeErr)
		}
	})
	path := writeZIPNameFixture(t,
		zip.FileHeader{Name: "first.png", Extra: unicodePathExtra("first.png", []byte("same.png"))},
		zip.FileHeader{Name: "second.png", Extra: unicodePathExtra("second.png", []byte("same.png"))},
	)
	root, err := os.OpenRoot(filepath.Dir(path))
	if err != nil {
		t.Fatal(err)
	}
	defer closeRoot(root)
	s := &Service{Storage: store}
	_, err = s.archive(t.Context(), root, "11111111-1111-4111-8111-111111111111", "source.zip", ".zip")
	if !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("duplicate decoded paths accepted: %v", err)
	}
}

func unicodePathExtra(raw string, name []byte) []byte {
	extra := make([]byte, 9+len(name))
	binary.LittleEndian.PutUint16(extra, 0x7075)
	binary.LittleEndian.PutUint16(extra[2:], uint16(5+len(name)))
	extra[4] = 1
	binary.LittleEndian.PutUint32(extra[5:], crc32.ChecksumIEEE([]byte(raw)))
	copy(extra[9:], name)
	return extra
}

func writeZIPNameFixture(t *testing.T, headers ...zip.FileHeader) string {
	t.Helper()
	var buffer bytes.Buffer
	writer := zip.NewWriter(&buffer)
	for _, header := range headers {
		member, err := writer.CreateHeader(&header)
		if err != nil {
			t.Fatal(err)
		}
		if !header.FileInfo().IsDir() {
			if _, err = member.Write([]byte("image payload")); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	// archive/zip clears an inconsistent UTF-8 flag; set it in both records to test malformed input.
	data := buffer.Bytes()
	if len(headers) >= 1 && headers[0].Flags&0x800 != 0 {
		central := bytes.Index(data, []byte{'P', 'K', 1, 2})
		if central < 0 {
			t.Fatal("missing ZIP directory fixture")
		}
		for _, offset := range []int{6, central + 8} {
			flags := binary.LittleEndian.Uint16(data[offset:])
			binary.LittleEndian.PutUint16(data[offset:], flags|0x800)
		}
	}
	path := filepath.Join(t.TempDir(), "source.zip")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func readZIPNameFixture(t *testing.T, headers ...zip.FileHeader) ([]entry, error) {
	t.Helper()
	file, err := os.Open(writeZIPNameFixture(t, headers...))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { closeFile(file) })
	info, err := file.Stat()
	if err != nil {
		t.Fatal(err)
	}
	return zipEntries(file, info.Size())
}

func encodeLegacyZIPHeader(t *testing.T, enc encoding.Encoding, unicodePath string) zip.FileHeader {
	t.Helper()
	raw, err := enc.NewEncoder().Bytes([]byte(unicodePath))
	if err != nil {
		t.Fatalf("encode %q: %v", unicodePath, err)
	}
	return zip.FileHeader{Name: string(raw), NonUTF8: true}
}

func TestZIPArchiveLegacyCP932Disambiguation(t *testing.T) {
	t.Parallel()
	want := []string{
		"img/characters/shibito倒れ.png",
		"img/characters/アサミ.png",
		"img/characters/ウルスサメジマ.png",
		"img/characters/シビト歩行.png",
		"img/characters/シビト０２.png",
		"img/characters/ナマ.png",
		"img/characters/ユダミチル.png",
		"img/faces/サオリノーマル.png",
		"img/faces/ミキノーマル.png",
		"img/faces/生徒泣き.png",
		"img/enemies/SubCG_戦艦.png",
		"script/00月詠01.bin",
		"script/01：レイン編01.bin",
		"img/faces/ソ.png",
		"data/表.txt",
		"data/ｼｽﾃﾑﾒｯｾｰｼﾞ_ｾｰﾌﾞ完了.txt",
	}
	headers := make([]zip.FileHeader, 0, len(want))
	for _, name := range want {
		headers = append(headers, encodeLegacyZIPHeader(t, japanese.ShiftJIS, name))
	}
	entries, err := readZIPNameFixture(t, headers...)
	if err != nil {
		t.Fatalf("zipEntries failed: %v", err)
	}
	if len(entries) != len(want) {
		t.Fatalf("got %d entries, want %d", len(entries), len(want))
	}
	for i, expected := range want {
		if entries[i].name != expected {
			t.Errorf("entry[%d] = %q, want %q", i, entries[i].name, expected)
		}
	}
}

func TestZIPArchiveLegacySingleCP932Cases(t *testing.T) {
	t.Parallel()
	cases := []string{
		"img/faces/サオリノーマル.png",
		"img/faces/ソ.png",
		"data/表.txt",
		"SubCG_戦艦.png",
		"00月詠01.bin",
		"01：レイン編01.bin",
		"ｼｽﾃﾑﾒｯｾｰｼﾞ_ｾｰﾌﾞ完了.txt",
	}
	for _, expected := range cases {
		t.Run(expected, func(t *testing.T) {
			entries, err := readZIPNameFixture(t, encodeLegacyZIPHeader(t, japanese.ShiftJIS, expected))
			if err != nil || len(entries) != 1 || entries[0].name != expected {
				t.Fatalf("entries=%+v err=%v; want %q", entries, err, expected)
			}
		})
	}
}

func TestZIPArchiveLegacyGB18030Disambiguation(t *testing.T) {
	t.Parallel()
	want := []string{
		"游戏.png",
		"角色/立绘.png",
		"保存.png",
		"说明.txt",
		"数据/一般设置.dat",
	}
	headers := make([]zip.FileHeader, 0, len(want))
	for _, name := range want {
		headers = append(headers, encodeLegacyZIPHeader(t, simplifiedchinese.GB18030, name))
	}
	entries, err := readZIPNameFixture(t, headers...)
	if err != nil || len(entries) != len(want) {
		t.Fatalf("entries=%+v err=%v", entries, err)
	}
	for i, expected := range want {
		if entries[i].name != expected {
			t.Errorf("entry[%d] = %q, want %q", i, entries[i].name, expected)
		}
	}
}

func TestZIPArchiveLegacyBig5Disambiguation(t *testing.T) {
	t.Parallel()
	want := []string{
		"遊戲.png",
		"開始畫面.png",
		"角色/女主角.png",
		"系統/存檔設定.txt",
	}
	headers := make([]zip.FileHeader, 0, len(want))
	for _, name := range want {
		headers = append(headers, encodeLegacyZIPHeader(t, traditionalchinese.Big5, name))
	}
	entries, err := readZIPNameFixture(t, headers...)
	if err != nil || len(entries) != len(want) {
		t.Fatalf("entries=%+v err=%v", entries, err)
	}
	for i, expected := range want {
		if entries[i].name != expected {
			t.Errorf("entry[%d] = %q, want %q", i, entries[i].name, expected)
		}
	}
}

func TestZIPArchiveMixedLegacyEncodingsFallback(t *testing.T) {
	t.Parallel()
	t.Run("CP932 archive with stray GB18030 readme", func(t *testing.T) {
		headers := []zip.FileHeader{
			encodeLegacyZIPHeader(t, japanese.ShiftJIS, "img/faces/サオリノーマル.png"),
			encodeLegacyZIPHeader(t, japanese.ShiftJIS, "img/characters/アサミ.png"),
			encodeLegacyZIPHeader(t, japanese.ShiftJIS, "img/characters/シビト歩行.png"),
			encodeLegacyZIPHeader(t, simplifiedchinese.GB18030, "补丁说明.txt"),
		}
		want := []string{
			"img/faces/サオリノーマル.png",
			"img/characters/アサミ.png",
			"img/characters/シビト歩行.png",
			"补丁说明.txt",
		}
		entries, err := readZIPNameFixture(t, headers...)
		if err != nil || len(entries) != len(want) {
			t.Fatalf("entries=%+v err=%v", entries, err)
		}
		for i, expected := range want {
			if entries[i].name != expected {
				t.Errorf("entry[%d] = %q, want %q", i, entries[i].name, expected)
			}
		}
	})

	t.Run("GB18030 archive with stray CP932 asset", func(t *testing.T) {
		headers := []zip.FileHeader{
			encodeLegacyZIPHeader(t, simplifiedchinese.GB18030, "角色/游戏01.png"),
			encodeLegacyZIPHeader(t, simplifiedchinese.GB18030, "角色/游戏02.png"),
			encodeLegacyZIPHeader(t, simplifiedchinese.GB18030, "角色/立绘.png"),
			encodeLegacyZIPHeader(t, simplifiedchinese.GB18030, "说明.txt"),
			encodeLegacyZIPHeader(t, japanese.ShiftJIS, "img/faces/サオリノーマル.png"),
		}
		want := []string{
			"角色/游戏01.png",
			"角色/游戏02.png",
			"角色/立绘.png",
			"说明.txt",
			"img/faces/サオリノーマル.png",
		}
		entries, err := readZIPNameFixture(t, headers...)
		if err != nil || len(entries) != len(want) {
			t.Fatalf("entries=%+v err=%v", entries, err)
		}
		for i, expected := range want {
			if entries[i].name != expected {
				t.Errorf("entry[%d] = %q, want %q", i, entries[i].name, expected)
			}
		}
	})
}

func TestZIPImportPersistsDecodedCP932Names(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if closeErr := store.Close(); closeErr != nil {
			t.Error(closeErr)
		}
	})
	want := []string{
		"img/faces/サオリノーマル.png",
		"img/faces/ソ.png",
		"data/表.txt",
	}
	headers := make([]zip.FileHeader, 0, len(want))
	for _, name := range want {
		headers = append(headers, encodeLegacyZIPHeader(t, japanese.ShiftJIS, name))
	}
	source := writeZIPNameFixture(t, headers...)
	root, err := os.OpenRoot(filepath.Dir(source))
	if err != nil {
		t.Fatal(err)
	}
	defer closeRoot(root)
	s := &Service{Storage: store}
	files, err := s.archive(t.Context(), root, "11111111-1111-4111-8111-111111111111", "source.zip", ".zip")
	if err != nil || len(files) != len(want) {
		t.Fatalf("files=%+v err=%v", files, err)
	}
	for i, expected := range want {
		if files[i].LogicalKey != expected {
			t.Errorf("file[%d].LogicalKey = %q, want %q", i, files[i].LogicalKey, expected)
		}
		assertStoredBytes(t, store, files[i].StorageKey, []byte("image payload"))
	}
}

// Mirrors retrom-runtime/contracts/text-encoding/golden-cases.json zipFilenameCases.
func TestZIPGoldenFilenameCases(t *testing.T) {
	t.Parallel()
	cases := []struct {
		id         string
		entriesHex []string
		want       []string
	}{
		{
			id:         "zip-cp932-livingship-single-face",
			entriesHex: []string{"696d672f66616365732f83548349838a836d815b837d838b2e706e67"},
			want:       []string{"img/faces/サオリノーマル.png"},
		},
		{
			id: "zip-cp932-rpgm-archive-set",
			entriesHex: []string{
				"646174612f4d61703030312e6a736f6e",
				"696d672f66616365732f83548349838a836d815b837d838b2e706e67",
				"696d672f70696374757265732f835e83438367838b89e696ca2e706e67",
				"617564696f2f62676d2f90ed93ac8365815b837d2e6f6767",
			},
			want: []string{
				"data/Map001.json",
				"img/faces/サオリノーマル.png",
				"img/pictures/タイトル画面.png",
				"audio/bgm/戦闘テーマ.ogg",
			},
		},
		{
			id: "zip-cp932-kanji-only-set",
			entriesHex: []string{
				"94778c692f8bb38eba2e706e67",
				"89e6919c2f90ed8acd2e706e67",
			},
			want: []string{"背景/教室.png", "画像/戦艦.png"},
		},
		{
			id: "zip-gbk-chinese-archive-set",
			entriesHex: []string{
				"cafdbedd2fb6d4bbb02fb5dad2bbd5c22e747874",
				"cdbccff12fc1a2bbe62fd6f7bdc72e706e67",
				"b1b3beb02fbdcccad22e706e67",
			},
			want: []string{"数据/对话/第一章.txt", "图像/立绘/主角.png", "背景/教室.png"},
		},
		{
			id: "zip-big5-traditional-archive-set",
			entriesHex: []string{
				"b8eaaec62fb9efb8dc2fb2c4a440b3b92e747874",
				"b9cfb9b32fa5dfc3b82fa544a8a42e706e67",
				"b35da9772fa673c0c9bba1a9fa2e747874",
			},
			want: []string{"資料/對話/第一章.txt", "圖像/立繪/主角.png", "設定/存檔說明.txt"},
		},
		{
			id: "zip-unmarked-utf8-archive-set",
			entriesHex: []string{
				"696d672f66616365732fe382b5e382aae383aae3838ee383bce3839ee383ab2e706e67",
				"e695b0e68dae2fe5afb9e8af9d2fe7acace4b880e7aba02e747874",
			},
			want: []string{"img/faces/サオリノーマル.png", "数据/对话/第一章.txt"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.id, func(t *testing.T) {
			headers := make([]zip.FileHeader, 0, len(tc.entriesHex))
			for _, rawHex := range tc.entriesHex {
				raw, err := hex.DecodeString(rawHex)
				if err != nil {
					t.Fatalf("decode hex %s: %v", rawHex, err)
				}
				headers = append(headers, zip.FileHeader{Name: string(raw), NonUTF8: true})
			}
			entries, err := readZIPNameFixture(t, headers...)
			if err != nil || len(entries) != len(tc.want) {
				t.Fatalf("entries=%+v err=%v", entries, err)
			}
			for i, expected := range tc.want {
				if entries[i].name != expected {
					t.Errorf("entry[%d] = %q, want %q", i, entries[i].name, expected)
				}
			}
		})
	}
	if !hasZIPNameMojibake("img/faces/僒僆儕僲乕儅儖.png") {
		t.Fatal("expected GB18030 mojibake of CP932 filename to be flagged")
	}
}

func decodeHexName(t *testing.T, value string) string {
	t.Helper()
	raw, err := hex.DecodeString(value)
	if err != nil {
		t.Fatalf("decode hex %q: %v", value, err)
	}
	return string(raw)
}

func entryNames(entries []entry) []string {
	names := make([]string, len(entries))
	for i, item := range entries {
		names[i] = item.name
	}
	return names
}

func TestZIPArchiveFilenamePrecedenceAndConsistency(t *testing.T) {
	t.Parallel()
	rawUnicode := "\xc5\xad.png"
	dirHeader := zip.FileHeader{
		Name:    decodeHexName(t, "94778c692f"),
		NonUTF8: true,
	}
	dirHeader.SetMode(os.ModeDir | 0o755)

	cases := []struct {
		name    string
		headers []zip.FileHeader
		want    []string
	}{
		{
			name: "mixed explicit UTF8 flag, 0x7075 extra, and unmarked CP932",
			headers: []zip.FileHeader{
				{Name: "README_说明.txt"},
				{
					Name:    rawUnicode,
					NonUTF8: true,
					Extra:   unicodePathExtra(rawUnicode, []byte("説明/注意.txt")),
				},
				{
					Name:    decodeHexName(t, "696d672f66616365732f83548349838a836d815b837d838b2e706e67"),
					NonUTF8: true,
				},
				{Name: "data/Map001.json", NonUTF8: true},
			},
			want: []string{
				"README_说明.txt",
				"説明/注意.txt",
				"img/faces/サオリノーマル.png",
				"data/Map001.json",
			},
		},
		{
			// 0xC5 0xAD is both valid UTF-8 ("ŭ") and GB18030 ("怒").
			// Paired with non-UTF-8 GB18030 sibling ("游戏.png"), the whole archive resolves as GB18030.
			name: "archive-level legacy encoding overrides coincidental valid UTF8 entry",
			headers: []zip.FileHeader{
				{Name: "\xc5\xad.png", NonUTF8: true},
				{Name: "\xd3\xce\xcf\xb7.png", NonUTF8: true},
			},
			want: []string{"怒.png", "游戏.png"},
		},
		{
			name: "ASCII-only unmarked archive",
			headers: []zip.FileHeader{
				{Name: "data/Map001.json", NonUTF8: true},
				{Name: "img/system/Window.png", NonUTF8: true},
			},
			want: []string{"data/Map001.json", "img/system/Window.png"},
		},
		{
			name: "directory entries skipped while CP932 file entries decode cleanly",
			headers: []zip.FileHeader{
				dirHeader,
				{
					Name:    decodeHexName(t, "94778c692f8bb38eba2e706e67"),
					NonUTF8: true,
				},
			},
			want: []string{"背景/教室.png"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			entries, err := readZIPNameFixture(t, tc.headers...)
			if err != nil {
				t.Fatalf("readZIPNameFixture failed: %v", err)
			}
			if got := entryNames(entries); !slices.Equal(got, tc.want) {
				t.Fatalf("decoded names = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestZIPArchiveRejectsInvalidUTF8FlagInMultiEntryArchive(t *testing.T) {
	t.Parallel()
	_, err := readZIPNameFixture(t,
		zip.FileHeader{Name: "\xff.png", NonUTF8: true, Flags: 0x800},
		zip.FileHeader{
			Name:    decodeHexName(t, "696d672f66616365732f83548349838a836d815b837d838b2e706e67"),
			NonUTF8: true,
		},
	)
	if !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("expected ErrInvalid for malformed 0x800 entry, got %v", err)
	}
}
