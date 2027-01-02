package search

import (
	"context"

	"retrom/internal/model"
)

const (
	minHydrationWindow        = 32
	maxConsecutiveEmptyRounds = 3
	maxTotalHydrationRounds   = 5
)

type candidateFetcher func(ctx context.Context, ids []string) ([]model.Game, error)

// hydrateCandidates slices ordered candidateIDs starting at offset and authoritatively hydrates
// them through fetcher (PostgreSQL). It aborts immediately after 3 consecutive empty rounds or
// 5 total rounds to guarantee bounded latency under concurrent deletions or strict NSFW filters.
func hydrateCandidates(
	ctx context.Context,
	fetcher candidateFetcher,
	candidateIDs []string,
	offset, limit int,
) ([]model.Game, error) {
	if limit <= 0 || offset < 0 || offset >= len(candidateIDs) {
		return []model.Game{}, nil
	}
	window := max(limit, minHydrationWindow)
	collected := make([]model.Game, 0, limit)
	cursor := offset
	consecutiveEmpty := 0

	for round := 0; round < maxTotalHydrationRounds && len(collected) < limit && cursor < len(candidateIDs); round++ {
		end := min(cursor+window, len(candidateIDs))
		batch := candidateIDs[cursor:end]
		cursor = end

		hydrated, err := fetcher(ctx, batch)
		if err != nil {
			return nil, err
		}
		if len(hydrated) == 0 {
			consecutiveEmpty++
			if consecutiveEmpty >= maxConsecutiveEmptyRounds {
				break
			}
			continue
		}
		consecutiveEmpty = 0
		need := limit - len(collected)
		if len(hydrated) > need {
			hydrated = hydrated[:need]
		}
		collected = append(collected, hydrated...)
	}
	return collected, nil
}
