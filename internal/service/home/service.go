package home

import (
	"context"
	"fmt"

	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/service/saves"
)

type Service struct {
	Repository *persistence.Repository
	Saves      *saves.Service
}

func (s *Service) Get(ctx context.Context, p model.Principal) (model.Home, error) {
	result := model.Home{}
	recent, err := s.Repository.RecentGames(ctx, p.User.ID, model.Query{Limit: 12, IncludeNSFW: p.User.AllowNSFW})
	if err != nil {
		return result, wrap(err)
	}
	result.Recent = recent.Items
	savesPage, err := s.Saves.List(ctx, p, "", model.Query{Limit: 12})
	if err != nil {
		return result, wrap(err)
	}
	result.Saves = savesPage.Items
	result.Summary.SaveCount = savesPage.Total
	if len(result.Recent) > 0 {
		featured, found, featuredErr := s.featuredSave(ctx, p, result.Recent[0].Game.ID, result.Saves)
		if featuredErr != nil {
			return result, wrap(featuredErr)
		}
		if found {
			result.FeaturedSave = &featured
		}
	}
	favorites, err := s.Repository.Games(ctx, p.User.ID, "published",
		model.Query{Limit: 12, Favorite: true, IncludeNSFW: p.User.AllowNSFW})
	if err != nil {
		return result, wrap(err)
	}
	result.Favorites = favorites.Items
	result.Directories, err = s.Repository.Directories(ctx, false, p.User.AllowNSFW)
	if err != nil {
		return result, wrap(err)
	}
	result.Summary.GameCount, err = s.Repository.PublishedGameCount(ctx, p.User.AllowNSFW)
	return result, wrap(err)
}

func (s *Service) featuredSave(
	ctx context.Context, p model.Principal, gameID string, cached []model.Save,
) (model.Save, bool, error) {
	for i := range cached {
		if cached[i].Game.ID == gameID {
			return cached[i], true, nil
		}
	}
	page, err := s.Saves.List(ctx, p, gameID, model.Query{Limit: 1})
	if err != nil {
		return model.Save{}, false, fmt.Errorf("load featured save: %w", err)
	}
	if len(page.Items) == 0 {
		return model.Save{}, false, nil
	}
	return page.Items[0], true, nil
}

func wrap(err error) error {
	if err == nil {
		return nil
	}
	return fmt.Errorf("home operation: %w", err)
}
