package library

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"slices"

	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/runtimeclient"

	"github.com/google/uuid"
)

const currentExtractorVersion int64 = 1

func (s *Service) Translations(ctx context.Context, p model.Principal, gameID, coreID string,
) (model.GameTranslationsState, error) {
	if err := p.Admin(); err != nil {
		return model.GameTranslationsState{}, wrap(err)
	}
	detail, directory, effectiveCore, engine, supported, hasOverlay, err := s.translationContext(ctx, p, gameID, coreID)
	if err != nil {
		return model.GameTranslationsState{}, err
	}
	state := model.GameTranslationsState{
		Supported:        supported,
		CoreID:           effectiveCore,
		Engine:           engine,
		HasStaticOverlay: hasOverlay,
		Items:            []model.GameTranslation{},
	}
	if !supported {
		return state, nil
	}
	source, err := s.Repository.GameTranslationSource(ctx, detail.Game.ID, effectiveCore)
	if err != nil && !errors.Is(err, model.ErrNotFound) {
		return model.GameTranslationsState{}, wrap(err)
	}
	if err == nil && source.ContentHash == detail.Game.ContentHash {
		state.Source = &source
	}
	items, err := s.Repository.GameTranslations(ctx, detail.Game.ID, detail.Game.ContentHash)
	if err != nil {
		return model.GameTranslationsState{}, wrap(err)
	}
	state.Items = items
	for _, item := range items {
		if item.Enabled {
			id := item.ID
			state.ActiveTranslationID = &id
			break
		}
	}
	_ = directory
	return state, nil
}

func (s *Service) ExtractTranslationSource(ctx context.Context, p model.Principal, gameID, coreID string, force bool,
) (model.TranslationSource, error) {
	if err := p.Admin(); err != nil {
		return model.TranslationSource{}, wrap(err)
	}
	detail, directory, effectiveCore, _, supported, _, err := s.translationContext(ctx, p, gameID, coreID)
	if err != nil {
		return model.TranslationSource{}, err
	}
	if !supported {
		return model.TranslationSource{}, &model.RuntimeContentError{
			Code:    "RUNTIME_TRANSLATION_UNSUPPORTED",
			Message: "当前游戏核心暂不支持文本翻译提取与挂载。",
		}
	}
	if !force {
		existing, readErr := s.Repository.GameTranslationSource(ctx, detail.Game.ID, effectiveCore)
		if readErr != nil && !errors.Is(readErr, model.ErrNotFound) {
			return model.TranslationSource{}, wrap(readErr)
		}
		if readErr == nil && existing.ContentHash == detail.Game.ContentHash &&
			existing.ExtractorVersion == currentExtractorVersion {
			return existing, nil
		}
	}
	tmpKey, tmpAbs, err := s.Storage.TemporaryPath()
	if err != nil {
		return model.TranslationSource{}, wrap(err)
	}
	defer s.removeTemporary(tmpKey)
	extracted, err := s.Runtime.ExtractText(
		ctx, directory.PlatformID, effectiveCore, detail.RuntimeConfig, detail.ContentFiles, tmpAbs,
	)
	if err != nil {
		return model.TranslationSource{}, wrap(err)
	}
	stored, err := s.publishFilePath(ctx, detail.Game.ID, tmpAbs)
	if err != nil {
		return model.TranslationSource{}, err
	}
	now := s.Now().UnixMilli()
	record := model.TranslationSource{
		ID:               uuid.NewString(),
		GameID:           detail.Game.ID,
		ContentHash:      detail.Game.ContentHash,
		CoreID:           effectiveCore,
		Engine:           extracted.Engine,
		ExtractorVersion: extracted.ExtractorVersion,
		StorageKey:       stored.Key,
		SizeBytes:        stored.Size,
		SHA256:           stored.SHA256,
		FileCount:        extracted.Stats.Files,
		EntryCount:       extracted.Stats.Entries,
		SpeakerCount:     extracted.Stats.Speakers,
		CreatedAtMs:      now,
		UpdatedAtMs:      now,
	}
	err = s.Repository.Transaction(ctx, func(r *persistence.Repository) error {
		return wrap(r.SaveGameTranslationSource(ctx, record, now))
	})
	if err != nil {
		s.removeManaged(stored.Key)
		return model.TranslationSource{}, wrap(err)
	}
	return record, nil
}

func (s *Service) OpenTranslationSource(ctx context.Context, p model.Principal, gameID, coreID string,
	tokenized bool,
) (model.TranslationSource, string, *os.File, error) {
	if err := p.Admin(); err != nil {
		return model.TranslationSource{}, "", nil, wrap(err)
	}
	detail, err := s.managedGame(ctx, p, gameID)
	if err != nil {
		return model.TranslationSource{}, "", nil, err
	}
	source, err := s.ExtractTranslationSource(ctx, p, gameID, coreID, false)
	if err != nil {
		return model.TranslationSource{}, "", nil, err
	}
	if !tokenized {
		file, readErr := s.Storage.Read(source.StorageKey)
		if readErr != nil {
			return model.TranslationSource{}, "", nil, wrap(readErr)
		}
		return source, detail.Game.Title, file, nil
	}
	sourceAbs, err := s.Storage.Absolute(source.StorageKey)
	if err != nil {
		return model.TranslationSource{}, "", nil, wrap(err)
	}
	outKey, outAbs, err := s.Storage.TemporaryPath()
	if err != nil {
		return model.TranslationSource{}, "", nil, wrap(err)
	}
	defer s.removeTemporary(outKey)
	exported, err := s.Runtime.ExportTranslationSource(ctx, sourceAbs, outAbs, true)
	if err != nil {
		return model.TranslationSource{}, "", nil, wrap(err)
	}
	file, err := os.Open(outAbs)
	if err != nil {
		return model.TranslationSource{}, "", nil, wrap(err)
	}
	source.SizeBytes = exported.SizeBytes
	source.SHA256 = exported.SHA256
	return source, detail.Game.Title, file, nil
}

func (s *Service) UploadTranslation(ctx context.Context, p model.Principal, gameID, coreID, name, language string,
	activate bool, reader io.Reader,
) (model.TranslationUploadResult, error) {
	if err := p.Admin(); err != nil {
		return model.TranslationUploadResult{}, wrap(err)
	}
	validName, err := model.ValidTranslationName(name)
	if err != nil {
		return model.TranslationUploadResult{}, wrap(err)
	}
	validLang, err := model.ValidTranslationLanguage(language)
	if err != nil {
		return model.TranslationUploadResult{}, wrap(err)
	}
	source, err := s.ExtractTranslationSource(ctx, p, gameID, coreID, false)
	if err != nil {
		return model.TranslationUploadResult{}, err
	}
	sourceAbs, err := s.Storage.Absolute(source.StorageKey)
	if err != nil {
		return model.TranslationUploadResult{}, wrap(err)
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
	validated, err := s.Runtime.ValidateTranslation(ctx, sourceAbs, uploadAbs, outAbs)
	if err != nil {
		return model.TranslationUploadResult{}, wrap(err)
	}
	stored, err := s.publishFilePath(ctx, source.GameID, outAbs)
	if err != nil {
		return model.TranslationUploadResult{}, err
	}
	issuesJSON, issueCount := marshalTranslationIssues(validated.Issues)
	now := s.Now().UnixMilli()
	record := model.GameTranslation{
		ID:                  uuid.NewString(),
		GameID:              source.GameID,
		CoreID:              source.CoreID,
		Engine:              validated.Engine,
		SourceDigest:        source.ContentHash,
		Name:                validName,
		Language:            validLang,
		StorageKey:          stored.Key,
		SizeBytes:           stored.Size,
		SHA256:              stored.SHA256,
		TotalEntries:        validated.Report.TotalEntries,
		TranslatedEntries:   validated.Report.TranslatedEntries,
		UntranslatedEntries: validated.Report.UntranslatedEntries,
		AutoFixedEntries:    validated.Report.AutoFixedEntries,
		TotalSpeakers:       validated.Report.TotalSpeakers,
		TranslatedSpeakers:  validated.Report.TranslatedSpeakers,
		WarningCount:        validated.Report.WarningCount,
		IssueCount:          issueCount,
		IssuesJSON:          issuesJSON,
		Enabled:             activate,
		Stale:               false,
		Version:             1,
		CreatedByUserID:     p.User.ID,
		CreatedAtMs:         now,
		UpdatedAtMs:         now,
	}
	err = s.Repository.Transaction(ctx, func(r *persistence.Repository) error {
		return wrap(r.InsertGameTranslation(ctx, record, activate, now))
	})
	if err != nil {
		s.removeManaged(stored.Key)
		return model.TranslationUploadResult{}, wrap(err)
	}
	if validated.Report.Warnings == nil {
		validated.Report.Warnings = []model.TranslationWarning{}
	}
	return model.TranslationUploadResult{Translation: record, Report: validated.Report}, nil
}

func (s *Service) OpenTranslationDelta(ctx context.Context, p model.Principal,
	gameID, translationID, scope string, tokenized bool,
) (model.GameTranslation, *os.File, int64, string, error) {
	if err := p.Admin(); err != nil {
		return model.GameTranslation{}, nil, 0, "", wrap(err)
	}
	if !model.UUID(translationID) || !model.OneOf(scope, "pending", "issues", "untranslated") {
		return model.GameTranslation{}, nil, 0, "", model.ErrInvalid
	}
	detail, err := s.managedGame(ctx, p, gameID)
	if err != nil {
		return model.GameTranslation{}, nil, 0, "", err
	}
	item, err := s.Repository.GameTranslation(ctx, detail.Game.ID, translationID, detail.Game.ContentHash)
	if err != nil {
		return model.GameTranslation{}, nil, 0, "", wrap(err)
	}
	source, err := s.ExtractTranslationSource(ctx, p, detail.Game.ID, item.CoreID, false)
	if err != nil {
		return model.GameTranslation{}, nil, 0, "", err
	}
	sourceAbs, err := s.Storage.Absolute(source.StorageKey)
	if err != nil {
		return model.GameTranslation{}, nil, 0, "", wrap(err)
	}
	itemAbs, err := s.Storage.Absolute(item.StorageKey)
	if err != nil {
		return model.GameTranslation{}, nil, 0, "", wrap(err)
	}
	outKey, outAbs, err := s.Storage.TemporaryPath()
	if err != nil {
		return model.GameTranslation{}, nil, 0, "", wrap(err)
	}
	defer s.removeTemporary(outKey)
	exported, err := s.Runtime.ExportTranslationDelta(
		ctx, sourceAbs, itemAbs, outAbs, unmarshalTranslationIssues(item.IssuesJSON), scope, tokenized,
	)
	if err != nil {
		return model.GameTranslation{}, nil, 0, "", wrap(err)
	}
	file, err := os.Open(outAbs)
	if err != nil {
		return model.GameTranslation{}, nil, 0, "", wrap(err)
	}
	return item, file, exported.SizeBytes, exported.SHA256, nil
}

func (s *Service) PatchTranslation(ctx context.Context, p model.Principal,
	gameID, translationID string, reader io.Reader,
) (model.TranslationUploadResult, error) {
	item, source, sourceAbs, baseAbs, err := s.loadMutableTranslation(ctx, p, gameID, translationID)
	if err != nil {
		return model.TranslationUploadResult{}, err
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
	validated, err := s.Runtime.PatchTranslation(
		ctx, sourceAbs, baseAbs, uploadAbs, outAbs, unmarshalTranslationIssues(item.IssuesJSON),
	)
	if err != nil {
		return model.TranslationUploadResult{}, wrap(err)
	}
	return s.commitTranslationUpdate(ctx, item, source, outAbs, validated)
}

func (s *Service) TranslationIssues(ctx context.Context, p model.Principal,
	gameID, translationID string, page, pageSize int64,
) (model.TranslationIssuesPage, error) {
	if err := p.Admin(); err != nil {
		return model.TranslationIssuesPage{}, wrap(err)
	}
	if !model.UUID(translationID) {
		return model.TranslationIssuesPage{}, model.ErrInvalid
	}
	detail, err := s.managedGame(ctx, p, gameID)
	if err != nil {
		return model.TranslationIssuesPage{}, err
	}
	item, err := s.Repository.GameTranslation(ctx, detail.Game.ID, translationID, detail.Game.ContentHash)
	if err != nil {
		return model.TranslationIssuesPage{}, wrap(err)
	}
	if page < 1 {
		page = 1
	}
	if pageSize < 1 || pageSize > 100 {
		pageSize = 20
	}
	all := unmarshalTranslationIssues(item.IssuesJSON)
	total := int64(len(all))
	start := min((page-1)*pageSize, total)
	end := min(start+pageSize, total)
	slice := make([]model.TranslationIssue, 0, end-start)
	slice = append(slice, all[start:end]...)
	return model.TranslationIssuesPage{
		Total:    total,
		Page:     page,
		PageSize: pageSize,
		Items:    slice,
	}, nil
}

func (s *Service) ApplyTranslationIssues(ctx context.Context, p model.Principal,
	gameID, translationID string, edits []model.TranslationInlineEdit,
) (model.TranslationUploadResult, error) {
	if len(edits) == 0 || len(edits) > 200 {
		return model.TranslationUploadResult{}, model.ErrInvalid
	}
	item, source, sourceAbs, baseAbs, err := s.loadMutableTranslation(ctx, p, gameID, translationID)
	if err != nil {
		return model.TranslationUploadResult{}, err
	}
	outKey, outAbs, err := s.Storage.TemporaryPath()
	if err != nil {
		return model.TranslationUploadResult{}, wrap(err)
	}
	defer s.removeTemporary(outKey)
	validated, err := s.Runtime.ApplyTranslationInlineEdits(
		ctx, sourceAbs, baseAbs, outAbs, unmarshalTranslationIssues(item.IssuesJSON), edits,
	)
	if err != nil {
		return model.TranslationUploadResult{}, wrap(err)
	}
	return s.commitTranslationUpdate(ctx, item, source, outAbs, validated)
}

func (s *Service) loadMutableTranslation(ctx context.Context, p model.Principal, gameID, translationID string,
) (model.GameTranslation, model.TranslationSource, string, string, error) {
	if err := p.Admin(); err != nil {
		return model.GameTranslation{}, model.TranslationSource{}, "", "", wrap(err)
	}
	if !model.UUID(translationID) {
		return model.GameTranslation{}, model.TranslationSource{}, "", "", model.ErrInvalid
	}
	detail, err := s.managedGame(ctx, p, gameID)
	if err != nil {
		return model.GameTranslation{}, model.TranslationSource{}, "", "", err
	}
	item, err := s.Repository.GameTranslation(ctx, detail.Game.ID, translationID, detail.Game.ContentHash)
	if err != nil {
		return model.GameTranslation{}, model.TranslationSource{}, "", "", wrap(err)
	}
	if item.Stale {
		return model.GameTranslation{}, model.TranslationSource{}, "", "", &model.RuntimeContentError{
			Code:    "RUNTIME_TRANSLATION_SOURCE_MISMATCH",
			Message: "翻译文件与当前游戏内容版本不一致，请重新提取原文后再上传。",
		}
	}
	source, err := s.ExtractTranslationSource(ctx, p, detail.Game.ID, item.CoreID, false)
	if err != nil {
		return model.GameTranslation{}, model.TranslationSource{}, "", "", err
	}
	sourceAbs, err := s.Storage.Absolute(source.StorageKey)
	if err != nil {
		return model.GameTranslation{}, model.TranslationSource{}, "", "", wrap(err)
	}
	baseAbs, err := s.Storage.Absolute(item.StorageKey)
	if err != nil {
		return model.GameTranslation{}, model.TranslationSource{}, "", "", wrap(err)
	}
	return item, source, sourceAbs, baseAbs, nil
}

func (s *Service) commitTranslationUpdate(ctx context.Context, item model.GameTranslation,
	source model.TranslationSource, outAbs string, validated runtimeclient.ValidateTranslationResult,
) (model.TranslationUploadResult, error) {
	stored, err := s.publishFilePath(ctx, source.GameID, outAbs)
	if err != nil {
		return model.TranslationUploadResult{}, err
	}
	issuesJSON, issueCount := marshalTranslationIssues(validated.Issues)
	now := s.Now().UnixMilli()
	updated := item
	updated.StorageKey = stored.Key
	updated.SizeBytes = stored.Size
	updated.SHA256 = stored.SHA256
	updated.TotalEntries = validated.Report.TotalEntries
	updated.TranslatedEntries = validated.Report.TranslatedEntries
	updated.UntranslatedEntries = validated.Report.UntranslatedEntries
	updated.AutoFixedEntries = validated.Report.AutoFixedEntries
	updated.TotalSpeakers = validated.Report.TotalSpeakers
	updated.TranslatedSpeakers = validated.Report.TranslatedSpeakers
	updated.WarningCount = validated.Report.WarningCount
	updated.IssueCount = issueCount
	updated.IssuesJSON = issuesJSON
	updated.Version = item.Version + 1
	updated.UpdatedAtMs = now
	err = s.Repository.Transaction(ctx, func(r *persistence.Repository) error {
		return wrap(r.UpdateGameTranslation(ctx, updated, now))
	})
	if err != nil {
		s.removeManaged(stored.Key)
		return model.TranslationUploadResult{}, wrap(err)
	}
	if item.StorageKey != "" && item.StorageKey != stored.Key {
		s.removeManaged(item.StorageKey)
	}
	if validated.Report.Warnings == nil {
		validated.Report.Warnings = []model.TranslationWarning{}
	}
	return model.TranslationUploadResult{Translation: updated, Report: validated.Report}, nil
}

func marshalTranslationIssues(issues []model.TranslationIssue) (json.RawMessage, int64) {
	if len(issues) == 0 {
		return json.RawMessage("[]"), 0
	}
	encoded, err := json.Marshal(issues)
	if err != nil {
		return json.RawMessage("[]"), 0
	}
	return encoded, int64(len(issues))
}

func unmarshalTranslationIssues(raw json.RawMessage) []model.TranslationIssue {
	if len(raw) == 0 {
		return []model.TranslationIssue{}
	}
	var items []model.TranslationIssue
	if json.Unmarshal(raw, &items) != nil || items == nil {
		return []model.TranslationIssue{}
	}
	return items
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
	if translationID != nil && *translationID != "" {
		if !model.UUID(*translationID) {
			return model.GameTranslationsState{}, model.ErrInvalid
		}
		targetID = *translationID
		item, readErr := s.Repository.GameTranslation(ctx, detail.Game.ID, targetID, detail.Game.ContentHash)
		if readErr != nil {
			return model.GameTranslationsState{}, wrap(readErr)
		}
		if item.Stale {
			return model.GameTranslationsState{}, &model.RuntimeContentError{
				Code:    "RUNTIME_TRANSLATION_SOURCE_MISMATCH",
				Message: "翻译文件与当前游戏内容版本不一致，请重新提取原文后再上传。",
			}
		}
	}
	now := s.Now().UnixMilli()
	if err = s.Repository.Transaction(ctx, func(r *persistence.Repository) error {
		return wrap(r.SetActiveGameTranslation(ctx, detail.Game.ID, targetID, now))
	}); err != nil {
		return model.GameTranslationsState{}, wrap(err)
	}
	return s.Translations(ctx, p, detail.Game.ID, "")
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
	item, err := s.Repository.GameTranslation(ctx, detail.Game.ID, translationID, detail.Game.ContentHash)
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

func (s *Service) translationContext(ctx context.Context, p model.Principal, gameID, coreID string,
) (model.GameDetail, model.Directory, string, string, bool, bool, error) {
	detail, err := s.managedGame(ctx, p, gameID)
	if err != nil {
		return model.GameDetail{}, model.Directory{}, "", "", false, false, err
	}
	directory, err := s.Repository.Directory(ctx, detail.Game.PlatformInstanceID)
	if err != nil {
		return model.GameDetail{}, model.Directory{}, "", "", false, false, wrap(err)
	}
	effectiveCore := coreID
	if effectiveCore == "" {
		effectiveCore = directory.DefaultCoreID
	} else if !slices.Contains(directory.CoreIDs, effectiveCore) {
		return model.GameDetail{}, model.Directory{}, "", "", false, false, model.ErrInvalid
	}
	contentKind, hasOverlay := inspectTranslationConfig(detail.RuntimeConfig, effectiveCore)
	engine, supported := s.Runtime.TranslationTarget(directory.PlatformID, effectiveCore, contentKind)
	return detail, directory, effectiveCore, engine, supported, hasOverlay, nil
}

func inspectTranslationConfig(raw json.RawMessage, coreID string) (string, bool) {
	var parsed struct {
		Content struct {
			Kind string `json:"kind"`
		} `json:"content"`
		Cores map[string]struct {
			Options map[string]any `json:"options"`
		} `json:"cores"`
	}
	if json.Unmarshal(raw, &parsed) != nil {
		return "", false
	}
	overlay, ok := parsed.Cores[coreID].Options["overlayRoot"].(string)
	return parsed.Content.Kind, ok && overlay != ""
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
