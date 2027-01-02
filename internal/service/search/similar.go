package search

import (
	"context"
	"fmt"
	"slices"

	"retrom/internal/model"
)

const (
	similarPrefixCap      = 2
	similarCandidateLimit = 120
	similarSameDevBonus   = 0.15
	similarSameGenreBonus = 0.10
	similarSamePlatBonus  = 0.05
)

// Similar returns published games similar to gameID using local vector cosine similarity when
// available, or IDF-weighted tag/metadata similarity otherwise, authoritatively filtered via PG.
func (m *Manager) Similar(
	ctx context.Context,
	p model.Principal,
	gameID string,
	limit int,
	excludeHack bool,
) (model.SimilarGamesResponse, error) {
	if !model.UUID(gameID) {
		return model.SimilarGamesResponse{}, model.ErrInvalid
	}
	if limit <= 0 {
		limit = model.DefaultSimilarLimit
	}
	if limit > model.MaxSimilarLimit {
		return model.SimilarGamesResponse{}, model.ErrInvalid
	}
	visible, err := m.Repository.GameVisibleForUser(ctx, gameID, p.User.AllowNSFW)
	if err != nil {
		return model.SimilarGamesResponse{}, fmt.Errorf("check similar target visibility: %w", err)
	}
	if !visible {
		return model.SimilarGamesResponse{}, model.ErrNotFound
	}

	snap := m.snapshot.Load()
	target, targetIdx, ok := snap.entryByID(gameID)
	if !ok {
		if refreshErr := m.NotifyGames(ctx, gameID); refreshErr == nil {
			snap = m.snapshot.Load()
			target, targetIdx, ok = snap.entryByID(gameID)
		}
	}
	if !ok {
		return model.SimilarGamesResponse{
			Source: model.SimilarSourceMetadata,
			Items:  []model.Game{},
		}, nil
	}

	criteria := FilterCriteria{
		IncludeNSFW: p.User.AllowNSFW,
		ExcludeHack: excludeHack,
	}
	source := model.SimilarSourceMetadata
	var candidateIDs []string
	if target.VecIndex >= 0 && snap.Dimensions > 0 {
		source = model.SimilarSourceSemantic
		candidateIDs = rankSimilarSemantic(snap, targetIdx, criteria)
	} else {
		candidateIDs = rankSimilarMetadata(snap, targetIdx, criteria)
	}

	q := model.Query{IncludeNSFW: p.User.AllowNSFW}
	items, err := hydrateCandidates(ctx, func(callCtx context.Context, ids []string) ([]model.Game, error) {
		return m.Repository.GamesByIDsFiltered(callCtx, p.User.ID, "published", ids, q)
	}, candidateIDs, 0, limit)
	if err != nil {
		return model.SimilarGamesResponse{}, fmt.Errorf("hydrate similar games: %w", err)
	}
	return model.SimilarGamesResponse{
		Source: source,
		Items:  items,
	}, nil
}

type scoredCandidate struct {
	entryIdx int
	score    float64
}

func rankSimilarSemantic(snap *CatalogSnapshot, targetIdx int, criteria FilterCriteria) []string {
	target := &snap.Entries[targetIdx]
	targetVec := snap.vectorSlice(target.VecIndex)
	if len(targetVec) == 0 {
		return nil
	}
	dims := snap.Dimensions
	vectors := snap.Vectors
	scored := make([]scoredCandidate, 0, 128)
	for i := range snap.Entries {
		if i == targetIdx {
			continue
		}
		entry := &snap.Entries[i]
		if entry.VecIndex < 0 || !matchesFilter(entry, criteria) {
			continue
		}
		start := entry.VecIndex * dims
		sim := float64(dotProductUnrolled(targetVec, vectors[start:start+dims]))
		if sim <= 0 {
			continue
		}
		scored = append(scored, scoredCandidate{entryIdx: i, score: sim})
	}
	return selectDiverseSimilarIDs(snap, scored)
}

func rankSimilarMetadata(snap *CatalogSnapshot, targetIdx int, criteria FilterCriteria) []string {
	target := &snap.Entries[targetIdx]
	scored := make([]scoredCandidate, 0, 128)
	for i := range snap.Entries {
		if i == targetIdx {
			continue
		}
		entry := &snap.Entries[i]
		if !matchesFilter(entry, criteria) {
			continue
		}
		score := metadataSimilarity(snap.TagIDF, target, entry)
		if score <= 0 {
			continue
		}
		scored = append(scored, scoredCandidate{entryIdx: i, score: score})
	}
	return selectDiverseSimilarIDs(snap, scored)
}

func metadataSimilarity(tagIDF map[string]float64, target, candidate *CatalogEntry) float64 {
	score := weightedTagJaccard(tagIDF, target.TagIDs, candidate.TagIDs)
	if target.DevNorm != "" && target.DevNorm == candidate.DevNorm {
		score += similarSameDevBonus
	}
	if target.GenreNorm != "" && target.GenreNorm == candidate.GenreNorm {
		score += similarSameGenreBonus
	}
	if target.PlatformID != "" && target.PlatformID == candidate.PlatformID {
		score += similarSamePlatBonus
	}
	return score
}

func weightedTagJaccard(tagIDF map[string]float64, a, b []string) float64 {
	if len(a) == 0 || len(b) == 0 {
		return 0
	}
	var inter, union float64
	for _, id := range a {
		w := tagWeight(tagIDF, id)
		union += w
		if slices.Contains(b, id) {
			inter += w
		}
	}
	for _, id := range b {
		if !slices.Contains(a, id) {
			union += tagWeight(tagIDF, id)
		}
	}
	if union <= 0 {
		return 0
	}
	return inter / union
}

func tagWeight(tagIDF map[string]float64, tagID string) float64 {
	if w, ok := tagIDF[tagID]; ok && w > 0 {
		return w
	}
	return 1.0
}

func selectDiverseSimilarIDs(snap *CatalogSnapshot, scored []scoredCandidate) []string {
	slices.SortFunc(scored, func(a, b scoredCandidate) int {
		if a.score != b.score {
			if a.score > b.score {
				return -1
			}
			return 1
		}
		return compareEntryTieBreak(&snap.Entries[a.entryIdx], &snap.Entries[b.entryIdx])
	})
	ids := make([]string, 0, min(len(scored), similarCandidateLimit))
	prefixCounts := make(map[string]int, 32)
	for _, item := range scored {
		entry := &snap.Entries[item.entryIdx]
		if prefix := entry.TitlePrefixKey; prefix != "" {
			if prefixCounts[prefix] >= similarPrefixCap {
				continue
			}
			prefixCounts[prefix]++
		}
		ids = append(ids, entry.GameID)
		if len(ids) >= similarCandidateLimit {
			break
		}
	}
	return ids
}
