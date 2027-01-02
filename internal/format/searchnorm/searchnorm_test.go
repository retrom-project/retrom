package searchnorm

import (
	"crypto/sha256"
	"encoding/hex"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestNormalizeNFKCCaseWhitespaceAndTradToSimp(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		in   string
		want string
	}{
		{name: "empty", in: "", want: ""},
		{name: "spaces_only", in: "  \t\n\u3000  ", want: ""},
		{name: "fullwidth_and_case", in: "  Ｍｅｔａｌ　Ｓｌｕｇ　３  ", want: "metal slug 3"},
		{name: "zelda_trad", in: "薩爾達傳說", want: "萨尔达传说"},
		{name: "castlevania_trad", in: "惡魔城：月下夜想曲", want: "恶魔城:月下夜想曲"},
		{name: "mario_trad", in: "超級馬力歐兄弟", want: "超级马力欧兄弟"},
		{name: "common_game_trad_chars", in: "龍 國 戰 劍 聖 夢 傳說 機甲 雙截龍 魂斗羅 合金彈頭", want: "龙 国 战 剑 圣 梦 传说 机甲 双截龙 魂斗罗 合金弹头"},
		{name: "hk_tw_variants", in: "衞星 砲台 裏世界 裡世界 臺灣 後篇 發表", want: "卫星 炮台 里世界 里世界 台湾 后篇 发表"},
		{name: "mixed_whitespace", in: "Capcom\t\n  Street\u3000Fighter\r\nII", want: "capcom street fighter ii"},
		{name: "idempotent_simplified", in: "合金弹头 3 无限血", want: "合金弹头 3 无限血"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			if got := Normalize(tc.in); got != tc.want {
				t.Fatalf("Normalize(%q) = %q, want %q", tc.in, got, tc.want)
			}
		})
	}
}

func TestTradToSimpTableSizeAndIntegrity(t *testing.T) {
	t.Parallel()
	m := loadTradToSimp()
	if len(m) < 2900 {
		t.Fatalf("expected comprehensive trad->simp table, got %d entries", len(m))
	}
	for trad, simp := range m {
		if trad == simp {
			t.Fatalf("identity mapping found for %q", trad)
		}
	}
}

func TestTitlePinyin(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name         string
		in           string
		wantFull     string
		wantInitials string
	}{
		{name: "metal_slug", in: "合金弹头", wantFull: "hejindantou", wantInitials: "hjdt"},
		{name: "metal_slug_trad", in: "合金彈頭3", wantFull: "hejindantou3", wantInitials: "hjdt3"},
		{name: "metal_slug_x", in: "合金弹头X", wantFull: "hejindantoux", wantInitials: "hjdtx"},
		{name: "castlevania", in: "恶魔城：月下夜想曲", wantFull: "emochengyuexiayexiangqu", wantInitials: "emcyxyxq"},
		{name: "contra", in: "魂斗罗", wantFull: "hundouluo", wantInitials: "hdl"},
		{name: "zelda", in: "薩爾達傳說", wantFull: "saerdachuanshuo", wantInitials: "sedcs"},
		{name: "latin_and_han", in: "SD高达G世纪", wantFull: "sdgaodagshiji", wantInitials: "sdgdgsj"},
		{name: "kof97", in: "拳皇97", wantFull: "quanhuang97", wantInitials: "qh97"},
		{name: "ascii_only", in: "Metal Slug 3", wantFull: "metalslug3", wantInitials: "metalslug3"},
		{name: "accented_latin", in: "Pokémon Emerald", wantFull: "pokemonemerald", wantInitials: "pokemonemerald"},
		{name: "umlaut_v", in: "女神转生 绿宝石", wantFull: "nvshenzhuanshenglvbaoshi", wantInitials: "nszslbs"},
		{name: "chang_primary", in: "长城", wantFull: "changcheng", wantInitials: "cc"},
		{name: "empty_and_punct", in: " ★ ：- ", wantFull: "", wantInitials: ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			full, initials := TitlePinyin(tc.in)
			if full != tc.wantFull || initials != tc.wantInitials {
				t.Fatalf("TitlePinyin(%q) = (%q, %q), want (%q, %q)", tc.in, full, initials, tc.wantFull, tc.wantInitials)
			}
		})
	}
}

func TestTokenizeDeduplicatesAndCapsAtEight(t *testing.T) {
	t.Parallel()
	if got := Tokenize("   \t\n "); len(got) != 0 || got == nil {
		t.Fatalf("Tokenize(blank) = %#v, want non-nil empty slice", got)
	}

	got := Tokenize("惡魔城  月下 恶魔城  月下  Capcom  CAPCOM")
	want := []string{"恶魔城", "月下", "capcom"}
	if !slices.Equal(got, want) {
		t.Fatalf("Tokenize dedup = %v, want %v", got, want)
	}

	many := Tokenize("t1 t2 t3 t4 t5 t6 t7 t8 t9 t10 t2")
	wantMany := []string{"t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8"}
	if !slices.Equal(many, wantMany) {
		t.Fatalf("Tokenize cap = %v, want %v", many, wantMany)
	}
}

func TestHasHackIntent(t *testing.T) {
	t.Parallel()
	positive := [][]string{
		{"合金弹头", "hack"},
		{"合金弹头", "改版"},
		{"拳皇", "修改版"},
		{"魂斗罗", "无敌"},
		{"马里奥", "无限命"},
		{"恶魔城", "简化"},
		{"街霸", "加强版"},
		{"作弊"},
		{"拳皇97", "全人物"},
		{"無敵"},
		{"HACK"},
	}
	for _, tokens := range positive {
		if !HasHackIntent(tokens) {
			t.Fatalf("HasHackIntent(%v) = false, want true", tokens)
		}
	}

	negative := [][]string{
		{},
		{"合金弹头"},
		{"恶魔城", "月下"},
		{"capcom", "双人", "清版过关"},
		{"超级马里奥", "1985"},
	}
	for _, tokens := range negative {
		if HasHackIntent(tokens) {
			t.Fatalf("HasHackIntent(%v) = true, want false", tokens)
		}
	}
}

func TestTruncateRunes(t *testing.T) {
	t.Parallel()
	if got := TruncateRunes("合金弹头3", 0); got != "" {
		t.Fatalf("TruncateRunes(0) = %q", got)
	}
	if got := TruncateRunes("合金弹头3", 2); got != "合金" {
		t.Fatalf("TruncateRunes(2) = %q, want 合金", got)
	}
	if got := TruncateRunes("合金弹头3", 10); got != "合金弹头3" {
		t.Fatalf("TruncateRunes(10) = %q, want 合金弹头3", got)
	}
	if got := TruncateRunes("abc", 3); got != "abc" {
		t.Fatalf("TruncateRunes(exact) = %q, want abc", got)
	}
}

func TestBuildEmbeddingDocumentTemplateAndOmission(t *testing.T) {
	t.Parallel()
	year := int64(1996)
	text, hash := BuildEmbeddingDocument(EmbeddingInput{
		Title:         "合金弹头",
		DirectoryName: "街机 FBNeo",
		PlatformID:    "fbneo",
		Genre:         "横版射击",
		Tags:          []string{"动作", "射击", "动作", "  "},
		Developer:     "Nazca",
		Publisher:     "SNK",
		ReleaseYear:   &year,
		Players:       "1-2",
		Description:   "经典像素横版过关射击游戏，外文原名 Metal Slug。",
	}, 1400)

	want := strings.Join([]string{
		"标题：合金弹头",
		"平台：街机 FBNeo (fbneo)",
		"类型：横版射击",
		"标签：动作、射击",
		"开发商：Nazca｜发行商：SNK｜年份：1996｜人数：1-2",
		"简介：经典像素横版过关射击游戏，外文原名 Metal Slug。",
	}, "\n")
	if text != want {
		t.Fatalf("text mismatch:\ngot:\n%s\nwant:\n%s", text, want)
	}

	expectedSum := sha256.Sum256([]byte("v1\n" + want))
	expectedHash := hex.EncodeToString(expectedSum[:])
	if hash != expectedHash {
		t.Fatalf("hash = %q, want %q", hash, expectedHash)
	}

	// Sparse fields omit empty sections cleanly.
	sparseText, sparseHash := BuildEmbeddingDocument(EmbeddingInput{
		Title:       "无题",
		PlatformID:  "nes",
		ReleaseYear: new(int64(0)),
	}, 1400)
	wantSparse := "标题：无题\n平台：nes"
	if sparseText != wantSparse {
		t.Fatalf("sparse text = %q, want %q", sparseText, wantSparse)
	}
	if len(sparseHash) != 64 || sparseHash == hash {
		t.Fatalf("unexpected sparseHash = %q", sparseHash)
	}
}

func TestBuildEmbeddingDocumentTruncatesWithSentenceSnap(t *testing.T) {
	t.Parallel()
	// Build a description with a sentence terminator inside the trailing 15% window.
	firstSentence := strings.Repeat("甲", 170) + "。"
	secondSentence := strings.Repeat("乙", 60) + "。"
	doc := EmbeddingInput{
		Title:       "测试游戏",
		Description: firstSentence + secondSentence,
	}
	// Header "标题：测试游戏" (7 runes) + "\n简介：" (4 runes) = 11 runes.
	// With maxInputRunes = 200, remaining = 189 runes.
	// Tail 15% of 189 is 28 runes -> windowStart = 161.
	// Period is at index 170 (>= 161), so it should snap right after "。"!
	text, _ := BuildEmbeddingDocument(doc, 200)
	if utf8.RuneCountInString(text) > 200 {
		t.Fatalf("exceeded budget: %d > 200", utf8.RuneCountInString(text))
	}
	if !strings.HasSuffix(text, "。") {
		t.Fatalf("expected sentence snap ending in 。, got tail %q", text[len(text)-18:])
	}
	if strings.Contains(text, "乙") {
		t.Fatalf("expected second sentence to be snapped away, got %q", text)
	}
}

func TestBuildEmbeddingDocumentTruncatesWithNewlineSnapAndHardFallback(t *testing.T) {
	t.Parallel()
	// Newline inside trailing 15% window snaps before newline.
	docNewline := EmbeddingInput{
		Title:       "测试",
		Description: strings.Repeat("啊", 175) + "\n" + strings.Repeat("吧", 80),
	}
	textNL, _ := BuildEmbeddingDocument(docNewline, 200)
	if strings.Contains(textNL, "吧") || strings.Contains(textNL, "\n\n") {
		t.Fatalf("expected newline snap, got %q", textNL)
	}
	if utf8.RuneCountInString(textNL) > 200 {
		t.Fatalf("exceeded budget: %d", utf8.RuneCountInString(textNL))
	}

	// No terminator in tail window falls back to hard rune truncation.
	docHard := EmbeddingInput{
		Title:       "测试",
		Description: strings.Repeat("无标点内容", 100),
	}
	textHard, hashHard := BuildEmbeddingDocument(docHard, 200)
	if got := utf8.RuneCountInString(textHard); got != 200 {
		t.Fatalf("hard truncation rune count = %d, want 200", got)
	}
	// Changing budget changes text and sourceHash deterministically.
	textSmaller, hashSmaller := BuildEmbeddingDocument(docHard, 120)
	if utf8.RuneCountInString(textSmaller) != 120 || hashSmaller == hashHard {
		t.Fatalf("expected smaller doc and distinct hash: runes=%d", utf8.RuneCountInString(textSmaller))
	}
}
