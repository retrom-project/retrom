// Package search implements Retrom's unified hybrid search (multi-field lexical + opt-in
// semantic vector RRF), similar-game recommendations, and background embedding worker.
package search

import (
	"math"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unsafe"

	"retrom/internal/embedclient"
	"retrom/internal/format/searchnorm"
	"retrom/internal/model"
	"retrom/internal/persistence"
)

// CatalogEntry is one published game's precomputed lexical, metadata, and vector slot record.
type CatalogEntry struct {
	GameID             string
	PlatformInstanceID string
	PlatformID         string
	DirectoryName      string
	Title              string
	TitleInitial       string
	TitleSortKey       string

	TitleNorm      string
	SortNameNorm   string
	TitlePinyin    string
	TitleInitials  string
	SortPinyin     string
	SortInitials   string
	DevNorm        string
	PubNorm        string
	DirNorm        string
	GenreNorm      string
	ReleaseYearStr string
	DescNorm       string

	TagIDs         []string
	TagNames       []string
	TagNamesNorm   []string
	IsNSFW         bool
	IsHack         bool
	TitlePrefixKey string

	EmbedText  string
	SourceHash string
	VecIndex   int
}

// CatalogSnapshot is an immutable in-memory projection of all published games in enabled
// directories, published atomically via atomic.Pointer for lock-free concurrent reads.
type CatalogSnapshot struct {
	Entries     []CatalogEntry
	ByID        map[string]int
	Vectors     []float32
	Dimensions  int
	VectorCount int
	Model       string
	TagIDF      map[string]float64
	MemoryBytes int64
	BuiltAtMs   int64
}

func emptySnapshot(nowMs int64) *CatalogSnapshot {
	return &CatalogSnapshot{
		Entries:   []CatalogEntry{},
		ByID:      map[string]int{},
		TagIDF:    map[string]float64{},
		BuiltAtMs: nowMs,
	}
}

func (s *CatalogSnapshot) entryByID(gameID string) (*CatalogEntry, int, bool) {
	if s == nil {
		return nil, -1, false
	}
	idx, ok := s.ByID[gameID]
	if !ok || idx < 0 || idx >= len(s.Entries) {
		return nil, -1, false
	}
	return &s.Entries[idx], idx, true
}

func (s *CatalogSnapshot) vectorSlice(vecIndex int) []float32 {
	if s == nil || vecIndex < 0 || s.Dimensions <= 0 {
		return nil
	}
	start := vecIndex * s.Dimensions
	end := start + s.Dimensions
	if start < 0 || end > len(s.Vectors) {
		return nil
	}
	return s.Vectors[start:end]
}

func rowToEmbeddingInput(row persistence.SearchCatalogRow) searchnorm.EmbeddingInput {
	return searchnorm.EmbeddingInput{
		Title:         row.Title,
		DirectoryName: row.DirectoryName,
		PlatformID:    row.PlatformID,
		Genre:         row.Genre,
		Tags:          row.TagNames,
		Developer:     row.Developer,
		Publisher:     row.Publisher,
		ReleaseYear:   row.ReleaseYear,
		Players:       row.Players,
		Description:   row.Description,
	}
}

func buildCatalogEntry(row persistence.SearchCatalogRow, maxInputRunes int) CatalogEntry {
	titleNorm := searchnorm.Normalize(row.Title)
	sortNameNorm := searchnorm.Normalize(row.TitleSortName)
	titlePy, titleInit := searchnorm.TitlePinyin(row.Title)
	var sortPy, sortInit string
	if sortNameNorm != "" {
		sortPy, sortInit = searchnorm.TitlePinyin(row.TitleSortName)
	}
	yearStr := ""
	if row.ReleaseYear != nil && *row.ReleaseYear > 0 {
		yearStr = strconv.FormatInt(*row.ReleaseYear, 10)
	}
	descNorm := searchnorm.TruncateRunes(searchnorm.Normalize(row.Description), searchnorm.DefaultMaxLexicalDescRunes)
	tagNamesNorm := make([]string, len(row.TagNames))
	for i, name := range row.TagNames {
		tagNamesNorm[i] = searchnorm.Normalize(name)
	}
	embedText, sourceHash := searchnorm.BuildEmbeddingDocument(rowToEmbeddingInput(row), maxInputRunes)

	return CatalogEntry{
		GameID:             row.GameID,
		PlatformInstanceID: row.PlatformInstanceID,
		PlatformID:         row.PlatformID,
		DirectoryName:      row.DirectoryName,
		Title:              row.Title,
		TitleInitial:       row.TitleInitial,
		TitleSortKey:       row.TitleSortKey,
		TitleNorm:          titleNorm,
		SortNameNorm:       sortNameNorm,
		TitlePinyin:        titlePy,
		TitleInitials:      titleInit,
		SortPinyin:         sortPy,
		SortInitials:       sortInit,
		DevNorm:            searchnorm.Normalize(row.Developer),
		PubNorm:            searchnorm.Normalize(row.Publisher),
		DirNorm:            searchnorm.Normalize(row.DirectoryName),
		GenreNorm:          searchnorm.Normalize(row.Genre),
		ReleaseYearStr:     yearStr,
		DescNorm:           descNorm,
		TagIDs:             slices.Clone(row.TagIDs),
		TagNames:           slices.Clone(row.TagNames),
		TagNamesNorm:       tagNamesNorm,
		IsNSFW:             row.IsNSFW,
		IsHack:             row.IsHack,
		TitlePrefixKey:     seriesPrefixKey(titleNorm),
		EmbedText:          embedText,
		SourceHash:         sourceHash,
		VecIndex:           -1,
	}
}

func decodeMatchingRowVector(
	row persistence.SearchCatalogRow,
	sourceHash, modelName string,
	configuredDims int,
) []float32 {
	if modelName == "" || row.EmbeddingStatus != model.EmbeddingStatusReady {
		return nil
	}
	if row.EmbeddingModel != modelName || row.EmbeddingEncoding != model.EmbeddingEncodingF16LE {
		return nil
	}
	if row.EmbeddingHash != sourceHash {
		return nil
	}
	if configuredDims > 0 && row.EmbeddingDims != configuredDims {
		return nil
	}
	if row.EmbeddingDims <= 0 || len(row.EmbeddingVector) != row.EmbeddingDims*2 {
		return nil
	}
	vec, err := embedclient.DecodeFloat16LE(row.EmbeddingVector)
	if err != nil || len(vec) != row.EmbeddingDims {
		return nil
	}
	return vec
}

func buildCatalogSnapshot(
	rows []persistence.SearchCatalogRow,
	modelName string,
	configuredDims int,
	maxInputRunes int,
	nowMs int64,
) *CatalogSnapshot {
	if len(rows) == 0 {
		snap := emptySnapshot(nowMs)
		snap.Model = modelName
		return snap
	}
	entries := make([]CatalogEntry, len(rows))
	decoded := make([][]float32, len(rows))
	dims := configuredDims
	vecCount := 0
	for i, row := range rows {
		entry := buildCatalogEntry(row, maxInputRunes)
		if vec := decodeMatchingRowVector(row, entry.SourceHash, modelName, configuredDims); vec != nil {
			if dims == 0 {
				dims = len(vec)
			}
			if len(vec) == dims {
				decoded[i] = vec
				vecCount++
			}
		}
		entries[i] = entry
	}
	return finalizeSnapshot(entries, decoded, dims, vecCount, modelName, nowMs)
}

type catalogEntryWithVec struct {
	entry CatalogEntry
	vec   []float32
}

func patchCatalogSnapshot(
	old *CatalogSnapshot,
	dirtyIDs []string,
	updatedRows []persistence.SearchCatalogRow,
	modelName string,
	configuredDims int,
	maxInputRunes int,
	nowMs int64,
) *CatalogSnapshot {
	if old == nil {
		return buildCatalogSnapshot(updatedRows, modelName, configuredDims, maxInputRunes, nowMs)
	}
	merged, dims := mergeCatalogEntries(old, dirtyIDs, updatedRows, modelName, configuredDims, maxInputRunes)
	entries := make([]CatalogEntry, len(merged))
	decoded := make([][]float32, len(merged))
	vecCount := 0
	for i, item := range merged {
		entries[i] = item.entry
		if item.vec != nil && dims > 0 && len(item.vec) == dims {
			decoded[i] = item.vec
			vecCount++
		}
	}
	return finalizeSnapshot(entries, decoded, dims, vecCount, modelName, nowMs)
}

func mergeCatalogEntries(
	old *CatalogSnapshot,
	dirtyIDs []string,
	updatedRows []persistence.SearchCatalogRow,
	modelName string,
	configuredDims int,
	maxInputRunes int,
) ([]catalogEntryWithVec, int) {
	dirtySet := make(map[string]struct{}, len(dirtyIDs)+len(updatedRows))
	for _, id := range dirtyIDs {
		dirtySet[id] = struct{}{}
	}
	updatedMap := make(map[string]persistence.SearchCatalogRow, len(updatedRows))
	for _, row := range updatedRows {
		dirtySet[row.GameID] = struct{}{}
		updatedMap[row.GameID] = row
	}

	dims := configuredDims
	if dims == 0 && old.Model == modelName && old.Dimensions > 0 {
		dims = old.Dimensions
	}
	merged := make([]catalogEntryWithVec, 0, len(old.Entries)+len(updatedRows))
	for _, entry := range old.Entries {
		if _, dirty := dirtySet[entry.GameID]; dirty {
			continue
		}
		var vec []float32
		if old.Model == modelName && entry.VecIndex >= 0 {
			vec = old.vectorSlice(entry.VecIndex)
		}
		entry.VecIndex = -1
		merged = append(merged, catalogEntryWithVec{entry: entry, vec: vec})
	}
	for _, row := range updatedMap {
		entry := buildCatalogEntry(row, maxInputRunes)
		vec := decodeMatchingRowVector(row, entry.SourceHash, modelName, configuredDims)
		if vec != nil && dims == 0 {
			dims = len(vec)
		}
		merged = append(merged, catalogEntryWithVec{entry: entry, vec: vec})
	}
	slices.SortFunc(merged, func(a, b catalogEntryWithVec) int {
		return compareEntryTitle(&a.entry, &b.entry)
	})
	return merged, dims
}

func finalizeSnapshot(
	entries []CatalogEntry,
	decoded [][]float32,
	dims, vecCount int,
	modelName string,
	nowMs int64,
) *CatalogSnapshot {
	byID := make(map[string]int, len(entries))
	tagDF := make(map[string]int)
	var vectors []float32
	if vecCount > 0 && dims > 0 {
		vectors = make([]float32, vecCount*dims)
	}
	vecCursor := 0
	var memBytes int64
	entryStructSize := int64(unsafe.Sizeof(CatalogEntry{}))

	for i := range entries {
		byID[entries[i].GameID] = i
		for _, tagID := range entries[i].TagIDs {
			tagDF[tagID]++
		}
		if decoded[i] != nil && dims > 0 && len(decoded[i]) == dims {
			copy(vectors[vecCursor*dims:(vecCursor+1)*dims], decoded[i])
			entries[i].VecIndex = vecCursor
			vecCursor++
		} else {
			entries[i].VecIndex = -1
		}
		memBytes += estimateEntryMemory(&entries[i], entryStructSize)
	}
	memBytes += int64(len(vectors)) * 4

	totalDocs := float64(len(entries))
	tagIDF := make(map[string]float64, len(tagDF))
	for tagID, df := range tagDF {
		tagIDF[tagID] = math.Log((totalDocs+1.0)/(float64(df)+1.0)) + 1.0
	}
	if vecCursor == 0 {
		dims = 0
		vectors = nil
	}
	return &CatalogSnapshot{
		Entries:     entries,
		ByID:        byID,
		Vectors:     vectors,
		Dimensions:  dims,
		VectorCount: vecCursor,
		Model:       modelName,
		TagIDF:      tagIDF,
		MemoryBytes: memBytes,
		BuiltAtMs:   nowMs,
	}
}

func estimateEntryMemory(e *CatalogEntry, baseSize int64) int64 {
	size := baseSize +
		int64(len(e.GameID)+len(e.PlatformInstanceID)+len(e.PlatformID)+len(e.DirectoryName)) +
		int64(len(e.Title)+len(e.TitleInitial)+len(e.TitleSortKey)) +
		int64(len(e.TitleNorm)+len(e.SortNameNorm)+len(e.TitlePinyin)+len(e.TitleInitials)) +
		int64(len(e.SortPinyin)+len(e.SortInitials)+len(e.DevNorm)+len(e.PubNorm)) +
		int64(len(e.DirNorm)+len(e.GenreNorm)+len(e.ReleaseYearStr)+len(e.DescNorm)) +
		int64(len(e.TitlePrefixKey)+len(e.EmbedText)+len(e.SourceHash))
	for _, id := range e.TagIDs {
		size += int64(len(id)) + 16
	}
	for _, name := range e.TagNames {
		size += int64(len(name)) + 16
	}
	for _, normName := range e.TagNamesNorm {
		size += int64(len(normName)) + 16
	}
	return size
}

// seriesPrefixKey derives a coarse franchise stem from a normalized title for diversity capping
// in similar-game recommendations (e.g. "恶魔城 苍月的十字架" -> "恶魔城",
// "合金弹头3加强版" -> "合金弹头", "metal slug 3" -> "metal slug").
func seriesPrefixKey(titleNorm string) string {
	if titleNorm == "" {
		return ""
	}
	cleaned := stripBracketSuffix(titleNorm)
	cleaned = cutSubtitleSeparator(cleaned)
	cleaned = cutFranchiseStem(cleaned)
	cleaned = trimTrailingEditionToken(cleaned)
	trimmed := strings.TrimRightFunc(cleaned, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsDigit(r) || unicode.IsPunct(r)
	})
	if trimmed == "" {
		return strings.TrimSpace(cleaned)
	}
	return trimmed
}

func stripBracketSuffix(s string) string {
	for _, opener := range []rune{'(', '[', '【', '（', '「'} {
		if idx := strings.IndexRune(s, opener); idx > 0 {
			s = strings.TrimSpace(s[:idx])
		}
	}
	return s
}

func cutSubtitleSeparator(s string) string {
	for _, sep := range []string{":", " - ", " -", "—", "/", "·", "~", "～"} {
		if idx := strings.Index(s, sep); idx > 0 && nonSpaceRuneCount(s[:idx]) >= 2 {
			s = strings.TrimSpace(s[:idx])
		}
	}
	return s
}

func cutFranchiseStem(s string) string {
	nonSpace := 0
	hasLetter := false
	hasCJK := false
	for idx, r := range s {
		if nonSpace >= 2 {
			if hasLetter && r >= '0' && r <= '9' {
				return strings.TrimSpace(s[:idx])
			}
			if hasCJK && (unicode.IsSpace(r) || isASCIILetter(r) || r == '-') {
				return strings.TrimSpace(s[:idx])
			}
		}
		if !unicode.IsSpace(r) {
			nonSpace++
		}
		if unicode.IsLetter(r) {
			hasLetter = true
		}
		if isCJKScript(r) {
			hasCJK = true
		}
	}
	return strings.TrimSpace(s)
}

func trimTrailingEditionToken(s string) string {
	fields := strings.Fields(s)
	if len(fields) < 2 {
		return s
	}
	last := fields[len(fields)-1]
	switch last {
	case "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xx", "dx", "ex", "sp", "zero", "alpha":
		return strings.Join(fields[:len(fields)-1], " ")
	default:
		return s
	}
}

func nonSpaceRuneCount(s string) int {
	count := 0
	for _, r := range s {
		if !unicode.IsSpace(r) {
			count++
		}
	}
	return count
}

func isASCIILetter(r rune) bool {
	return (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z')
}

func isCJKScript(r rune) bool {
	return unicode.Is(unicode.Han, r) ||
		unicode.Is(unicode.Hiragana, r) ||
		unicode.Is(unicode.Katakana, r) ||
		unicode.Is(unicode.Hangul, r)
}
