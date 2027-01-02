package search

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"sync"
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
			vec: []float32{0.90, 0.436, 0, 0}, modelName: "bge-m3",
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
			id: "tail-noise", title: "冬日杂谈", dirID: "d1", platformID: "krkr", dirName: "KiriKiri",
			dev: "Other", genre: "视觉小说", desc: "边缘相关。", year: 2005,
			vec: []float32{0.70, 0.714, 0, 0}, modelName: "bge-m3",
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

	semHits := scoreSemantic(snap, queryVec, FilterCriteria{IncludeNSFW: true}, model.DefaultEmbeddingMinSimilarity)
	if len(semHits) != 3 || semHits[0].GameID != "sem-top" {
		t.Fatalf("expected 3 hits with tail-noise pruned, got %+v", semHits)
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

func TestEmbeddingImmutableFieldsAndEditRejection(t *testing.T) {
	t.Parallel()
	configuredAutoDims := model.EmbeddingProviderConfig{
		Enabled:        true,
		BaseURL:        "https://api.example.com/v1",
		APIKey:         "secret-key-1234",
		Model:          "@cf/baai/bge-m3",
		Dimensions:     0,
		MaxInputRunes:  model.DefaultEmbeddingMaxInputRunes,
		BatchSize:      32,
		Concurrency:    2,
		QueryTimeoutMs: 3000,
		MinSimilarity:  0.35,
	}
	configuredExplicitDims := configuredAutoDims
	configuredExplicitDims.Dimensions = 1024
	configuredExplicitDims.MaxInputRunes = 2000

	cases := []struct {
		name     string
		existing model.EmbeddingProviderConfig
		next     model.EmbeddingProviderConfig
		want     bool
	}{
		{
			name:     "mutable_fields_only_auto_dims",
			existing: configuredAutoDims,
			next: model.EmbeddingProviderConfig{
				Enabled:        false,
				BaseURL:        "https://mirror.example.com/v1",
				APIKey:         "new-key",
				Model:          "  @cf/baai/bge-m3  ",
				Dimensions:     0,
				MaxInputRunes:  0, // normalizes to default 1400
				BatchSize:      16,
				Concurrency:    4,
				QueryTimeoutMs: 5000,
				MinSimilarity:  0.45,
			},
			want: false,
		},
		{
			name:     "mutable_fields_only_explicit_dims",
			existing: configuredExplicitDims,
			next: model.EmbeddingProviderConfig{
				Enabled:       true,
				BaseURL:       "https://mirror.example.com/v1",
				Model:         "@cf/baai/bge-m3",
				Dimensions:    1024,
				MaxInputRunes: 2000,
			},
			want: false,
		},
		{
			name:     "change_model",
			existing: configuredAutoDims,
			next:     model.EmbeddingProviderConfig{Model: "bge-m3", Dimensions: 0, MaxInputRunes: 1400},
			want:     true,
		},
		{
			name:     "change_dims_zero_to_explicit",
			existing: configuredAutoDims,
			next:     model.EmbeddingProviderConfig{Model: "@cf/baai/bge-m3", Dimensions: 1024, MaxInputRunes: 1400},
			want:     true,
		},
		{
			name:     "change_dims_explicit_to_zero",
			existing: configuredExplicitDims,
			next:     model.EmbeddingProviderConfig{Model: "@cf/baai/bge-m3", Dimensions: 0, MaxInputRunes: 2000},
			want:     true,
		},
		{
			name:     "change_dims_explicit_to_other",
			existing: configuredExplicitDims,
			next:     model.EmbeddingProviderConfig{Model: "@cf/baai/bge-m3", Dimensions: 512, MaxInputRunes: 2000},
			want:     true,
		},
		{
			name:     "change_max_input_runes_default_to_custom",
			existing: configuredAutoDims,
			next:     model.EmbeddingProviderConfig{Model: "@cf/baai/bge-m3", Dimensions: 0, MaxInputRunes: 2000},
			want:     true,
		},
		{
			name:     "change_max_input_runes_custom_to_omitted_default",
			existing: configuredExplicitDims,
			next:     model.EmbeddingProviderConfig{Model: "@cf/baai/bge-m3", Dimensions: 1024, MaxInputRunes: 0},
			want:     true,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			if got := embeddingImmutableFieldsChanged(tc.existing, tc.next); got != tc.want {
				t.Fatalf("embeddingImmutableFieldsChanged = %v, want %v", got, tc.want)
			}
		})
	}

	mgr := NewManager(nil, nil, nil, time.Now, true)
	mgr.config = configuredAutoDims
	for _, badInput := range []model.EmbeddingProviderConfig{
		{Enabled: true, BaseURL: "https://api.example.com/v1", Model: "other-model"},
		{Enabled: true, BaseURL: "https://api.example.com/v1", Model: "@cf/baai/bge-m3", Dimensions: 1024},
		{Enabled: true, BaseURL: "https://api.example.com/v1", Model: "@cf/baai/bge-m3", MaxInputRunes: 2000},
	} {
		if _, err := mgr.SaveConfig(t.Context(), "admin", badInput); !errors.Is(err, ErrEmbeddingConfigImmutable) {
			t.Fatalf("SaveConfig(%+v) err = %v, want ErrEmbeddingConfigImmutable", badInput, err)
		}
	}
	if _, err := mgr.SaveConfig(t.Context(), "admin", model.EmbeddingProviderConfig{
		Enabled: true, BaseURL: "https://api.example.com/v1", Model: "@cf/baai/bge-m3", Dimensions: 64,
	}); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("invalid dimensions err = %v, want ErrInvalid", err)
	}
}

func TestEmbeddingProbeCredentialReuse(t *testing.T) {
	t.Parallel()
	var (
		mu       sync.Mutex
		lastAuth string
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		lastAuth = r.Header.Get("Authorization")
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": []map[string]any{{"index": 0, "embedding": []float64{0.8, 0.6, 0, 0}}},
		})
	}))
	t.Cleanup(srv.Close)

	configured := model.EmbeddingProviderConfig{
		Enabled: true, BaseURL: srv.URL + "/v1", APIKey: "saved-secret-key", Model: "bge-m3",
	}
	cases := []struct {
		name     string
		saved    model.EmbeddingProviderConfig
		req      model.EmbeddingTestRequest
		wantAuth string
	}{
		{
			name:     "unconfigured_explicit_key",
			saved:    model.DefaultEmbeddingProviderConfig(),
			req:      model.EmbeddingTestRequest{BaseURL: srv.URL + "/v1", APIKey: "initial-key", Model: "bge-m3"},
			wantAuth: "Bearer initial-key",
		},
		{
			name:     "unconfigured_blank_key",
			saved:    model.DefaultEmbeddingProviderConfig(),
			req:      model.EmbeddingTestRequest{BaseURL: srv.URL + "/v1", Model: "bge-m3"},
			wantAuth: "",
		},
		{
			name:     "configured_blank_key_matching_url_reuses_saved",
			saved:    configured,
			req:      model.EmbeddingTestRequest{BaseURL: srv.URL + "/v1/", Model: "bge-m3"},
			wantAuth: "Bearer saved-secret-key",
		},
		{
			name:     "configured_blank_key_different_url_does_not_leak_saved",
			saved:    configured,
			req:      model.EmbeddingTestRequest{BaseURL: srv.URL + "/other-v1", Model: "bge-m3"},
			wantAuth: "",
		},
		{
			name:     "configured_explicit_key_overrides_saved",
			saved:    configured,
			req:      model.EmbeddingTestRequest{BaseURL: srv.URL + "/v1", APIKey: "override-key", Model: "bge-m3"},
			wantAuth: "Bearer override-key",
		},
	}

	mgr := NewManager(nil, nil, nil, time.Now, true)
	for _, tc := range cases {
		mgr.config = tc.saved
		res, err := mgr.TestEmbedding(t.Context(), tc.req)
		mu.Lock()
		gotAuth := lastAuth
		mu.Unlock()
		if err != nil || !res.OK || res.Dimensions != 4 || gotAuth != tc.wantAuth {
			t.Fatalf("case %s: res=%+v auth=%q wantAuth=%q err=%v", tc.name, res, gotAuth, tc.wantAuth, err)
		}
	}
}

func unitVecForSim(sim float64) []float32 {
	return []float32{float32(sim), float32(math.Sqrt(max(0, 1-sim*sim))), 0, 0}
}

func TestSemanticRelativeTop1TailCutoff(t *testing.T) {
	t.Parallel()
	queryVec := []float32{1, 0, 0, 0}
	criteria := FilterCriteria{IncludeNSFW: true}

	highRows := []persistence.SearchCatalogRow{
		makeTestRow(testRowSpec{id: "top1", title: "猫娘乐园 1", vec: unitVecForSim(0.71), modelName: "bge-m3"}),
		makeTestRow(testRowSpec{id: "keep", title: "猫娘乐园 2", vec: unitVecForSim(0.62), modelName: "bge-m3"}),
		makeTestRow(testRowSpec{id: "prune1", title: "尾噪A", vec: unitVecForSim(0.58), modelName: "bge-m3"}),
		makeTestRow(testRowSpec{id: "prune2", title: "尾噪B", vec: unitVecForSim(0.45), modelName: "bge-m3"}),
	}
	highSnap := buildCatalogSnapshot(highRows, "bge-m3", 4, model.DefaultEmbeddingMaxInputRunes, 1000)
	highHits := scoreSemantic(highSnap, queryVec, criteria, model.DefaultEmbeddingMinSimilarity)
	gotHigh := make([]string, len(highHits))
	for i, h := range highHits {
		gotHigh[i] = h.GameID
	}
	if !slices.Equal(gotHigh, []string{"top1", "keep"}) {
		t.Fatalf("high-top1 relative cutoff got %v, want [top1 keep]", gotHigh)
	}

	// Cross-lingual / regional hits near floor (e.g. 薩爾達 at 0.397/0.387/0.383) stay intact.
	lowTopRows := []persistence.SearchCatalogRow{
		makeTestRow(testRowSpec{id: "z1", title: "塞尔达传说 1", vec: unitVecForSim(0.397), modelName: "bge-m3"}),
		makeTestRow(testRowSpec{id: "z2", title: "塞尔达传说 2", vec: unitVecForSim(0.387), modelName: "bge-m3"}),
		makeTestRow(testRowSpec{id: "z3", title: "塞尔达传说 3", vec: unitVecForSim(0.383), modelName: "bge-m3"}),
		makeTestRow(testRowSpec{id: "drop", title: "无关游戏", vec: unitVecForSim(0.360), modelName: "bge-m3"}),
	}
	lowSnap := buildCatalogSnapshot(lowTopRows, "bge-m3", 4, model.DefaultEmbeddingMaxInputRunes, 1000)
	lowHits := scoreSemantic(lowSnap, queryVec, criteria, model.DefaultEmbeddingMinSimilarity)
	gotLow := make([]string, len(lowHits))
	for i, h := range lowHits {
		gotLow[i] = h.GameID
	}
	if !slices.Equal(gotLow, []string{"z1", "z2", "z3"}) {
		t.Fatalf("cross-lingual near-floor hits got %v, want [z1 z2 z3]", gotLow)
	}
}

func TestHybridRRFWeightingAndLexicalTieBreak(t *testing.T) {
	t.Parallel()
	// Bare-ASCII pinyin query "emc": lexical matches 恶魔城, semantic erroneously returns 电精 (0.44).
	rows := []persistence.SearchCatalogRow{
		makeTestRow(testRowSpec{
			id: "dj", title: "电精", dirID: "d1", platformID: "fbneo", dirName: "FBNeo",
			vec: unitVecForSim(0.44), modelName: "bge-m3",
		}),
		makeTestRow(testRowSpec{
			id: "c1", title: "恶魔城 月下夜想曲", dirID: "d1", platformID: "ps1", dirName: "PS1",
			vec: unitVecForSim(0.10), modelName: "bge-m3",
		}),
		makeTestRow(testRowSpec{
			id: "c2", title: "恶魔城 苍月的十字架", dirID: "d1", platformID: "nds", dirName: "NDS",
			vec: unitVecForSim(0.10), modelName: "bge-m3",
		}),
	}
	snap := buildCatalogSnapshot(rows, "bge-m3", 4, model.DefaultEmbeddingMaxInputRunes, 1000)
	criteria := FilterCriteria{IncludeNSFW: true}
	lexHits := scoreLexical(snap, "emc", []string{"emc"}, criteria, true)
	semHits := scoreSemantic(snap, []float32{1, 0, 0, 0}, criteria, model.DefaultEmbeddingMinSimilarity)
	fused := fuseRRF(snap, "emc", lexHits, semHits, true)
	if len(fused) != 3 || fused[0].GameID != "c1" || fused[1].GameID != "c2" || fused[2].GameID != "dj" {
		t.Fatalf("pinyin hybrid hijacked by semantic noise: got %+v", fused)
	}

	// Exact RRF score tie: lexical rank 33 (1.5 / 93) == semantic rank 2 (1.0 / 62).
	// Even when semantic-only entry sorts earlier alphabetically ("000-sem" < "zzz-lex"), lexical wins.
	tieEntries := make([]CatalogEntry, 35)
	for i := range tieEntries {
		tieEntries[i] = CatalogEntry{
			GameID:       fmt.Sprintf("g-%02d", i),
			Title:        fmt.Sprintf("m-%02d", i),
			TitleSortKey: fmt.Sprintf("m-%02d", i),
			TitleNorm:    fmt.Sprintf("m-%02d", i),
		}
	}
	tieEntries[32].GameID = "zzz-lex"
	tieEntries[32].TitleSortKey = "zzz-lex"
	tieEntries[34].GameID = "000-sem"
	tieEntries[34].TitleSortKey = "000-sem"
	tieSnap := &CatalogSnapshot{Entries: tieEntries}

	tieLex := make([]LexicalHit, 33)
	for i := range tieLex {
		tieLex[i] = LexicalHit{EntryIdx: i, GameID: tieEntries[i].GameID, Score: 100 - float64(i)}
	}
	tieSem := []SemanticHit{
		{EntryIdx: 33, GameID: tieEntries[33].GameID, Similarity: 0.90},
		{EntryIdx: 34, GameID: tieEntries[34].GameID, Similarity: 0.85},
	}
	tieFused := fuseRRF(tieSnap, "other", tieLex, tieSem, true)
	lexPos, semPos := -1, -1
	for i, h := range tieFused {
		if h.GameID == "zzz-lex" {
			lexPos = i
		}
		if h.GameID == "000-sem" {
			semPos = i
		}
	}
	if lexPos < 0 || semPos < 0 || lexPos >= semPos {
		t.Fatalf("expected lexical tie-break ahead of semantic-only (lexPos=%d semPos=%d)", lexPos, semPos)
	}
}

func TestSeriesPrefixKeyFranchiseStemAndSimilarDiversity(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"恶魔城 苍月的十字架":                "恶魔城",
		"恶魔城 晓月圆舞曲":                 "恶魔城",
		"恶魔城：月下夜想曲":                 "恶魔城",
		"恶魔城X":                      "恶魔城",
		"合金弹头3加强版":                  "合金弹头",
		"合金弹头XX":                    "合金弹头",
		"合金弹头 无敌版":                  "合金弹头",
		"合金弹头 3 (无敌版)":              "合金弹头",
		"拳皇97风云再起":                  "拳皇",
		"猫娘乐园 Vol.1":                "猫娘乐园",
		"真 三国无双 猛将传":                "真 三国无双",
		"Metal Slug 3":              "metal slug",
		"Metal Slug X":              "metal slug",
		"Street Fighter II":         "street fighter",
		"TRUE REMEMBRANCE -remake-": "true remembrance",
		"1945 III":                  "1945",
		"2048":                      "2048",
	}
	for title, want := range cases {
		if got := seriesPrefixKey(searchnorm.Normalize(title)); got != want {
			t.Errorf("seriesPrefixKey(%q) = %q, want %q", title, got, want)
		}
	}

	rows := []persistence.SearchCatalogRow{
		makeTestRow(testRowSpec{id: "anchor", title: "恶魔城 血族", vec: unitVecForSim(1.0), modelName: "bge-m3"}),
		makeTestRow(testRowSpec{id: "cv1", title: "恶魔城 苍月的十字架", vec: unitVecForSim(0.98), modelName: "bge-m3"}),
		makeTestRow(testRowSpec{id: "cv2", title: "恶魔城 晓月圆舞曲", vec: unitVecForSim(0.97), modelName: "bge-m3"}),
		makeTestRow(testRowSpec{id: "cv3", title: "恶魔城 白夜协奏曲", vec: unitVecForSim(0.96), modelName: "bge-m3"}),
		makeTestRow(testRowSpec{id: "ms1", title: "合金弹头3加强版", vec: unitVecForSim(0.94), modelName: "bge-m3"}),
		makeTestRow(testRowSpec{id: "ms2", title: "合金弹头4加强版", vec: unitVecForSim(0.93), modelName: "bge-m3"}),
		makeTestRow(testRowSpec{id: "ms3", title: "合金弹头XX", vec: unitVecForSim(0.92), modelName: "bge-m3"}),
		makeTestRow(testRowSpec{id: "contra", title: "魂斗罗", vec: unitVecForSim(0.85), modelName: "bge-m3"}),
	}
	snap := buildCatalogSnapshot(rows, "bge-m3", 4, model.DefaultEmbeddingMaxInputRunes, 1000)
	_, anchorIdx, _ := snap.entryByID("anchor")
	ids := rankSimilarSemantic(snap, anchorIdx, FilterCriteria{IncludeNSFW: true})
	wantIDs := []string{"cv1", "cv2", "ms1", "ms2", "contra"}
	if !slices.Equal(ids, wantIDs) {
		t.Fatalf("similar diversity cap got %v, want %v", ids, wantIDs)
	}
}

func TestExactDevPubOutranksPinyinAndHackExactTitleAnchorSuppressed(t *testing.T) {
	t.Parallel()
	rows := []persistence.SearchCatalogRow{
		makeTestRow(testRowSpec{
			id: "snk-exact", title: "拳皇97", dev: "SNK", pub: "SNK",
			vec: unitVecForSim(0.80), modelName: "bge-m3",
		}),
		makeTestRow(testRowSpec{
			id: "snk-word", title: "侍魂", dev: "SNK Playmore", pub: "SNK Playmore",
			vec: unitVecForSim(0.80), modelName: "bge-m3",
		}),
		makeTestRow(testRowSpec{
			id: "sonic-pinyin", title: "马里奥与索尼克", dev: "Sega", pub: "Nintendo",
			vec: unitVecForSim(0.80), modelName: "bge-m3",
		}),
		makeTestRow(testRowSpec{
			id: "snk-substr", title: "合金测试", dev: "mysnkcorp", pub: "Other",
			vec: unitVecForSim(0.80), modelName: "bge-m3",
		}),
		makeTestRow(testRowSpec{
			id: "cv-hack", title: "恶魔城", dev: "Konami", isHack: true,
			tagIDs: []string{"t-hack"}, tagNames: []string{"Hack"},
			vec: unitVecForSim(0.85), modelName: "bge-m3",
		}),
		makeTestRow(testRowSpec{
			id: "cv-official", title: "恶魔城：月下夜想曲", dev: "Konami",
			vec: unitVecForSim(0.95), modelName: "bge-m3",
		}),
	}
	snap := buildCatalogSnapshot(rows, "bge-m3", 4, model.DefaultEmbeddingMaxInputRunes, 1000)
	criteria := FilterCriteria{IncludeNSFW: true}

	// Exact/whole-word dev/pub ("SNK", "SNK Playmore" -> 34) outrank pinyin ("马里奥与索尼克" -> 30)
	// and substring-only dev ("mysnkcorp" -> 25). Tie between snk-word ("侍魂") and snk-exact ("拳皇97")
	// breaks deterministically by TitleSortKey.
	assertLexicalOrder(t, snap, "SNK", []string{"snk-word", "snk-exact", "sonic-pinyin", "snk-substr"})

	// Non-hack query "恶魔城": official entry must beat Hack literally named "恶魔城".
	lexHits := scoreLexical(snap, "恶魔城", []string{"恶魔城"}, criteria, true)
	semHits := scoreSemantic(snap, []float32{1, 0, 0, 0}, criteria, model.DefaultEmbeddingMinSimilarity)
	fusedNoHackIntent := fuseRRF(snap, "恶魔城", lexHits, semHits, true)
	if len(fusedNoHackIntent) < 2 || fusedNoHackIntent[0].GameID != "cv-official" {
		t.Fatalf("hack exact-title anchor leaked without hack intent: got %+v", fusedNoHackIntent)
	}

	// Explicit hack-intent mode (applyHackPenalty=false): Hack retains exact-title anchor.
	fusedWithHackIntent := fuseRRF(snap, "恶魔城", lexHits, semHits, false)
	if len(fusedWithHackIntent) < 2 || fusedWithHackIntent[0].GameID != "cv-hack" {
		t.Fatalf("hack exact-title anchor should apply when hack penalty disabled: got %+v", fusedWithHackIntent)
	}
}

func TestEmbeddingErrorClassificationAndSanitization(t *testing.T) {
	t.Parallel()
	const secret = "sk-live-super-secret-98765"

	rawErr := "POST https://admin:topsecret@api.example.com/v1/embeddings?api_key=" + secret +
		": http 401 (Authorization: Bearer " + secret + " invalid key " + secret + ")"
	sanitized := sanitizeEmbeddingError(rawErr, secret)
	for _, leaked := range []string{secret, "topsecret", "admin:topsecret"} {
		if containsAnyNeedle(sanitized, []string{leaked}) {
			t.Fatalf("sanitizeEmbeddingError leaked %q in %q", leaked, sanitized)
		}
	}
	if safeURL := sanitizeBaseURL("https://user:pass@api.example.com/v1?token=abc#frag"); safeURL != "https://api.example.com/v1" {
		t.Fatalf("sanitizeBaseURL = %q, want https://api.example.com/v1", safeURL)
	}

	classifyCases := []struct {
		name     string
		err      error
		wantCat  string
		wantPart string
	}{
		{"context", embedclient.ErrContextLengthExceeded, "context_length", "上下文长度"},
		{"dims", embedclient.ErrDimensionMismatch, "dimension_mismatch", "维度"},
		{"nonfinite", embedclient.ErrNonFiniteVector, "invalid_vector", "NaN/Inf"},
		{"zeronorm", embedclient.ErrZeroNormVector, "zero_vector", "零向量"},
		{"invalid_resp", embedclient.ErrInvalidResponse, "invalid_response", "响应格式"},
		{"auth_401", errors.New("http 401 (unauthorized)"), "auth_denied", "鉴权"},
		{"rate_429", errors.New("http 429 (rate limit exceeded)"), "rate_limited", "限流"},
		{"not_found_404", errors.New("http 404 (model not found)"), "not_found", "不存在"},
		{"upstream_503", errors.New("http 503 (service unavailable)"), "upstream_5xx", "暂不可用"},
		{"conn_refused", errors.New("dial tcp 127.0.0.1:11434: connect: connection refused"), "conn_refused", "连接被拒绝"},
		{"timeout", errors.New("context deadline exceeded"), "timeout", "超时"},
	}
	for _, tc := range classifyCases {
		reason, cat := classifyEmbeddingError(tc.err, tc.err.Error())
		if cat != tc.wantCat || !containsAnyNeedle(reason, []string{tc.wantPart}) {
			t.Fatalf("classify(%s) = (%q, %q), want cat=%q containing %q", tc.name, reason, cat, tc.wantCat, tc.wantPart)
		}
	}
}

func TestEmbeddingFailureLogBuildersAndRedaction(t *testing.T) {
	t.Parallel()
	const secret = "sk-live-super-secret-98765"
	rawErr := "POST https://admin:topsecret@api.example.com/v1/embeddings?api_key=" + secret +
		": http 401 (Authorization: Bearer " + secret + ")"
	cfg := model.EmbeddingProviderConfig{
		BaseURL: "https://user:pass@embed.example.com/v1?api_key=" + secret,
		APIKey:  secret,
		Model:   "@cf/baai/bge-m3",
	}
	batch := []embedclient.BatchItem{
		{ID: "game-1", Runes: 120},
		{ID: "game-2", Runes: 240},
	}

	assertBatchFailureLog(t, cfg, batch, rawErr, secret)
	assertSingleAndShrinkLogs(t, cfg, batch[0])
}

func assertBatchFailureLog(
	t *testing.T,
	cfg model.EmbeddingProviderConfig,
	batch []embedclient.BatchItem,
	rawErr, secret string,
) {
	t.Helper()
	batchLog := buildBatchEmbedFailureLog(cfg, batch, errors.New(rawErr))
	if batchLog.Catalog != model.AppLogCatalogSearch || batchLog.Level != model.AppLogLevelError {
		t.Fatalf("unexpected batchLog metadata: %+v", batchLog)
	}
	if batchLog.EventCode != eventCodeEmbeddingBatchFailed ||
		batchLog.Fingerprint != "embedding_batch_failed|@cf/baai/bge-m3|auth_denied" ||
		batchLog.TargetKey != "game-1 (+1)" {
		t.Fatalf("unexpected batchLog identity: %+v", batchLog)
	}
	if containsAnyNeedle(batchLog.Summary+batchLog.Detail, []string{secret, "user:pass", "topsecret"}) {
		t.Fatalf("batchLog leaked secret: %+v", batchLog)
	}
}

func assertSingleAndShrinkLogs(
	t *testing.T,
	cfg model.EmbeddingProviderConfig,
	item embedclient.BatchItem,
) {
	t.Helper()
	ctxLog := buildSingleEmbedFailureLog(cfg, item, "超长游戏", embedclient.ErrContextLengthExceeded)
	if ctxLog.Catalog != model.AppLogCatalogSearch || ctxLog.EventCode != eventCodeEmbeddingItemFailed {
		t.Fatalf("unexpected single context log metadata: %+v", ctxLog)
	}
	if ctxLog.TargetKey != "game-1" ||
		ctxLog.Fingerprint != "embedding_item_failed|@cf/baai/bge-m3|game-1|context_length" ||
		!containsAnyNeedle(ctxLog.Summary, []string{"超长游戏", "上下文长度"}) {
		t.Fatalf("unexpected single context log content: %+v", ctxLog)
	}

	shrinkLog := buildShrinkWarningLog("game-1", "超长游戏", cfg.Model, 1400, 700)
	if shrinkLog.Catalog != model.AppLogCatalogSearch || shrinkLog.Level != model.AppLogLevelWarn {
		t.Fatalf("unexpected shrinkLog metadata: %+v", shrinkLog)
	}
	if shrinkLog.EventCode != eventCodeEmbeddingContextShrunk ||
		shrinkLog.Fingerprint != "embedding_context_shrunk|@cf/baai/bge-m3" ||
		!containsAnyNeedle(shrinkLog.Detail, []string{"gameId=game-1", "model=@cf/baai/bge-m3", "shrunkRunes=700"}) {
		t.Fatalf("unexpected shrinkLog content: %+v", shrinkLog)
	}
}
