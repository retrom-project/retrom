package search

import (
	"slices"
	"strings"
)

const (
	scoreExactTitle     = 100.0
	scoreTitlePrefix    = 65.0
	scoreTitleSubstring = 45.0
	scorePinyinMatch    = 30.0
	scoreSortOrTag      = 28.0
	scoreDevPubDir      = 25.0
	scoreGenreOrYear    = 20.0
	scoreDescBase       = 12.0
	scoreDescFreqCap    = 4.0

	lexicalHackPenalty = 0.72
)

// FilterCriteria defines in-memory candidate pre-filtering rules matching PostgreSQL predicates.
type FilterCriteria struct {
	DirectoryID   string
	PlatformID    string
	IncludeTagIDs []string
	ExcludeTagIDs []string
	IncludeNSFW   bool
	ExcludeHack   bool
	FavoriteIDs   map[string]struct{}
}

// LexicalHit holds one entry's lexical relevance score.
type LexicalHit struct {
	EntryIdx   int
	GameID     string
	Score      float64
	ExactTitle bool
}

func matchesFilter(entry *CatalogEntry, criteria FilterCriteria) bool {
	if criteria.DirectoryID != "" && entry.PlatformInstanceID != criteria.DirectoryID {
		return false
	}
	if criteria.PlatformID != "" && entry.PlatformID != criteria.PlatformID {
		return false
	}
	if !criteria.IncludeNSFW && entry.IsNSFW {
		return false
	}
	if criteria.ExcludeHack && entry.IsHack {
		return false
	}
	if criteria.FavoriteIDs != nil {
		if _, ok := criteria.FavoriteIDs[entry.GameID]; !ok {
			return false
		}
	}
	for _, wantTag := range criteria.IncludeTagIDs {
		if !slices.Contains(entry.TagIDs, wantTag) {
			return false
		}
	}
	for _, dropTag := range criteria.ExcludeTagIDs {
		if slices.Contains(entry.TagIDs, dropTag) {
			return false
		}
	}
	return true
}

func scoreLexical(
	snap *CatalogSnapshot,
	normQuery string,
	tokens []string,
	criteria FilterCriteria,
	applyHackPenalty bool,
) []LexicalHit {
	if snap == nil || len(tokens) == 0 || len(snap.Entries) == 0 {
		return nil
	}
	hits := make([]LexicalHit, 0, 64)
	for i := range snap.Entries {
		entry := &snap.Entries[i]
		if !matchesFilter(entry, criteria) {
			continue
		}
		score, exact, matched := scoreEntryLexical(entry, normQuery, tokens, applyHackPenalty)
		if !matched {
			continue
		}
		hits = append(hits, LexicalHit{
			EntryIdx:   i,
			GameID:     entry.GameID,
			Score:      score,
			ExactTitle: exact,
		})
	}
	sortLexicalHits(snap, hits)
	return hits
}

func scoreEntryLexical(
	entry *CatalogEntry,
	normQuery string,
	tokens []string,
	applyHackPenalty bool,
) (float64, bool, bool) {
	exactTitle := entry.TitleNorm == normQuery
	total := 0.0
	for _, token := range tokens {
		tokScore := scoreTokenOnEntry(entry, token)
		if tokScore <= 0 {
			return 0, false, false
		}
		total += tokScore
	}
	if exactTitle {
		total += scoreExactTitle
	}
	if applyHackPenalty && entry.IsHack {
		total *= lexicalHackPenalty
	}
	return total, exactTitle, true
}

func scoreTokenOnEntry(entry *CatalogEntry, token string) float64 {
	best := scoreTitleToken(entry.TitleNorm, token)
	if best >= scoreTitlePrefix {
		return best
	}
	if isPinyinQueryToken(token) && matchesPinyin(entry, token) {
		best = max(best, scorePinyinMatch)
	}
	if matchesSortOrTag(entry, token) {
		best = max(best, scoreSortOrTag)
	}
	if strings.Contains(entry.DevNorm, token) ||
		strings.Contains(entry.PubNorm, token) ||
		strings.Contains(entry.DirNorm, token) {
		best = max(best, scoreDevPubDir)
	}
	if strings.Contains(entry.GenreNorm, token) ||
		(len(token) == 4 && entry.ReleaseYearStr != "" && entry.ReleaseYearStr == token) {
		best = max(best, scoreGenreOrYear)
	}
	if best < scoreDescBase+scoreDescFreqCap && entry.DescNorm != "" {
		if freq := strings.Count(entry.DescNorm, token); freq > 0 {
			bonus := min(float64(freq-1), scoreDescFreqCap)
			best = max(best, scoreDescBase+bonus)
		}
	}
	return best
}

func scoreTitleToken(titleNorm, token string) float64 {
	if titleNorm == "" {
		return 0
	}
	if titleNorm == token {
		return scoreExactTitle
	}
	if strings.HasPrefix(titleNorm, token) {
		return scoreTitlePrefix
	}
	if strings.Contains(titleNorm, token) {
		return scoreTitleSubstring
	}
	return 0
}

func isPinyinQueryToken(token string) bool {
	if len(token) < 2 {
		return false
	}
	hasLetter := false
	for i := range len(token) {
		c := token[i]
		if c >= 'a' && c <= 'z' {
			hasLetter = true
			continue
		}
		if c >= '0' && c <= '9' {
			continue
		}
		return false
	}
	return hasLetter
}

func matchesPinyin(entry *CatalogEntry, token string) bool {
	return (entry.TitlePinyin != "" && strings.Contains(entry.TitlePinyin, token)) ||
		(entry.TitleInitials != "" && strings.Contains(entry.TitleInitials, token)) ||
		(entry.SortPinyin != "" && strings.Contains(entry.SortPinyin, token)) ||
		(entry.SortInitials != "" && strings.Contains(entry.SortInitials, token))
}

func matchesSortOrTag(entry *CatalogEntry, token string) bool {
	if entry.SortNameNorm != "" && strings.Contains(entry.SortNameNorm, token) {
		return true
	}
	for _, tag := range entry.TagNamesNorm {
		if strings.Contains(tag, token) {
			return true
		}
	}
	return false
}

func sortLexicalHits(snap *CatalogSnapshot, hits []LexicalHit) {
	slices.SortFunc(hits, func(a, b LexicalHit) int {
		if a.Score != b.Score {
			if a.Score > b.Score {
				return -1
			}
			return 1
		}
		return compareEntryTieBreak(&snap.Entries[a.EntryIdx], &snap.Entries[b.EntryIdx])
	})
}

func compareEntryTieBreak(a, b *CatalogEntry) int {
	if a.IsHack != b.IsHack {
		if !a.IsHack {
			return -1
		}
		return 1
	}
	if c := strings.Compare(a.TitleSortKey, b.TitleSortKey); c != 0 {
		return c
	}
	return strings.Compare(a.GameID, b.GameID)
}
