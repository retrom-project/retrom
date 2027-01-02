package search

import "slices"

const (
	rrfConstant            = 60.0
	rrfLexicalWeight       = 1.5
	rrfSemanticWeight      = 1.0
	rrfRecallTopK          = 200
	semanticRelativeMargin = 0.12
	hybridExactTitleAnchor = 1.0
	hybridHackPenalty      = 0.85
)

// SemanticHit holds one entry's cosine similarity score.
type SemanticHit struct {
	EntryIdx   int
	GameID     string
	Similarity float64
}

// HybridHit holds one entry's fused RRF score plus optional per-lane scores.
type HybridHit struct {
	EntryIdx      int
	GameID        string
	Score         float64
	LexicalScore  *float64
	SemanticScore *float64
}

func scoreSemantic(
	snap *CatalogSnapshot,
	queryVec []float32,
	criteria FilterCriteria,
	minSimilarity float64,
) []SemanticHit {
	if snap == nil || snap.Dimensions <= 0 || snap.VectorCount == 0 || len(queryVec) != snap.Dimensions {
		return nil
	}
	dims := snap.Dimensions
	vectors := snap.Vectors
	hits := make([]SemanticHit, 0, min(rrfRecallTopK, snap.VectorCount))
	threshold := minSimilarity
	for i := range snap.Entries {
		entry := &snap.Entries[i]
		if entry.VecIndex < 0 || !matchesFilter(entry, criteria) {
			continue
		}
		start := entry.VecIndex * dims
		sim := float64(dotProductUnrolled(queryVec, vectors[start:start+dims]))
		if sim < threshold {
			continue
		}
		hits, threshold = pushTopKSemanticHit(
			snap, hits, SemanticHit{EntryIdx: i, GameID: entry.GameID, Similarity: sim}, minSimilarity,
		)
	}
	sortSemanticHits(snap, hits)
	return pruneSemanticTail(hits, minSimilarity)
}

func pruneSemanticTail(hits []SemanticHit, minSimilarity float64) []SemanticHit {
	if len(hits) <= 1 {
		return hits
	}
	effectiveFloor := max(minSimilarity, hits[0].Similarity-semanticRelativeMargin)
	for i := 1; i < len(hits); i++ {
		if hits[i].Similarity < effectiveFloor {
			return hits[:i]
		}
	}
	return hits
}

func pushTopKSemanticHit(
	snap *CatalogSnapshot,
	hits []SemanticHit,
	hit SemanticHit,
	minSimilarity float64,
) ([]SemanticHit, float64) {
	if len(hits) < rrfRecallTopK {
		hits = append(hits, hit)
		if len(hits) == rrfRecallTopK {
			buildMinHeap(snap, hits)
			return hits, max(minSimilarity, hits[0].Similarity)
		}
		return hits, minSimilarity
	}
	if semanticHitBetter(snap, hit, hits[0]) {
		hits[0] = hit
		siftDownMinHeap(snap, hits, 0)
	}
	return hits, max(minSimilarity, hits[0].Similarity)
}

func semanticHitBetter(snap *CatalogSnapshot, a, b SemanticHit) bool {
	if a.Similarity != b.Similarity {
		return a.Similarity > b.Similarity
	}
	return compareEntryTieBreak(&snap.Entries[a.EntryIdx], &snap.Entries[b.EntryIdx]) < 0
}

func buildMinHeap(snap *CatalogSnapshot, hits []SemanticHit) {
	for i := len(hits)/2 - 1; i >= 0; i-- {
		siftDownMinHeap(snap, hits, i)
	}
}

func siftDownMinHeap(snap *CatalogSnapshot, hits []SemanticHit, i int) {
	n := len(hits)
	for {
		left := 2*i + 1
		if left >= n {
			return
		}
		worst := left
		if right := left + 1; right < n && semanticHitBetter(snap, hits[worst], hits[right]) {
			worst = right
		}
		if !semanticHitBetter(snap, hits[i], hits[worst]) {
			return
		}
		hits[i], hits[worst] = hits[worst], hits[i]
		i = worst
	}
}

func sortSemanticHits(snap *CatalogSnapshot, hits []SemanticHit) {
	slices.SortFunc(hits, func(a, b SemanticHit) int {
		if a.Similarity != b.Similarity {
			if a.Similarity > b.Similarity {
				return -1
			}
			return 1
		}
		return compareEntryTieBreak(&snap.Entries[a.EntryIdx], &snap.Entries[b.EntryIdx])
	})
}

func fuseRRF(
	snap *CatalogSnapshot,
	normQuery string,
	lexical []LexicalHit,
	semantic []SemanticHit,
	applyHackPenalty bool,
) []HybridHit {
	if snap == nil || (len(lexical) == 0 && len(semantic) == 0) {
		return nil
	}
	lexLimit := min(len(lexical), rrfRecallTopK)
	semLimit := min(len(semantic), rrfRecallTopK)

	byEntry := make(map[int]*HybridHit, lexLimit+semLimit)
	for rank := range lexLimit {
		hit := lexical[rank]
		lexScore := hit.Score
		byEntry[hit.EntryIdx] = &HybridHit{
			EntryIdx:     hit.EntryIdx,
			GameID:       hit.GameID,
			Score:        rrfLexicalWeight / (rrfConstant + float64(rank+1)),
			LexicalScore: &lexScore,
		}
	}
	for rank := range semLimit {
		hit := semantic[rank]
		semScore := hit.Similarity
		rrf := rrfSemanticWeight / (rrfConstant + float64(rank+1))
		if existing, ok := byEntry[hit.EntryIdx]; ok {
			existing.Score += rrf
			existing.SemanticScore = &semScore
		} else {
			byEntry[hit.EntryIdx] = &HybridHit{
				EntryIdx:      hit.EntryIdx,
				GameID:        hit.GameID,
				Score:         rrf,
				SemanticScore: &semScore,
			}
		}
	}

	fused := make([]HybridHit, 0, len(byEntry))
	for _, hit := range byEntry {
		entry := &snap.Entries[hit.EntryIdx]
		if entry.TitleNorm == normQuery && normQuery != "" && (!applyHackPenalty || !entry.IsHack) {
			hit.Score += hybridExactTitleAnchor
		}
		if applyHackPenalty && entry.IsHack {
			hit.Score *= hybridHackPenalty
		}
		fused = append(fused, *hit)
	}
	sortHybridHits(snap, fused)
	return fused
}

func sortHybridHits(snap *CatalogSnapshot, hits []HybridHit) {
	slices.SortFunc(hits, func(a, b HybridHit) int {
		if a.Score != b.Score {
			if a.Score > b.Score {
				return -1
			}
			return 1
		}
		aHasLex, bHasLex := a.LexicalScore != nil, b.LexicalScore != nil
		if aHasLex != bHasLex {
			if aHasLex {
				return -1
			}
			return 1
		}
		return compareEntryTieBreak(&snap.Entries[a.EntryIdx], &snap.Entries[b.EntryIdx])
	})
}

// dotProductUnrolled computes an exact 8-way unrolled dot product for unit float32 vectors.
func dotProductUnrolled(a, b []float32) float32 {
	n := len(a)
	if n == 0 || len(b) < n {
		return 0
	}
	_ = b[n-1]
	var s0, s1, s2, s3, s4, s5, s6, s7 float32
	i := 0
	for ; i+7 < n; i += 8 {
		s0 += a[i] * b[i]
		s1 += a[i+1] * b[i+1]
		s2 += a[i+2] * b[i+2]
		s3 += a[i+3] * b[i+3]
		s4 += a[i+4] * b[i+4]
		s5 += a[i+5] * b[i+5]
		s6 += a[i+6] * b[i+6]
		s7 += a[i+7] * b[i+7]
	}
	sum := ((s0 + s1) + (s2 + s3)) + ((s4 + s5) + (s6 + s7))
	for ; i < n; i++ {
		sum += a[i] * b[i]
	}
	return sum
}
