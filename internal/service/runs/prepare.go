package runs

import (
	"context"
	"errors"

	"retrom/internal/model"
	"retrom/internal/runtimeclient"
)

type translationDelivery struct {
	ID            string
	LogicalKey    string
	StorageKey    string
	SizeBytes     int64
	SHA256        string
	MediaType     string
	SourceSHA256  string
	VariantPrefix string
}

func (s *Service) prepare(ctx context.Context, p model.Principal, input model.RunInput,
	detail model.GameDetail, directory model.Directory,
) (runtimeclient.Prepared, *model.Save, *translationDelivery, error) {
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
) (*translationDelivery, *runtimeclient.TranslationInput, error) {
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
	if active.CoreID != effectiveCore {
		return nil, nil, nil
	}
	if active.TranslatedEntries == 0 && active.TranslatedSpeakers == 0 {
		return nil, nil, nil
	}
	delivery, ok, err := s.resolveTranslationDelivery(ctx, active)
	if err != nil || !ok {
		return nil, nil, err
	}
	return &delivery, &runtimeclient.TranslationInput{
		LogicalKey: delivery.LogicalKey,
		SizeBytes:  delivery.SizeBytes,
		SHA256:     delivery.SHA256,
	}, nil
}

func (s *Service) resolveTranslationDelivery(
	ctx context.Context, active model.GameTranslation,
) (translationDelivery, bool, error) {
	if active.Engine == "tyranoscript" || s.Storage == nil {
		return translationDelivery{
			ID:            active.ID,
			LogicalKey:    translationLogicalKey(active.ID, ".json"),
			StorageKey:    active.StorageKey,
			SizeBytes:     active.SizeBytes,
			SHA256:        active.SHA256,
			MediaType:     "application/json",
			SourceSHA256:  active.SHA256,
			VariantPrefix: "json",
		}, true, nil
	}
	rthk, err := s.Storage.EnsureTranslationTextHook(
		ctx, active.StorageKey, active.SHA256,
		func(compileCtx context.Context, srcAbs, dstAbs string) error {
			_, compileErr := s.Runtime.CompileTranslationHook(compileCtx, srcAbs, dstAbs)
			return wrap(compileErr)
		},
	)
	if err != nil {
		return translationDelivery{}, false, wrap(err)
	}
	if rthk.Size == 0 {
		return translationDelivery{}, false, nil
	}
	return translationDelivery{
		ID:            active.ID,
		LogicalKey:    translationLogicalKey(active.ID, ".rthk"),
		StorageKey:    rthk.Key,
		SizeBytes:     rthk.Size,
		SHA256:        rthk.SHA256,
		MediaType:     "application/octet-stream",
		SourceSHA256:  active.SHA256,
		VariantPrefix: model.TranslationTextHookVariant,
	}, true, nil
}

func translationLogicalKey(id, ext string) string {
	return "translations/" + id + ext
}
