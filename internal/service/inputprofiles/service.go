package inputprofiles

import (
	"context"
	"fmt"
	"time"

	"retrom/internal/model"
	"retrom/internal/persistence"

	"github.com/google/uuid"
)

type Service struct {
	Repository *persistence.Repository
	Catalog    func(context.Context) (model.Catalog, error)
	Now        func() time.Time
}

func (s *Service) List(ctx context.Context, p model.Principal, scope string) ([]model.UserInputProfile, error) {
	if scope != "" && !model.ValidInputProfileScope(scope) {
		return nil, model.ErrInvalid
	}
	items, err := s.Repository.InputProfiles(ctx, p.User.ID, scope, p.User.AllowNSFW || p.User.Role == "admin")
	if err != nil {
		return nil, wrap(err)
	}
	coreNames, err := s.coreNameMap(ctx)
	if err != nil {
		return nil, err
	}
	for i := range items {
		if items[i].Scope == model.InputProfileScopeCore {
			items[i].CoreName = coreNames[items[i].ScopeKey]
		}
	}
	return items, nil
}

func (s *Service) Effective(
	ctx context.Context, p model.Principal, coreID, gameID string,
) (model.EffectiveInputProfiles, error) {
	if !model.ValidInputProfileScopeKey(model.InputProfileScopeCore, coreID) {
		return model.EffectiveInputProfiles{}, model.ErrInvalid
	}
	if gameID != "" && !model.UUID(gameID) {
		return model.EffectiveInputProfiles{}, model.ErrInvalid
	}
	effective, err := s.Repository.EffectiveInputProfiles(ctx, p.User.ID, coreID, gameID)
	if err != nil {
		return model.EffectiveInputProfiles{}, wrap(err)
	}
	if effective.Core != nil {
		coreNames, nameErr := s.coreNameMap(ctx)
		if nameErr != nil {
			return model.EffectiveInputProfiles{}, nameErr
		}
		effective.Core.CoreName = coreNames[effective.Core.ScopeKey]
	}
	return effective, nil
}

func (s *Service) Upsert(
	ctx context.Context,
	p model.Principal,
	scope, scopeKey string,
	input model.UpsertInputProfileInput,
) (model.UserInputProfile, error) {
	if !model.ValidInputProfileScope(scope) || !model.ValidInputProfileScopeKey(scope, scopeKey) {
		return model.UserInputProfile{}, model.ErrInvalid
	}
	if input.ExpectedVersion != nil && *input.ExpectedVersion < 0 {
		return model.UserInputProfile{}, model.ErrInvalid
	}
	encoded, err := model.ValidateInputProfileBindings(input.Bindings)
	if err != nil {
		return model.UserInputProfile{}, wrap(err)
	}
	coreName, gameTitle, err := s.verifyScopeTarget(ctx, p, scope, scopeKey)
	if err != nil {
		return model.UserInputProfile{}, err
	}
	item, err := s.Repository.UpsertInputProfile(
		ctx, p.User.ID, uuid.NewString(), scope, scopeKey, encoded, input.ExpectedVersion, s.Now().UnixMilli(),
	)
	if err != nil {
		return model.UserInputProfile{}, wrap(err)
	}
	item.CoreName = coreName
	item.GameTitle = gameTitle
	return item, nil
}

func (s *Service) PatchExtInfo(
	ctx context.Context,
	p model.Principal,
	scope, scopeKey string,
	input model.PatchInputProfileExtInfoInput,
) (model.UserInputProfile, error) {
	if !model.ValidInputProfileScope(scope) || !model.ValidInputProfileScopeKey(scope, scopeKey) {
		return model.UserInputProfile{}, model.ErrInvalid
	}
	if _, _, err := model.MergeInputProfileExtInfo(model.InputProfileExtInfo{}, input); err != nil {
		return model.UserInputProfile{}, wrap(err)
	}
	coreName, gameTitle, err := s.verifyScopeTarget(ctx, p, scope, scopeKey)
	if err != nil {
		return model.UserInputProfile{}, err
	}
	item, err := s.Repository.PatchInputProfileExtInfo(
		ctx, p.User.ID, uuid.NewString(), scope, scopeKey, input, s.Now().UnixMilli(),
	)
	if err != nil {
		return model.UserInputProfile{}, wrap(err)
	}
	item.CoreName = coreName
	item.GameTitle = gameTitle
	return item, nil
}

func (s *Service) Delete(ctx context.Context, p model.Principal, scope, scopeKey, part string) error {
	if !model.ValidInputProfileScope(scope) || !model.ValidInputProfileScopeKey(scope, scopeKey) ||
		!model.ValidInputProfilePart(part) {
		return model.ErrInvalid
	}
	return wrap(s.Repository.DeleteInputProfile(ctx, p.User.ID, scope, scopeKey, part, s.Now().UnixMilli()))
}

func (s *Service) verifyScopeTarget(
	ctx context.Context, p model.Principal, scope, scopeKey string,
) (string, string, error) {
	switch scope {
	case model.InputProfileScopeCore:
		coreNames, err := s.coreNameMap(ctx)
		if err != nil {
			return "", "", err
		}
		name, ok := coreNames[scopeKey]
		if !ok {
			return "", "", model.ErrNotFound
		}
		return name, "", nil
	case model.InputProfileScopeGame:
		isAdmin := p.User.Role == "admin"
		title, exists, err := s.Repository.InputProfileGameTitle(ctx, scopeKey, p.User.AllowNSFW || isAdmin, isAdmin)
		if err != nil {
			return "", "", wrap(err)
		}
		if !exists {
			return "", "", model.ErrNotFound
		}
		return "", title, nil
	default:
		return "", "", nil
	}
}

func (s *Service) coreNameMap(ctx context.Context) (map[string]string, error) {
	if s.Catalog == nil {
		return map[string]string{}, nil
	}
	catalog, err := s.Catalog(ctx)
	if err != nil {
		return nil, wrap(err)
	}
	names := make(map[string]string, len(catalog.Cores))
	for _, core := range catalog.Cores {
		names[core.ID] = core.Name
	}
	return names, nil
}

func wrap(err error) error {
	if err == nil {
		return nil
	}
	return fmt.Errorf("input profile operation: %w", err)
}
