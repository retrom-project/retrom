package saves

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg" // Register JPEG for the public screenshot image boundary.
	_ "image/png"  // Register PNG for the public screenshot image boundary.
	"io"
	"log/slog"
	"reflect"
	"time"

	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/service/runs"
	"retrom/internal/storage"
)

type Service struct {
	Repository  *persistence.Repository
	Runs        *runs.Service
	Storage     *storage.Store
	Uploads     storage.SaveUploads
	Redis       Temporary
	Now         func() time.Time
	uploadState saveUploadState
}

func (s *Service) List(ctx context.Context,
	p model.Principal,
	gameID string,
	q model.Query) (model.SavePage,
	error,
) {
	if !model.OneOf(q.Kind, "", "checkpoint", "game_save") || !model.OneOf(q.Sort, "", "recent", "title") {
		return model.SavePage{}, model.ErrInvalid
	}
	q.IncludeNSFW = q.IncludeNSFW || p.User.AllowNSFW || gameID != ""
	page, err := s.Repository.Saves(ctx, p.User.ID, gameID, q)
	if err != nil {
		return page, wrap(err)
	}
	if len(page.Items) > 0 {
		if err = s.availabilityBatch(ctx, page.Items); err != nil {
			return page, err
		}
	}
	return page, nil
}

func (s *Service) availability(ctx context.Context, p model.Principal, save *model.Save) error {
	game, err := s.Repository.GameRuntimeDetail(ctx, p.User.ID, save.Game.ID, "published")
	if errors.Is(err, model.ErrNotFound) {
		save.RestoreReason = "game_unavailable"
		return nil
	}
	if err != nil {
		return wrap(err)
	}
	directory, err := s.Repository.Directory(ctx, game.Game.PlatformInstanceID)
	if err != nil {
		return wrap(err)
	}
	prepared, err := s.Runs.Runtime.Identity(ctx, directory, game.RuntimeConfig, game.ContentFiles, save.Extinfo.CoreID)
	if errors.Is(err, model.ErrInvalid) {
		save.RestoreReason = "core_unavailable"
		return nil
	}
	if err != nil {
		return wrap(err)
	}
	current := model.Extinfo{
		CoreID:          prepared.CoreID,
		ProviderID:      prepared.ProviderID,
		TargetID:        prepared.TargetID,
		CoreFingerprint: prepared.CoreFingerprint,
		ROMHash:         prepared.ROMHash,
	}
	result, err := s.Runs.Restorable(ctx, true, *save, true, &current, prepared.ReadFormats)
	if err != nil {
		return wrap(err)
	}
	result.Apply(save)
	return nil
}

func (s *Service) Write(ctx context.Context,
	p model.Principal,
	id string,
	input model.SaveInput,
	payload,
	screenshot io.Reader) (model.Save,
	error,
) {
	if !model.UUID(input.CommitID) {
		return model.Save{}, model.ErrInvalid
	}
	create := id == ""
	if create {
		id = input.CommitID
	}
	existing, readErr := s.Repository.Save(ctx, p.User.ID, id)
	if readErr == nil && existing.LastCommitID == input.CommitID {
		return s.retry(ctx, p, existing, input, payload)
	}
	if err := readExisting(readErr, create); err != nil {
		return model.Save{}, err
	}
	run, err := s.Runs.Get(ctx, p, input.RunID)
	if err != nil {
		return model.Save{}, wrap(err)
	}
	if err = validateInput(input, run, id); err != nil {
		return model.Save{}, err
	}
	if readErr == nil && (existing.Game.ID != run.Run.GameID || existing.Kind != input.Kind || create) {
		return model.Save{}, model.ErrConflict
	}
	save, err := s.prepare(ctx, p, id, input, run, payload, screenshot)
	if err != nil {
		return model.Save{}, err
	}

	retired, err := s.commit(ctx, save, create)
	if err != nil {
		return model.Save{}, err
	}
	s.touchRetired(retired)
	value, err := s.Repository.Save(ctx, p.User.ID, id)
	if err != nil {
		return value, wrap(err)
	}
	err = s.availability(ctx, p, &value)
	return value, err
}

func (s *Service) commit(ctx context.Context, save model.Save, create bool) ([]string, error) {
	var retired []string
	err := s.Repository.Transaction(ctx, func(r *persistence.Repository) error {
		retired = nil
		status, _, lockErr := r.LockGame(ctx, save.Game.ID)
		if lockErr != nil {
			return wrap(lockErr)
		}
		if status != "published" {
			return model.ErrNotFound
		}
		previous, readErr := r.Save(ctx, save.UserID, save.ID)
		if readErr == nil && previous.LastCommitID == save.LastCommitID {
			if previous.PayloadHash == save.PayloadHash && equalInfo(previous.Extinfo, save.Extinfo) {
				return nil
			}
			return model.ErrConflict
		}
		if readErr != nil && !errors.Is(readErr, model.ErrNotFound) {
			return wrap(readErr)
		}
		// An update without a screenshot keeps the current image: the runtime
		// omits it when the exported progress is not shown on screen.
		if readErr == nil && save.ScreenshotKey == "" {
			save.ScreenshotKey = previous.ScreenshotKey
		}
		if writeErr := r.WriteSave(ctx, save, s.Now().UnixMilli(), create); writeErr != nil {
			return wrap(writeErr)
		}
		if readErr == nil {
			retired = replacedSaveKeys(previous, save)
		}
		return nil
	})
	return retired, wrap(err)
}

func replacedSaveKeys(previous, current model.Save) []string {
	keys := make([]string, 0, 2)
	if previous.StorageKey != "" && previous.StorageKey != current.StorageKey {
		keys = append(keys, previous.StorageKey)
	}
	if previous.ScreenshotKey != "" && previous.ScreenshotKey != current.ScreenshotKey {
		keys = append(keys, previous.ScreenshotKey)
	}
	return keys
}

func (s *Service) touchRetired(keys []string) {
	if s.Storage == nil || len(keys) == 0 {
		return
	}
	now := s.Now()
	for _, key := range keys {
		if err := s.Storage.TouchRetired(key, now); err != nil {
			slog.Warn("touch retired save file", "key", key, "error", err)
		}
	}
}

func validateInput(input model.SaveInput, run runs.Context, targetID string) error {
	if source := run.Run.Save; source != nil && source.RestoreWarning == "core_changed" && source.ID == targetID {
		return model.ErrConflict
	}
	if run.Run.Purpose != "play" || run.Checkpoint == nil {
		return model.ErrForbidden
	}
	if !model.Text(input.Name, 120) || !model.OneOf(input.Kind, "checkpoint", "game_save") {
		return model.ErrInvalid
	}
	if input.Slot != nil && !model.Text(*input.Slot, 120) {
		return model.ErrInvalid
	}
	if !equalInfo(input.Extinfo, run.Run.Extinfo) {
		return model.ErrInvalid
	}
	native := run.Checkpoint.Semantics == "GAME_SAVE"
	if native != (input.Kind == "game_save") {
		return model.ErrInvalid
	}
	return nil
}

func equalInfo(left, right model.Extinfo) bool {
	a, _ := json.Marshal(left)
	b, _ := json.Marshal(right)
	var first, second any
	if json.Unmarshal(a, &first) != nil || json.Unmarshal(b, &second) != nil {
		return false
	}
	return reflect.DeepEqual(first, second)
}

func (s *Service) retry(ctx context.Context,
	p model.Principal,
	existing model.Save,
	input model.SaveInput,
	payload io.Reader) (model.Save,
	error,
) {
	hash := sha256.New()
	size, err := io.Copy(hash, io.LimitReader(payload, existing.SizeBytes+1))
	if err != nil {
		return existing, fmt.Errorf("hash save retry: %w", err)
	}
	if size != existing.SizeBytes || hex.EncodeToString(hash.Sum(nil)) != existing.PayloadHash || !equalInfo(input.Extinfo,
		existing.Extinfo) || input.Kind != existing.Kind {
		return existing, model.ErrConflict
	}
	if err = s.availability(ctx, p, &existing); err != nil {
		return existing, err
	}
	return existing, nil
}

func (s *Service) Rename(ctx context.Context, p model.Principal, id, name string, version int64) (model.Save, error) {
	if !model.Text(name, 120) || version < 1 {
		return model.Save{}, model.ErrInvalid
	}
	if _, err := s.Repository.Save(ctx, p.User.ID, id); err != nil {
		return model.Save{}, wrap(err)
	}
	if err := s.Repository.RenameSave(ctx, p.User.ID, id, name, version, s.Now().UnixMilli()); err != nil {
		return model.Save{}, wrap(err)
	}
	result, err := s.Repository.Save(ctx, p.User.ID, id)
	if err != nil {
		return result, wrap(err)
	}
	err = s.availability(ctx, p, &result)
	return result, err
}

func (s *Service) Delete(ctx context.Context, p model.Principal, id string, version int64) error {
	if version < 1 {
		return model.ErrInvalid
	}
	if _, err := s.Repository.Save(ctx, p.User.ID, id); err != nil {
		return wrap(err)
	}
	return wrap(s.Repository.DeleteSave(ctx, p.User.ID, id, version, s.Now().UnixMilli()))
}

func (s *Service) File(ctx context.Context, p model.Principal, id string, image bool) (storage.File, error) {
	save, err := s.Repository.Save(ctx, p.User.ID, id)
	if err != nil {
		return storage.File{}, wrap(err)
	}
	if image {
		if save.ScreenshotKey == "" {
			return storage.File{}, model.ErrNotFound
		}
		return storage.File{Key: save.ScreenshotKey}, nil
	}
	return storage.File{Key: save.StorageKey, SHA256: save.PayloadHash, Size: save.SizeBytes}, nil
}

func wrap(err error) error {
	if err == nil {
		return nil
	}
	return fmt.Errorf("save operation: %w", err)
}

func (s *Service) prepare(ctx context.Context, p model.Principal, id string, input model.SaveInput,
	run runs.Context, payload, screenshot io.Reader,
) (model.Save, error) {
	file, err := s.Storage.Write(ctx, "saves", id, payload, run.Checkpoint.MaxBytes)
	if err != nil {
		return model.Save{}, wrap(err)
	}
	if file.Size == 0 {
		return model.Save{}, model.ErrInvalid
	}
	save := model.Save{
		ID:           id,
		UserID:       p.User.ID,
		Game:         model.Game{ID: run.Run.GameID},
		Kind:         input.Kind,
		Name:         input.Name,
		Slot:         input.Slot,
		Version:      input.Version,
		Extinfo:      run.Run.Extinfo,
		StorageKey:   file.Key,
		PayloadHash:  file.SHA256,
		SizeBytes:    file.Size,
		LastCommitID: input.CommitID,
	}
	if screenshot != nil {
		save.ScreenshotKey, err = s.screenshot(ctx, id, screenshot)
		if err != nil {
			return model.Save{}, err
		}
	}
	return save, nil
}

func readExisting(err error, create bool) error {
	if err == nil {
		return nil
	}
	if !create || !errors.Is(err, model.ErrNotFound) {
		return wrap(err)
	}
	return nil
}

func (s *Service) screenshot(ctx context.Context, id string, screenshot io.Reader) (string, error) {
	raw, readErr := io.ReadAll(io.LimitReader(screenshot, 10*1024*1024+1))
	if readErr != nil {
		return "", fmt.Errorf("read save screenshot: %w", readErr)
	}
	if len(raw) > 10*1024*1024 {
		return "", model.ErrInvalid
	}
	config, format, ok := decodeScreenshotConfig(raw)
	if !ok || !model.OneOf(format, "png", "jpeg", "webp") ||
		config.Width < 1 || config.Height < 1 || config.Width > 8192 || config.Height > 8192 {
		return "", model.ErrInvalid
	}
	image, writeErr := s.Storage.Write(ctx, "saves", id, bytes.NewReader(raw), 10*1024*1024)
	if writeErr != nil {
		return "", wrap(writeErr)
	}
	return image.Key, nil
}

func decodeScreenshotConfig(raw []byte) (image.Config, string, bool) {
	if config, ok := decodeWebPConfig(raw); ok {
		return config, "webp", true
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || !model.OneOf(format, "png", "jpeg") {
		return image.Config{}, "", false
	}
	return config, format, true
}

// decodeWebPConfig validates a bounded RFC 9649 RIFF/WEBP image container and
// extracts its canvas dimensions without adding an external image decoder.
func decodeWebPConfig(raw []byte) (image.Config, bool) {
	if len(raw) < 20 || string(raw[0:4]) != "RIFF" || string(raw[8:12]) != "WEBP" {
		return image.Config{}, false
	}
	riffSize := binary.LittleEndian.Uint32(raw[4:8])
	if riffSize < 12 || uint64(riffSize)+8 != uint64(len(raw)) {
		return image.Config{}, false
	}
	fourCC := string(raw[12:16])
	chunkSize := binary.LittleEndian.Uint32(raw[16:20])
	padded := uint64(chunkSize) + uint64(chunkSize&1)
	if 20+padded > uint64(len(raw)) {
		return image.Config{}, false
	}
	payload := raw[20 : 20+chunkSize]
	switch fourCC {
	case "VP8 ":
		if 20+padded != uint64(len(raw)) {
			return image.Config{}, false
		}
		return decodeVP8Config(payload)
	case "VP8L":
		if 20+padded != uint64(len(raw)) {
			return image.Config{}, false
		}
		return decodeVP8LConfig(payload)
	case "VP8X":
		return decodeVP8XConfig(payload, raw, uint64(20)+padded)
	default:
		return image.Config{}, false
	}
}

func decodeVP8Config(payload []byte) (image.Config, bool) {
	if len(payload) < 10 || payload[0]&1 != 0 ||
		payload[3] != 0x9d || payload[4] != 0x01 || payload[5] != 0x2a {
		return image.Config{}, false
	}
	width := int(binary.LittleEndian.Uint16(payload[6:8]) & 0x3fff)
	height := int(binary.LittleEndian.Uint16(payload[8:10]) & 0x3fff)
	return image.Config{Width: width, Height: height}, width > 0 && height > 0
}

func decodeVP8LConfig(payload []byte) (image.Config, bool) {
	if len(payload) < 5 || payload[0] != 0x2f {
		return image.Config{}, false
	}
	bits := binary.LittleEndian.Uint32(payload[1:5])
	width := int(bits&0x3fff) + 1
	height := int((bits>>14)&0x3fff) + 1
	return image.Config{Width: width, Height: height}, true
}

func decodeVP8XConfig(payload, raw []byte, nextOffset uint64) (image.Config, bool) {
	if len(payload) != 10 || payload[0]&0xc1 != 0 ||
		payload[1] != 0 || payload[2] != 0 || payload[3] != 0 {
		return image.Config{}, false
	}
	width := (int(payload[4]) | int(payload[5])<<8 | int(payload[6])<<16) + 1
	height := (int(payload[7]) | int(payload[8])<<8 | int(payload[9])<<16) + 1
	hasBitstream := false
	for offset := nextOffset; offset < uint64(len(raw)); {
		if offset+8 > uint64(len(raw)) {
			return image.Config{}, false
		}
		tag := string(raw[offset : offset+4])
		size := binary.LittleEndian.Uint32(raw[offset+4 : offset+8])
		next := offset + 8 + uint64(size) + uint64(size&1)
		if next > uint64(len(raw)) {
			return image.Config{}, false
		}
		chunkPayload := raw[offset+8 : offset+8+uint64(size)]
		switch tag {
		case "VP8 ":
			if _, ok := decodeVP8Config(chunkPayload); !ok {
				return image.Config{}, false
			}
			hasBitstream = true
		case "VP8L":
			if _, ok := decodeVP8LConfig(chunkPayload); !ok {
				return image.Config{}, false
			}
			hasBitstream = true
		case "ANMF":
			if len(chunkPayload) < 16 {
				return image.Config{}, false
			}
			hasBitstream = true
		}
		offset = next
	}
	return image.Config{Width: width, Height: height}, hasBitstream
}
