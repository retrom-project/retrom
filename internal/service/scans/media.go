package scans

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"os"
	"path"

	"retrom/internal/model"

	"github.com/google/uuid"
)

func (s *Service) media(ctx context.Context, root *os.Root, id string, candidate Candidate) ([]model.Media, error) {
	result := make([]model.Media, 0)
	for _, source := range []struct{ name, kind string }{{candidate.Cover, "cover"}, {candidate.Video, "video"}} {
		if source.name == "" {
			continue
		}
		item, ok, err := s.importMediaFile(ctx, root, id, source.name, source.kind)
		if err != nil {
			return nil, err
		}
		if ok {
			result = append(result, item)
		}
	}
	return result, nil
}

func (s *Service) importMediaFile(
	ctx context.Context, root *os.Root, gameID, sourceName, kind string,
) (model.Media, bool, error) {
	name, err := declared(".", sourceName)
	if err != nil {
		return model.Media{}, false, err
	}
	reader, err := root.Open(name)
	if os.IsNotExist(err) {
		return model.Media{}, false, nil
	}
	if err != nil {
		return model.Media{}, false, fmt.Errorf("open source media: %w", err)
	}
	defer closeFile(reader)

	prefix := make([]byte, 512)
	count, err := io.ReadFull(reader, prefix)
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		return model.Media{}, false, fmt.Errorf("read source media header: %w", err)
	}
	prefix = prefix[:count]
	mediaType, valid := detectScannedMediaType(kind, name, prefix)
	if !valid {
		return model.Media{}, false, model.ErrInvalid
	}

	file, err := s.Storage.Write(ctx, "games", gameID, io.MultiReader(bytes.NewReader(prefix), reader), 512*1024*1024)
	if err != nil {
		return model.Media{}, false, wrap(err)
	}
	s.prebuildScannedMedia(ctx, gameID, kind, file.Key, file.SHA256)
	return model.Media{
		ID:         uuid.NewString(),
		Kind:       kind,
		Ordinal:    0,
		StorageKey: file.Key,
		SHA256:     file.SHA256,
		SizeBytes:  file.Size,
		MediaType:  mediaType,
	}, true, nil
}

func detectScannedMediaType(kind, name string, prefix []byte) (string, bool) {
	mediaType := http.DetectContentType(prefix)
	if kind == "video" {
		if mediaType == "application/octet-stream" {
			mediaType = mime.TypeByExtension(path.Ext(name))
		}
		return mediaType, model.OneOf(mediaType, "video/mp4", "video/webm")
	}
	return mediaType, model.OneOf(mediaType, "image/jpeg", "image/png", "image/webp")
}

func (s *Service) prebuildScannedMedia(ctx context.Context, gameID, kind, key, sha256 string) {
	switch kind {
	case "cover":
		if _, thumbErr := s.Storage.EnsureCoverThumbnail(ctx, key, sha256); thumbErr != nil {
			slog.Warn("prebuild scanned cover thumbnail", "gameId", gameID, "error", thumbErr)
		}
		if _, displayErr := s.Storage.EnsureCoverDisplay(ctx, key, sha256); displayErr != nil {
			slog.Warn("prebuild scanned cover display", "gameId", gameID, "error", displayErr)
		}
	case "screenshot":
		if _, screenErr := s.Storage.EnsureScreenshotDisplay(ctx, key, sha256); screenErr != nil {
			slog.Warn("prebuild scanned screenshot display", "gameId", gameID, "error", screenErr)
		}
	}
}

func closeFile(reader io.Closer) {
	if err := reader.Close(); err != nil {
		slog.Error("close scan source", "error", err)
	}
}

func closeRoot(root *os.Root) {
	if err := root.Close(); err != nil {
		slog.Error("close scan root", "error", err)
	}
}
