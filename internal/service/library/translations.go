package library

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"slices"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/runtimeclient"
)

func (s *Service) Translations(ctx context.Context, p model.Principal, gameID, coreID string,
) (model.GameTranslationsState, error) {
	if err := p.Admin(); err != nil {
		return model.GameTranslationsState{}, wrap(err)
	}
	tc, err := s.translationGameContext(ctx, p, gameID, coreID)
	if err != nil {
		return model.GameTranslationsState{}, err
	}
	state := model.GameTranslationsState{
		Supported:        tc.supported,
		CoreID:           tc.effectiveCore,
		Engine:           tc.engine,
		HasStaticOverlay: tc.hasOverlay,
		Items:            []model.GameTranslation{},
	}
	if !tc.supported {
		return state, nil
	}
	items, err := s.Repository.GameTranslations(ctx, tc.detail.Game.ID)
	if err != nil {
		return model.GameTranslationsState{}, wrap(err)
	}
	return filterTranslationsState(state, items), nil
}

func filterTranslationsState(
	state model.GameTranslationsState, items []model.GameTranslation,
) model.GameTranslationsState {
	for _, item := range items {
		if item.CoreID != state.CoreID || item.Engine != state.Engine {
			continue
		}
		if item.Enabled {
			id := item.ID
			state.ActiveTranslationID = &id
		}
		state.Items = append(state.Items, item)
	}
	return state
}

func (s *Service) UploadTranslation(ctx context.Context, p model.Principal,
	gameID, coreID, name, language string, activate bool, reader io.Reader,
) (model.TranslationUploadResult, error) {
	cleanName, cleanLang, err := validateTranslationUploadInputs(p, name, language)
	if err != nil {
		return model.TranslationUploadResult{}, err
	}
	tc, err := s.translationGameContext(ctx, p, gameID, coreID)
	if err != nil {
		return model.TranslationUploadResult{}, err
	}
	if !tc.supported {
		return model.TranslationUploadResult{}, &model.RuntimeContentError{
			Code:    "RUNTIME_TRANSLATION_UNSUPPORTED",
			Message: "当前游戏核心暂不支持文本翻译挂载。",
		}
	}
	uploadKey, uploadAbs, err := s.stageUpload(ctx, reader)
	if err != nil {
		return model.TranslationUploadResult{}, err
	}
	defer s.removeTemporary(uploadKey)
	outKey, outAbs, err := s.Storage.TemporaryPath()
	if err != nil {
		return model.TranslationUploadResult{}, wrap(err)
	}
	defer s.removeTemporary(outKey)
	hookKey, hookAbs, err := s.optionalHookTempPath(tc.engine)
	if err != nil {
		return model.TranslationUploadResult{}, err
	}
	if hookKey != "" {
		defer s.removeTemporary(hookKey)
	}
	validated, err := s.Runtime.ValidateTranslationPack(ctx, tc.engine, uploadAbs, outAbs, hookAbs)
	if err != nil {
		return model.TranslationUploadResult{}, wrap(err)
	}
	stored, err := s.publishFilePath(ctx, tc.detail.Game.ID, outAbs)
	if err != nil {
		return model.TranslationUploadResult{}, err
	}
	now := s.Now().UnixMilli()
	record := model.GameTranslation{
		ID:                 uuid.NewString(),
		GameID:             tc.detail.Game.ID,
		CoreID:             tc.effectiveCore,
		Engine:             validated.Engine,
		Name:               cleanName,
		Language:           cleanLang,
		StorageKey:         stored.Key,
		SizeBytes:          stored.Size,
		SHA256:             stored.SHA256,
		TotalEntries:       validated.Report.TotalEntries,
		TranslatedEntries:  validated.Report.TranslatedEntries,
		TotalSpeakers:      validated.Report.TotalSpeakers,
		TranslatedSpeakers: validated.Report.TranslatedSpeakers,
		WarningCount:       validated.Report.WarningCount,
		Enabled:            activate,
		Version:            1,
		CreatedByUserID:    p.User.ID,
		CreatedAtMs:        now,
		UpdatedAtMs:        now,
	}
	err = s.Repository.Transaction(ctx, func(r *persistence.Repository) error {
		return wrap(r.InsertGameTranslation(ctx, record, activate, now))
	})
	if err != nil {
		s.removeManaged(stored.Key)
		return model.TranslationUploadResult{}, wrap(err)
	}
	s.prewarmTranslationCache(ctx, validated.Engine, validated.Runtime, stored, hookAbs)
	if validated.Report.Warnings == nil {
		validated.Report.Warnings = []model.TranslationWarning{}
	}
	return model.TranslationUploadResult{Translation: record, Report: validated.Report}, nil
}

func validateTranslationUploadInputs(p model.Principal, name, language string) (string, string, error) {
	if err := p.Admin(); err != nil {
		return "", "", wrap(err)
	}
	cleanName, err := model.ValidTranslationName(name)
	if err != nil {
		return "", "", wrap(err)
	}
	cleanLang, err := model.ValidTranslationLanguage(language)
	if err != nil {
		return "", "", wrap(err)
	}
	return cleanName, cleanLang, nil
}

func (s *Service) optionalHookTempPath(engine string) (string, string, error) {
	if engine == "tyranoscript" {
		return "", "", nil
	}
	key, abs, err := s.Storage.TemporaryPath()
	if err != nil {
		return "", "", wrap(err)
	}
	return key, abs, nil
}

func (s *Service) prewarmTranslationCache(
	ctx context.Context, engine string, compiled *runtimeclient.CompiledTranslationResult,
	stored storageFile, hookAbs string,
) {
	if compiled != nil && compiled.SizeBytes > 0 && hookAbs != "" {
		rthk, err := s.Storage.StoreTranslationTextHook(ctx, stored.SHA256, hookAbs)
		if err != nil {
			slog.Warn("store precompiled translation hook", "sha256", stored.SHA256, "error", err)
			return
		}
		if _, _, err = s.Storage.EnsureTranslationCompressed(
			ctx, rthk.Key, model.TranslationTextHookVariant, "br", stored.SHA256, rthk.Size,
		); err != nil {
			slog.Warn("pre-warm compressed translation hook", "sha256", stored.SHA256, "error", err)
		}
		return
	}
	if engine == "tyranoscript" {
		if _, _, err := s.Storage.EnsureTranslationCompressed(
			ctx, stored.Key, "json", "br", stored.SHA256, stored.Size,
		); err != nil {
			slog.Warn("pre-warm compressed translation json", "sha256", stored.SHA256, "error", err)
		}
	}
}

func (s *Service) SetActiveTranslation(ctx context.Context, p model.Principal, gameID string, translationID *string,
) (model.GameTranslationsState, error) {
	if err := p.Admin(); err != nil {
		return model.GameTranslationsState{}, wrap(err)
	}
	detail, err := s.managedGame(ctx, p, gameID)
	if err != nil {
		return model.GameTranslationsState{}, err
	}
	targetID := ""
	coreID := ""
	if translationID != nil && *translationID != "" {
		item, resolveErr := s.resolveActivatableTranslation(ctx, p, detail.Game.ID, *translationID)
		if resolveErr != nil {
			return model.GameTranslationsState{}, resolveErr
		}
		targetID = item.ID
		coreID = item.CoreID
	}
	now := s.Now().UnixMilli()
	err = s.Repository.Transaction(ctx, func(r *persistence.Repository) error {
		return wrap(r.SetActiveGameTranslation(ctx, detail.Game.ID, targetID, now))
	})
	if err != nil {
		return model.GameTranslationsState{}, wrap(err)
	}
	return s.Translations(ctx, p, gameID, coreID)
}

func (s *Service) resolveActivatableTranslation(
	ctx context.Context, p model.Principal, gameID, translationID string,
) (model.GameTranslation, error) {
	if !model.UUID(translationID) {
		return model.GameTranslation{}, model.ErrInvalid
	}
	item, err := s.Repository.GameTranslation(ctx, gameID, translationID)
	if err != nil {
		return model.GameTranslation{}, wrap(err)
	}
	tc, err := s.translationGameContext(ctx, p, gameID, item.CoreID)
	if err != nil {
		return model.GameTranslation{}, err
	}
	if err = validateActivatableTranslation(tc, item); err != nil {
		return model.GameTranslation{}, err
	}
	return item, nil
}

func (s *Service) OpenTranslation(ctx context.Context, p model.Principal, gameID, translationID string,
) (model.GameTranslation, *os.File, error) {
	if err := p.Admin(); err != nil {
		return model.GameTranslation{}, nil, wrap(err)
	}
	if !model.UUID(translationID) {
		return model.GameTranslation{}, nil, model.ErrInvalid
	}
	detail, err := s.managedGame(ctx, p, gameID)
	if err != nil {
		return model.GameTranslation{}, nil, err
	}
	item, err := s.Repository.GameTranslation(ctx, detail.Game.ID, translationID)
	if err != nil {
		return model.GameTranslation{}, nil, wrap(err)
	}
	file, err := s.Storage.Read(item.StorageKey)
	if err != nil {
		return model.GameTranslation{}, nil, wrap(err)
	}
	return item, file, nil
}

func (s *Service) DeleteTranslation(ctx context.Context, p model.Principal, gameID, translationID string) error {
	if err := p.Admin(); err != nil {
		return wrap(err)
	}
	if !model.UUID(translationID) {
		return model.ErrInvalid
	}
	detail, err := s.managedGame(ctx, p, gameID)
	if err != nil {
		return err
	}
	now := s.Now().UnixMilli()
	return wrap(s.Repository.Transaction(ctx, func(r *persistence.Repository) error {
		return wrap(r.DeleteGameTranslation(ctx, detail.Game.ID, translationID, now))
	}))
}

type translationContext struct {
	detail        model.GameDetail
	effectiveCore string
	engine        string
	supported     bool
	hasOverlay    bool
}

func validateActivatableTranslation(tc translationContext, item model.GameTranslation) error {
	if !tc.supported || item.Engine != tc.engine {
		return model.ErrInvalid
	}
	return nil
}

func (s *Service) translationGameContext(ctx context.Context, p model.Principal, gameID, coreID string,
) (translationContext, error) {
	detail, err := s.managedGame(ctx, p, gameID)
	if err != nil {
		return translationContext{}, err
	}
	directory, err := s.Repository.Directory(ctx, detail.Game.PlatformInstanceID)
	if err != nil {
		return translationContext{}, wrap(err)
	}
	effectiveCore := coreID
	if effectiveCore == "" {
		effectiveCore = directory.DefaultCoreID
	} else if !slices.Contains(directory.CoreIDs, effectiveCore) {
		return translationContext{}, model.ErrInvalid
	}
	contentKind, contentEngine, hasOverlay := inspectTranslationConfig(detail.RuntimeConfig, effectiveCore)
	engine, supported := s.Runtime.TranslationTarget(
		directory.PlatformID, effectiveCore, contentKind, contentEngine,
	)
	return translationContext{
		detail:        detail,
		effectiveCore: effectiveCore,
		engine:        engine,
		supported:     supported,
		hasOverlay:    hasOverlay,
	}, nil
}

func inspectTranslationConfig(raw json.RawMessage, coreID string) (string, string, bool) {
	var parsed struct {
		Content struct {
			Kind   string `json:"kind"`
			Engine string `json:"engine"`
		} `json:"content"`
		Cores map[string]struct {
			Options map[string]any `json:"options"`
		} `json:"cores"`
	}
	if json.Unmarshal(raw, &parsed) != nil {
		return "", "", false
	}
	overlay, ok := parsed.Cores[coreID].Options["overlayRoot"].(string)
	return parsed.Content.Kind, parsed.Content.Engine, ok && overlay != ""
}

func (s *Service) stageUpload(ctx context.Context, reader io.Reader) (string, string, error) {
	key, absolute, err := s.Storage.TemporaryPath()
	if err != nil {
		return "", "", wrap(err)
	}
	file, err := os.OpenFile(absolute, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		s.removeTemporary(key)
		return "", "", wrap(err)
	}
	limited := io.LimitReader(reader, model.MaximumTranslationBytes+1)
	copied, copyErr := io.Copy(file, limited)
	closeErr := file.Close()
	if copyErr != nil || closeErr != nil {
		s.removeTemporary(key)
		if ctx.Err() != nil {
			return "", "", wrap(ctx.Err())
		}
		return "", "", wrap(errors.Join(copyErr, closeErr))
	}
	if copied == 0 || copied > model.MaximumTranslationBytes {
		s.removeTemporary(key)
		if copied > model.MaximumTranslationBytes {
			return "", "", &model.RuntimeContentError{
				Code:    "RUNTIME_TRANSLATION_TOO_LARGE",
				Message: "翻译文件超过 64 MiB 体积限制。",
			}
		}
		return "", "", model.ErrInvalid
	}
	return key, absolute, nil
}

func (s *Service) publishFilePath(ctx context.Context, gameID, absolute string) (storageFile, error) {
	file, err := os.Open(absolute)
	if err != nil {
		return storageFile{}, wrap(err)
	}
	defer func() { _ = file.Close() }()
	stored, err := s.Storage.Write(ctx, "games", gameID, file, model.MaximumTranslationBytes)
	if err != nil {
		return storageFile{}, wrap(err)
	}
	return storageFile{Key: stored.Key, Size: stored.Size, SHA256: stored.SHA256}, nil
}

type storageFile struct {
	Key    string
	Size   int64
	SHA256 string
}

func (s *Service) removeTemporary(key string) {
	if err := s.Storage.RemoveTemporary(key); err != nil {
		slog.Warn("remove temporary translation file", "key", key, "error", err)
	}
}

func (s *Service) removeManaged(key string) {
	if err := s.Storage.Remove(key); err != nil {
		slog.Warn("remove unreferenced translation file", "key", key, "error", err)
	}
}
