package content

import (
	"context"
	"errors"
	"fmt"
	"time"

	"retrom/internal/model"
	"retrom/internal/persistence"
)

type PruneOriginResult struct {
	GameID         string `json:"gameId"`
	Status         string `json:"status"`
	OriginFiles    int    `json:"originFiles"`
	MissingFiles   int    `json:"missingFiles,omitempty"`
	OriginBytes    int64  `json:"originBytes"`
	ReclaimedBytes int64  `json:"reclaimedBytes"`
	Error          string `json:"error,omitempty"`
}

// PruneOrigins inspects or removes historical offline origin attachments for one game.
// In apply mode, database references are cleared before disk removal so no reader sees
// a dangling reference and any interrupted disk deletion becomes reclaimable as an orphan.
func (s *Service) PruneOrigins(ctx context.Context, id string, apply bool) (PruneOriginResult, error) {
	result := PruneOriginResult{GameID: id}
	snapshot, err := s.Repository.OriginGameSnapshot(ctx, id)
	if err != nil {
		return result, wrap(err)
	}
	targets := originOwners(snapshot.Files)
	if len(targets) == 0 {
		result.Status = "no_origin"
		return result, nil
	}
	sizes, err := s.inspectOriginTargets(id, targets, &result)
	if err != nil {
		return result, err
	}
	if !apply {
		result.Status = "candidate"
		return result, nil
	}
	if err = s.commitOriginPrune(ctx, snapshot, targets); err != nil {
		return result, err
	}
	if err = s.removeOriginTargets(id, targets, sizes, &result); err != nil {
		return result, err
	}
	result.Status = "pruned"
	return result, nil
}

// PruneOriginsBatch processes games serially using bounded per-game timeouts.
func (s *Service) PruneOriginsBatch(ctx context.Context, id string, limit int, apply bool,
	emit func(PruneOriginResult) error,
) error {
	if id != "" {
		return s.pruneSingleGame(ctx, id, apply, emit)
	}
	processed, failed := 0, 0
	after := ""
	for processed < limit {
		ids, err := s.Repository.OriginPruneCandidates(ctx, after, 100)
		if err != nil {
			return wrap(err)
		}
		if len(ids) == 0 {
			break
		}
		for _, gameID := range ids {
			count, failures, emitErr := s.reportOriginPrune(ctx, gameID, apply, emit)
			processed += count
			failed += failures
			if emitErr != nil {
				return emitErr
			}
			after = gameID
			if processed >= limit {
				break
			}
		}
		if ctx.Err() != nil {
			return fmt.Errorf("origin cleanup interrupted: %w", ctx.Err())
		}
	}
	if failed > 0 {
		return fmt.Errorf("%d games failed origin cleanup: %w", failed, model.ErrInvalid)
	}
	return nil
}

func (s *Service) pruneSingleGame(ctx context.Context, id string, apply bool,
	emit func(PruneOriginResult) error,
) error {
	_, failed, err := s.reportOriginPrune(ctx, id, apply, emit)
	if err != nil {
		return err
	}
	if failed > 0 {
		return fmt.Errorf("%d games failed origin cleanup: %w", failed, model.ErrInvalid)
	}
	return nil
}

func (s *Service) reportOriginPrune(ctx context.Context, id string, apply bool,
	emit func(PruneOriginResult) error,
) (int, int, error) {
	bounded, cancel := context.WithTimeout(ctx, 2*time.Minute)
	result, err := s.PruneOrigins(bounded, id, apply)
	cancel()
	failed := 0
	if err != nil {
		result.Status = "failed"
		result.Error = err.Error()
		failed = 1
	}
	processed := 1
	if result.Status == "no_origin" {
		processed = 0
	}
	if emitErr := emit(result); emitErr != nil {
		return processed, failed, emitErr
	}
	return processed, failed, nil
}

func (s *Service) inspectOriginTargets(gameID string, targets []model.GameFile,
	result *PruneOriginResult,
) (map[string]int64, error) {
	sizes := make(map[string]int64, len(targets))
	result.OriginFiles = len(targets)
	for _, file := range targets {
		size, exists, err := s.Storage.InspectOrigin(gameID, file.ID)
		if err != nil {
			return nil, wrap(err)
		}
		if !exists {
			result.MissingFiles++
			continue
		}
		sizes[file.ID] = size
		result.OriginBytes += size
	}
	return sizes, nil
}

func (s *Service) commitOriginPrune(ctx context.Context, snapshot persistence.OriginSnapshot,
	targets []model.GameFile,
) error {
	err := s.Repository.Transaction(ctx, func(tx *persistence.Repository) error {
		return tx.ClearOriginMetadata(ctx, snapshot, targets, s.Now().UnixMilli())
	})
	if errors.Is(err, persistence.ErrCommitUncertain) {
		fileIDs := make([]string, len(targets))
		for i, target := range targets {
			fileIDs[i] = target.ID
		}
		bounded, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		owned, checkErr := s.Repository.OriginsOwned(bounded, snapshot.ID, fileIDs)
		if checkErr != nil {
			return wrap(errors.Join(err, checkErr))
		}
		if !owned {
			return nil
		}
	}
	return wrap(err)
}

func (s *Service) removeOriginTargets(gameID string, targets []model.GameFile, sizes map[string]int64,
	result *PruneOriginResult,
) error {
	var failures error
	for _, file := range targets {
		if err := s.Storage.RemoveOrigin(gameID, file.ID); err != nil {
			failures = errors.Join(failures, err)
			continue
		}
		result.ReclaimedBytes += sizes[file.ID]
	}
	return wrap(failures)
}

func originOwners(files []model.GameFile) []model.GameFile {
	owners := make([]model.GameFile, 0, len(files))
	for _, file := range files {
		if file.ExtInfo.ConversionInfo != nil && file.ExtInfo.ConversionInfo.OriginInfo != nil {
			owners = append(owners, file)
		}
	}
	return owners
}
