package runs

import (
	"context"
	"errors"

	"retrom/internal/model"
	"retrom/internal/runtimeclient"
)

func (s *Service) prepare(ctx context.Context, p model.Principal, input model.RunInput,
	detail model.GameDetail, directory model.Directory,
) (runtimeclient.Prepared, *model.Save, *model.GameTranslation, error) {
	var save *model.Save
	var savedContext *model.Extinfo
	if input.SaveID != "" {
		if input.Purpose != "play" {
			return runtimeclient.Prepared{}, nil, nil, model.ErrInvalid
		}
		stored, err := s.Repository.Save(ctx, p.User.ID, input.SaveID)
		if err != nil {
			return runtimeclient.Prepared{}, nil, nil, wrap(err)
		}
		if stored.Game.ID != detail.Game.ID {
			return runtimeclient.Prepared{}, nil, nil, model.ErrInvalid
		}
		save, savedContext = &stored, &stored.Extinfo
		input.CoreID = stored.Extinfo.CoreID
	}
	activeTranslation, translationInput, err := s.activeTranslation(ctx, detail, directory, input.CoreID)
	if err != nil {
		return runtimeclient.Prepared{}, nil, nil, wrap(err)
	}
	prepared, err := s.Runtime.PrepareWithTranslation(ctx, directory, detail.RuntimeConfig, detail.ContentFiles,
		input.CoreID, savedContext, translationInput)
	return prepared, save, activeTranslation, wrap(err)
}

func (s *Service) activeTranslation(ctx context.Context, detail model.GameDetail, directory model.Directory,
	coreID string,
) (*model.GameTranslation, *runtimeclient.TranslationInput, error) {
	active, err := s.Repository.ActiveGameTranslation(ctx, detail.Game.ID)
	if errors.Is(err, model.ErrNotFound) {
		return nil, nil, nil
	}
	if err != nil {
		return nil, nil, wrap(err)
	}
	effectiveCore := coreID
	if effectiveCore == "" {
		effectiveCore = directory.DefaultCoreID
	}
	if active.SourceDigest != detail.Game.ContentHash || active.CoreID != effectiveCore {
		return nil, nil, nil
	}
	return &active, &runtimeclient.TranslationInput{
		LogicalKey: translationLogicalKey(active.ID),
		SizeBytes:  active.SizeBytes,
		SHA256:     active.SHA256,
	}, nil
}

func translationLogicalKey(id string) string {
	return "translations/" + id + ".json"
}
