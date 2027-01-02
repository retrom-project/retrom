package library

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"time"

	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/runtimeclient"
	"retrom/internal/storage"
)

type Service struct {
	Repository     *persistence.Repository
	Runtime        *runtimeclient.Client
	Storage        *storage.Store
	ValidateConfig func(context.Context, string, json.RawMessage, []model.ContentFile) error
	Now            func() time.Time
	OnGameChange   func(context.Context, ...string)
}

func (s *Service) notifyGameChange(ctx context.Context, gameIDs ...string) {
	if s != nil && s.OnGameChange != nil && len(gameIDs) > 0 {
		s.OnGameChange(ctx, gameIDs...)
	}
}

func (s *Service) List(ctx context.Context,
	p model.Principal,
	status string,
	q model.Query) (model.Page[model.Game],
	error,
) {
	if status != "published" {
		if err := p.Admin(); err != nil {
			return model.Page[model.Game]{}, wrap(err)
		}
		q.IncludeNSFW = true
	} else if p.User.AllowNSFW {
		q.IncludeNSFW = true
	}
	items, err := s.Repository.Games(ctx, p.User.ID, status, q)
	return items, wrap(err)
}

// Letters reports where each title letter group starts in the same filtered list.
func (s *Service) Letters(ctx context.Context, p model.Principal, status string,
	q model.Query,
) ([]model.TitleLetter, error) {
	if status != "published" {
		if err := p.Admin(); err != nil {
			return nil, wrap(err)
		}
		q.IncludeNSFW = true
	} else if p.User.AllowNSFW {
		q.IncludeNSFW = true
	}
	items, err := s.Repository.GameLetters(ctx, p.User.ID, status, q)
	return items, wrap(err)
}

func (s *Service) Detail(ctx context.Context, p model.Principal, id, status string) (model.GameDetail, error) {
	if status != "published" {
		if err := p.Admin(); err != nil {
			return model.GameDetail{}, wrap(err)
		}
	}
	result, err := s.Repository.GameDetail(ctx, p.User.ID, id, status)
	return result, wrap(err)
}

func (s *Service) Validate(ctx context.Context, input model.GameInput, files []model.ContentFile) error {
	if err := model.ValidateGameFields(input); err != nil {
		return wrap(err)
	}
	directory, err := s.Repository.Directory(ctx, input.PlatformInstanceID)
	if err != nil {
		return wrap(err)
	}
	if !directory.Enabled {
		return model.ErrInvalid
	}
	return wrap(s.ValidateConfig(ctx, directory.PlatformID, input.RuntimeConfig, files))
}

func (s *Service) Update(ctx context.Context,
	p model.Principal,
	id,
	status string,
	input model.GameInput) (model.GameDetail,
	error,
) {
	if err := p.Admin(); err != nil {
		return model.GameDetail{}, wrap(err)
	}
	old, err := s.managedGame(ctx, p, id)
	if err != nil {
		return model.GameDetail{}, wrap(err)
	}
	files := old.ContentFiles
	directory, err := s.Repository.Directory(ctx, input.PlatformInstanceID)
	if err != nil {
		return model.GameDetail{}, wrap(err)
	}
	config, files, retired, err := s.reconcileConfig(ctx, directory, input.RuntimeConfig, old.RuntimeConfig, files)
	if err != nil {
		return model.GameDetail{}, err
	}
	input.RuntimeConfig = config
	if err = s.Validate(ctx, input, files); err != nil {
		return model.GameDetail{}, err
	}
	var hash string
	if len(retired) > 0 {
		identity, identityErr := s.Runtime.Identity(ctx, directory, input.RuntimeConfig, files, "")
		if identityErr != nil {
			return model.GameDetail{}, wrap(identityErr)
		}
		hash = identity.ROMHash
	}
	err = s.Repository.Transaction(ctx, func(r *persistence.Repository) error {
		directory, readErr := r.Directory(ctx, input.PlatformInstanceID)
		if readErr != nil {
			return wrap(readErr)
		}
		if !directory.Enabled {
			return model.ErrConflict
		}
		now := s.Now().UnixMilli()
		if err := r.UpdateGame(ctx, id, p.User.ID, status, input, now); err != nil {
			return wrap(err)
		}
		return wrap(s.updateFileIdentity(ctx, r, id, hash, retired, now))
	})
	if err != nil {
		return model.GameDetail{}, wrap(err)
	}
	if status == "published" {
		s.notifyGameChange(ctx, id)
	}
	return s.Detail(ctx, p, id, status)
}

func (s *Service) Approve(ctx context.Context, p model.Principal, id string, version int64,
	coreID string,
) (model.GameDetail, error) {
	if err := p.Admin(); err != nil {
		return model.GameDetail{}, wrap(err)
	}
	if err := s.approvalReadiness(ctx, p, id, version, coreID); err != nil {
		return model.GameDetail{}, err
	}
	err := s.Repository.Transaction(ctx, func(r *persistence.Repository) error {
		status, current, lockErr := r.LockGame(ctx, id)
		if lockErr != nil {
			return wrap(lockErr)
		}
		if status != "pending_review" || current != version {
			return model.ErrConflict
		}
		detail, readErr := r.GameDetail(ctx, p.User.ID, id, status)
		if readErr != nil {
			return wrap(readErr)
		}
		if len(detail.Files) == 0 || !model.Text(detail.Game.Title, 300) {
			return model.ErrInvalid
		}
		return wrap(r.TransitionGame(ctx, id, status, "published", version, s.Now().UnixMilli()))
	})
	if err != nil {
		return model.GameDetail{}, wrap(err)
	}
	s.notifyGameChange(ctx, id)
	return s.Detail(ctx, p, id, "published")
}

func (s *Service) Delete(ctx context.Context, p model.Principal, id, status string, version int64) error {
	if err := p.Admin(); err != nil {
		return wrap(err)
	}
	if err := s.Repository.TransitionGame(ctx, id, status, "deleted", version, s.Now().UnixMilli()); err != nil {
		return wrap(err)
	}
	if status == "published" {
		s.notifyGameChange(ctx, id)
	}
	return nil
}

func (s *Service) Media(ctx context.Context, p model.Principal, id, mediaID,
	variant string,
) (model.ResolvedMedia, error) {
	if err := s.Repository.GameAccessible(ctx, id, "published"); err != nil {
		if p.Admin() != nil {
			return model.ResolvedMedia{}, wrap(err)
		}
		if err = s.Repository.GameAccessible(ctx, id, "pending_review"); err != nil {
			return model.ResolvedMedia{}, wrap(err)
		}
	}
	ref, err := s.Repository.MediaRef(ctx, id, mediaID)
	if err != nil {
		return model.ResolvedMedia{}, wrap(err)
	}
	if variant == "thumb" && ref.Kind == "cover" {
		return s.resolveDerivedMedia(id, mediaID, ref, "thumb-"+model.CoverSmallThumbnailVariant,
			func() (string, error) { return s.Storage.EnsureCoverThumbnail(ctx, ref.StorageKey, ref.SHA256) }), nil
	}
	if ref.Kind == "cover" {
		return s.resolveDerivedMedia(id, mediaID, ref, "media-"+model.CoverDisplayVariant,
			func() (string, error) { return s.Storage.EnsureCoverDisplay(ctx, ref.StorageKey, ref.SHA256) }), nil
	}
	if ref.Kind == "screenshot" {
		return s.resolveDerivedMedia(id, mediaID, ref, "media-"+model.ScreenshotDisplayVariant,
			func() (string, error) { return s.Storage.EnsureScreenshotDisplay(ctx, ref.StorageKey, ref.SHA256) }), nil
	}
	return originalMedia(ref), nil
}

func (s *Service) resolveDerivedMedia(id, mediaID string, ref model.MediaRef, etagPrefix string,
	ensure func() (string, error),
) model.ResolvedMedia {
	derivedKey, err := ensure()
	if err == nil {
		return model.ResolvedMedia{
			StorageKey: derivedKey,
			MediaType:  "image/webp",
			ETag:       `"` + etagPrefix + `-` + ref.SHA256 + `"`,
			Immutable:  true,
		}
	}
	slog.Warn("generate on-demand media derivative", "gameId", id, "mediaId", mediaID,
		"variant", etagPrefix, "error", err)
	return model.ResolvedMedia{StorageKey: ref.StorageKey, MediaType: ref.MediaType}
}

func originalMedia(ref model.MediaRef) model.ResolvedMedia {
	etag := ""
	if ref.SHA256 != "" {
		etag = `"sha256-` + ref.SHA256 + `"`
	}
	return model.ResolvedMedia{
		StorageKey: ref.StorageKey,
		MediaType:  ref.MediaType,
		ETag:       etag,
		Immutable:  etag != "",
	}
}

func wrap(err error) error {
	if err == nil {
		return nil
	}
	return fmt.Errorf("library operation: %w", err)
}
