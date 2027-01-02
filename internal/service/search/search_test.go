package search

import (
	"context"
	"fmt"
	"math"
	"slices"
	"strconv"
	"testing"
	"time"

	"retrom/internal/embedclient"
	"retrom/internal/format/searchnorm"
	"retrom/internal/model"
	"retrom/internal/persistence"
)

type testRowSpec struct {
	id, title, dirID, platformID, dirName, dev, pub, genre, desc string
	year                                                         int64
	tagIDs, tagNames                                             []string
	isHack                                                       bool
	vec                                                          []float32
	modelName                                                    string
}

func makeTestRow(spec testRowSpec) persistence.SearchCatalogRow {
	var yearPtr *int64
	if spec.year > 0 {
		y := spec.year
		yearPtr = &y
	}
	row := persistence.SearchCatalogRow{
		GameID:             spec.id,
		PlatformInstanceID: spec.dirID,
		PlatformID:         spec.platformID,
		DirectoryName:      spec.dirName,
		Title:              spec.title,
		TitleInitial:       "A",
		TitleSortKey:       spec.title,
		Description:        spec.desc,
		Developer:          spec.dev,
		Publisher:          spec.pub,
		Genre:              spec.genre,
		ReleaseYear:        yearPtr,
		TagIDs:             spec.tagIDs,
		TagNames:           spec.tagNames,
		IsHack:             spec.isHack,
	}
	if len(spec.vec) > 0 && spec.modelName != "" {
		normVec, err := embedclient.NormalizeL2(spec.vec)
		if err != nil {
			panic(err)
		}
		_, hash := searchnorm.BuildEmbeddingDocument(rowToEmbeddingInput(row), model.DefaultEmbeddingMaxInputRunes)
		row.EmbeddingModel = spec.modelName
		row.EmbeddingDims = len(normVec)
		row.EmbeddingEncoding = model.EmbeddingEncodingF16LE
		row.EmbeddingHash = hash
		row.EmbeddingVector = embedclient.EncodeFloat16LE(normVec)
		row.EmbeddingStatus = model.EmbeddingStatusReady
	}
	return row
}

func sampleLexicalSnapshot() *CatalogSnapshot {
	rows := []persistence.SearchCatalogRow{
		makeTestRow(testRowSpec{
			id: "g1", title: "合金弹头", dirID: "d1", platformID: "fbneo", dirName: "街机 FBNeo",
			dev: "Nazca", pub: "SNK", genre: "横版射击",
			desc:   "经典像素横版过关射击游戏，外文原名 Metal Slug。",
			year:   1996,
			tagIDs: []string{"t-act"}, tagNames: []string{"动作"},
		}),
		makeTestRow(testRowSpec{
			id: "g2", title: "合金弹头 无限命改版", dirID: "d1", platformID: "fbneo", dirName: "街机 FBNeo",
			dev: "Nazca", pub: "SNK", genre: "横版射击",
			desc:   "改版：无限命无敌强化版 Metal Slug Hack。",
			year:   1996,
			tagIDs: []string{"t-act", "t-hack"}, tagNames: []string{"动作", "Hack"}, isHack: true,
		}),
		makeTestRow(testRowSpec{
			id: "g3", title: "恶魔城：月下夜想曲", dirID: "d2", platformID: "ps1", dirName: "PlayStation",
			dev: "Konami", pub: "Konami", genre: "动作冒险",
			desc:   "探索型动作角色扮演经典 Castlevania Symphony of the Night。",
			year:   1997,
			tagIDs: []string{"t-act", "t-rpg"}, tagNames: []string{"动作", "角色扮演"},
		}),
		makeTestRow(testRowSpec{
			id: "g4", title: "街头霸王2", dirID: "d1", platformID: "fbneo", dirName: "街机 FBNeo",
			dev: "Capcom", pub: "Capcom", genre: "格斗",
			desc:   "经典对战格斗 Street Fighter II，双人对战爽快。",
			year:   1991,
			tagIDs: []string{"t-ftg"}, tagNames: []string{"格斗"},
		}),
		makeTestRow(testRowSpec{
			id: "g5", title: "拳皇97", dirID: "d1", platformID: "fbneo", dirName: "街机 FBNeo",
			dev: "SNK", pub: "SNK", genre: "格斗",
			desc:   "人气街机格斗大作。",
			year:   1997,
			tagIDs: []string{"t-ftg"}, tagNames: []string{"格斗"},
		}),
	}
	return buildCatalogSnapshot(rows, "", 0, model.DefaultEmbeddingMaxInputRunes, 1000)
}

func assertLexicalOrder(t *testing.T, snap *CatalogSnapshot, query string, wantIDs []string) {
	t.Helper()
	tokens := searchnorm.Tokenize(query)
	hits := scoreLexical(
		snap, searchnorm.Normalize(query), tokens,
		FilterCriteria{IncludeNSFW: true}, !searchnorm.HasHackIntent(tokens),
	)
	got := make([]string, len(hits))
	for i, h := range hits {
		got[i] = h.GameID
	}
	if !slices.Equal(got, wantIDs) {
		t.Fatalf("query %q got %v, want %v", query, got, wantIDs)
	}
}

func TestLexicalScoringWeightsPinyinTradSimpAndHackPenalty(t *testing.T) {
	t.Parallel()
	snap := sampleLexicalSnapshot()

	assertLexicalOrder(t, snap, "合金弹头", []string{"g1", "g2"})
	assertLexicalOrder(t, snap, "合金弹头 无限命", []string{"g2"})
	assertLexicalOrder(t, snap, "惡魔城 月下", []string{"g3"})
	assertLexicalOrder(t, snap, "hjdt", []string{"g1", "g2"})
	assertLexicalOrder(t, snap, "hejindantou", []string{"g1", "g2"})
	assertLexicalOrder(t, snap, "qh97", []string{"g5"})
	assertLexicalOrder(t, snap, "capcom", []string{"g4"})
	assertLexicalOrder(t, snap, "1991", []string{"g4"})
	assertLexicalOrder(t, snap, "metal slug", []string{"g1", "g2"})

	singleHits := scoreLexical(snap, "h", []string{"h"}, FilterCriteria{IncludeNSFW: true}, true)
	for _, h := range singleHits {
		if h.GameID == "g1" {
			t.Fatalf("single letter 'h' should not match g1 via pinyin: %+v", h)
		}
	}
}

func TestSemanticScoreAndHybridRRFFusion(t *testing.T) {
	t.Parallel()
	rows := []persistence.SearchCatalogRow{
		makeTestRow(testRowSpec{
			id: "exact", title: "雪之恋", dirID: "d1", platformID: "krkr", dirName: "KiriKiri",
			dev: "Key", genre: "视觉小说", desc: "冬日短篇。", year: 2002,
			vec: []float32{0.6, 0.8, 0, 0}, modelName: "bge-m3",
		}),
		makeTestRow(testRowSpec{
			id: "sem-top", title: "雪国物语", dirID: "d1", platformID: "krkr", dirName: "KiriKiri",
			dev: "Studio", genre: "视觉小说", desc: "催泪雪城短篇。", year: 2005,
			vec: []float32{0.99, 0.14, 0, 0}, modelName: "bge-m3",
		}),
		makeTestRow(testRowSpec{
			id: "sem-hack", title: "雪国物语 改版", dirID: "d1", platformID: "krkr", dirName: "KiriKiri",
			dev: "Studio", genre: "视觉小说", desc: "改版。", year: 2005,
			tagIDs: []string{"t-hack"}, tagNames: []string{"Hack"}, isHack: true,
			vec: []float32{0.99, 0.14, 0, 0}, modelName: "bge-m3",
		}),
		makeTestRow(testRowSpec{
			id: "low-sim", title: "赛车总动员", dirID: "d1", platformID: "gba", dirName: "GBA",
			dev: "Other", genre: "竞速", desc: "赛车。", year: 2006,
			vec: []float32{0, 0, 1, 0}, modelName: "bge-m3",
		}),
	}
	snap := buildCatalogSnapshot(rows, "bge-m3", 4, model.DefaultEmbeddingMaxInputRunes, 1000)
	queryVec, err := embedclient.NormalizeL2([]float32{1, 0, 0, 0})
	if err != nil {
		t.Fatal(err)
	}

	semHits := scoreSemantic(snap, queryVec, FilterCriteria{IncludeNSFW: true}, 0.35)
	if len(semHits) != 3 || semHits[0].GameID != "sem-top" {
		t.Fatalf("expected 3 hits with sem-top first, got %+v", semHits)
	}

	lexHits := scoreLexical(snap, "雪之恋", []string{"雪之恋"}, FilterCriteria{IncludeNSFW: true}, true)
	fused := fuseRRF(snap, "雪之恋", lexHits, semHits, true)
	if len(fused) != 3 || fused[0].GameID != "exact" || fused[1].GameID != "sem-top" || fused[2].GameID != "sem-hack" {
		t.Fatalf("unexpected fused order: %+v", fused)
	}
	if fused[0].LexicalScore == nil || fused[0].SemanticScore == nil {
		t.Fatalf("expected both lexical & semantic scores populated: %+v", fused[0])
	}
}

func TestHydrateCandidatesConsecutiveEmptyRoundsAndMaxRoundsGuards(t *testing.T) {
	t.Parallel()
	candidates := make([]string, 300)
	for i := range candidates {
		candidates[i] = fmt.Sprintf("game-%03d", i)
	}

	calls := 0
	got, err := hydrateCandidates(t.Context(), func(_ context.Context, ids []string) ([]model.Game, error) {
		calls++
		if len(ids) != minHydrationWindow {
			t.Errorf("round %d batch len = %d, want %d", calls, len(ids), minHydrationWindow)
		}
		return []model.Game{}, nil
	}, candidates, 0, 20)
	if err != nil || len(got) != 0 || calls != maxConsecutiveEmptyRounds {
		t.Fatalf("empty guard: len=%d calls=%d err=%v", len(got), calls, err)
	}

	calls = 0
	got, err = hydrateCandidates(t.Context(), func(_ context.Context, ids []string) ([]model.Game, error) {
		calls++
		if calls == 2 {
			return []model.Game{{ID: ids[0]}, {ID: ids[1]}}, nil
		}
		return []model.Game{}, nil
	}, candidates, 0, 10)
	if err != nil || len(got) != 2 || calls != maxTotalHydrationRounds {
		t.Fatalf("reset + max-rounds guard: len=%d calls=%d err=%v", len(got), calls, err)
	}

	calls = 0
	got, err = hydrateCandidates(t.Context(), func(_ context.Context, ids []string) ([]model.Game, error) {
		calls++
		return []model.Game{{ID: ids[0]}, {ID: ids[1]}, {ID: ids[2]}}, nil
	}, candidates, 10, 5)
	if err != nil || len(got) != 5 || calls != 2 || got[0].ID != "game-010" {
		t.Fatalf("partial fill: len=%d calls=%d err=%v", len(got), calls, err)
	}
}

func TestSimilarRankingDiversityCapAndMetadataFallback(t *testing.T) {
	t.Parallel()
	rows := []persistence.SearchCatalogRow{
		makeTestRow(testRowSpec{
			id: "target", title: "合金弹头 1", dirID: "d1", platformID: "fbneo", dirName: "FBNeo",
			dev: "Nazca", pub: "SNK", genre: "横版射击", desc: "原版", year: 1996,
			tagIDs: []string{"t-act", "t-stg"}, tagNames: []string{"动作", "射击"},
			vec: []float32{1, 0, 0, 0}, modelName: "bge-m3",
		}),
		makeTestRow(testRowSpec{
			id: "ms2", title: "合金弹头 2", dirID: "d1", platformID: "fbneo", dirName: "FBNeo",
			dev: "Nazca", pub: "SNK", genre: "横版射击", desc: "续作2", year: 1998,
			tagIDs: []string{"t-act", "t-stg"}, tagNames: []string{"动作", "射击"},
			vec: []float32{0.99, 0.1, 0, 0}, modelName: "bge-m3",
		}),
		makeTestRow(testRowSpec{
			id: "ms3", title: "合金弹头 3", dirID: "d1", platformID: "fbneo", dirName: "FBNeo",
			dev: "Nazca", pub: "SNK", genre: "横版射击", desc: "续作3", year: 2000,
			tagIDs: []string{"t-act", "t-stg"}, tagNames: []string{"动作", "射击"},
			vec: []float32{0.98, 0.15, 0, 0}, modelName: "bge-m3",
		}),
		makeTestRow(testRowSpec{
			id: "ms4", title: "合金弹头 4", dirID: "d1", platformID: "fbneo", dirName: "FBNeo",
			dev: "Nazca", pub: "SNK", genre: "横版射击", desc: "续作4", year: 2002,
			tagIDs: []string{"t-act", "t-stg"}, tagNames: []string{"动作", "射击"},
			vec: []float32{0.97, 0.2, 0, 0}, modelName: "bge-m3",
		}),
		makeTestRow(testRowSpec{
			id: "contra", title: "魂斗罗", dirID: "d2", platformID: "nes", dirName: "NES",
			dev: "Konami", pub: "Konami", genre: "横版射击", desc: "经典横版射击", year: 1987,
			tagIDs: []string{"t-act", "t-stg"}, tagNames: []string{"动作", "射击"},
			vec: []float32{0.85, 0.5, 0, 0}, modelName: "bge-m3",
		}),
		makeTestRow(testRowSpec{
			id: "ms-hack", title: "合金弹头 无敌版", dirID: "d1", platformID: "fbneo", dirName: "FBNeo",
			dev: "Nazca", pub: "SNK", genre: "横版射击", desc: "改版", year: 1996,
			tagIDs: []string{"t-act", "t-stg", "t-hack"}, tagNames: []string{"动作", "射击", "Hack"}, isHack: true,
			vec: []float32{0.995, 0.05, 0, 0}, modelName: "bge-m3",
		}),
	}
	snap := buildCatalogSnapshot(rows, "bge-m3", 4, model.DefaultEmbeddingMaxInputRunes, 1000)
	_, targetIdx, ok := snap.entryByID("target")
	if !ok {
		t.Fatal("missing target")
	}

	criteria := FilterCriteria{IncludeNSFW: true, ExcludeHack: true}
	for label, ids := range map[string][]string{
		"semantic": rankSimilarSemantic(snap, targetIdx, criteria),
		"metadata": rankSimilarMetadata(snap, targetIdx, criteria),
	} {
		if len(ids) != 3 || slices.Contains(ids, "ms-hack") || slices.Contains(ids, "ms4") || !slices.Contains(ids, "contra") {
			t.Fatalf("%s similar ids = %v, want 3 diverse non-hack hits including contra", label, ids)
		}
	}
}

func TestScale20000CatalogMemoryAndLatencyBudget(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping 20,000-game scale benchmark test in -short mode")
	}
	const (
		totalGames = 20000
		dims       = 1024
	)
	baseVec := make([]float32, dims)
	for i := range dims {
		baseVec[i] = float32(math.Sin(float64(i)*0.11 + 0.2))
	}
	normBase, err := embedclient.NormalizeL2(baseVec)
	if err != nil {
		t.Fatal(err)
	}

	entries := make([]CatalogEntry, totalGames)
	decoded := make([][]float32, totalGames)
	for i := range totalGames {
		id := fmt.Sprintf("00000000-0000-4000-8000-%012d", i)
		title := "经典像素动作游戏 " + strconv.Itoa(i)
		if i%5 == 0 {
			title = "合金弹头 " + strconv.Itoa(i)
		}
		entries[i] = CatalogEntry{
			GameID: id, PlatformInstanceID: "dir-1", PlatformID: "fbneo", DirectoryName: "街机 FBNeo",
			Title: title, TitleInitial: "J", TitleSortKey: title, TitleNorm: searchnorm.Normalize(title),
			TitlePinyin: "jingdianxiangsu", TitleInitials: "jdxs", DevNorm: "capcom", GenreNorm: "动作",
			DescNorm: "经典像素横版过关动作游戏，支持双人合作游玩。",
			TagIDs:   []string{"t1", "t2"}, TagNames: []string{"动作", "双人"}, TagNamesNorm: []string{"动作", "双人"},
			VecIndex: -1,
		}
		decoded[i] = normBase
	}
	snap := finalizeSnapshot(entries, decoded, dims, totalGames, "bge-m3", 1000)

	const maxExpectedBytes = 120 * 1024 * 1024
	if snap.VectorCount != totalGames || snap.MemoryBytes <= 78*1024*1024 || snap.MemoryBytes > maxExpectedBytes {
		t.Fatalf("unexpected 20k snapshot metrics: vectors=%d memMiB=%.2f",
			snap.VectorCount, float64(snap.MemoryBytes)/(1024*1024))
	}

	semStart := time.Now()
	semHits := scoreSemantic(snap, normBase, FilterCriteria{IncludeNSFW: true}, 0.35)
	semElapsed := time.Since(semStart)
	if len(semHits) != rrfRecallTopK {
		t.Fatalf("expected %d semantic hits, got %d", rrfRecallTopK, len(semHits))
	}

	lexStart := time.Now()
	lexHits := scoreLexical(snap, "合金弹头 capcom", []string{"合金弹头", "capcom"}, FilterCriteria{IncludeNSFW: true}, true)
	lexElapsed := time.Since(lexStart)
	if len(lexHits) != totalGames/5 {
		t.Fatalf("expected %d lexical hits, got %d", totalGames/5, len(lexHits))
	}
	t.Logf("20,000 x 1,024 scale check: memory=%.2f MiB, semantic_scan=%v, lexical_scan=%v",
		float64(snap.MemoryBytes)/(1024*1024), semElapsed, lexElapsed)
}

func BenchmarkDotProduct20000x1024(b *testing.B) {
	const (
		totalGames = 20000
		dims       = 1024
	)
	queryVec := make([]float32, dims)
	for i := range dims {
		queryVec[i] = float32(math.Cos(float64(i) * 0.07))
	}
	queryVec, _ = embedclient.NormalizeL2(queryVec)

	vectors := make([]float32, totalGames*dims)
	entries := make([]CatalogEntry, totalGames)
	for i := range totalGames {
		copy(vectors[i*dims:(i+1)*dims], queryVec)
		entries[i] = CatalogEntry{
			GameID:       fmt.Sprintf("g-%d", i),
			TitleSortKey: fmt.Sprintf("g-%05d", i),
			VecIndex:     i,
		}
	}
	snap := &CatalogSnapshot{
		Entries:     entries,
		Vectors:     vectors,
		Dimensions:  dims,
		VectorCount: totalGames,
	}
	criteria := FilterCriteria{IncludeNSFW: true}
	b.ResetTimer()
	for range b.N {
		hits := scoreSemantic(snap, queryVec, criteria, 0.35)
		if len(hits) == 0 {
			b.Fatal("empty hits")
		}
	}
}
