package httpapi

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"time"

	"retrom/internal/model"
	"retrom/internal/service/runs"
)

func (s *Server) serveRunBlob(w http.ResponseWriter, r *http.Request, blob runs.Blob) error {
	compressible := blob.Compressible && blob.CacheSourceSHA256 != "" && blob.CacheVariantPrefix != "" &&
		blob.Offset == 0
	if compressible && len(r.Header.Values("Range")) == 0 && r.Header.Get("If-Match") == "" {
		w.Header().Set("Vary", "Accept-Encoding")
		if encoding := negotiateProviderEncoding(r.Header.Values("Accept-Encoding")); encoding != "" {
			if s.serveCompressedRunBlob(w, r, blob, encoding) {
				return nil
			}
		}
	}
	w.Header().Set("Content-Type", blob.MediaType)
	w.Header().Set("ETag", "\"sha256-"+blob.SHA256+"\"")
	file, err := s.Storage.OpenContent(blob.Key, blob.Offset, blob.SizeBytes)
	if errors.Is(err, os.ErrNotExist) {
		return model.ErrNotFound
	}
	if err != nil {
		return wrap(err)
	}
	defer closeFile(file)
	w.Header().Set("Cache-Control", "private, no-store, no-transform")
	http.ServeContent(w, r, "", time.Time{}, file.ServeContentReader())
	return nil
}

func (s *Server) serveCompressedRunBlob(
	w http.ResponseWriter, r *http.Request, blob runs.Blob, encoding string,
) bool {
	if s.Storage == nil {
		return false
	}
	cacheKey, ok, err := s.Storage.EnsureTranslationCompressed(
		context.WithoutCancel(r.Context()),
		blob.Key, blob.CacheVariantPrefix, encoding, blob.CacheSourceSHA256, blob.SizeBytes,
	)
	if err != nil {
		slog.Warn("compress translation blob", "key", blob.Key, "encoding", encoding, "error", err)
		return false
	}
	if !ok {
		return false
	}
	compressedFile, err := s.Storage.Read(cacheKey)
	if err != nil {
		slog.Warn("open compressed translation blob", "key", cacheKey, "encoding", encoding, "error", err)
		return false
	}
	defer closeFile(compressedFile)
	info, err := compressedFile.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	w.Header().Set("Content-Type", blob.MediaType)
	w.Header().Set("Content-Encoding", encoding)
	w.Header().Set("ETag", "\"sha256-"+blob.SHA256+"-"+encoding+"\"")
	w.Header().Set("Cache-Control", "private, no-store, no-transform")
	writer := &compressedLengthWriter{ResponseWriter: w, size: info.Size()}
	http.ServeContent(writer, r, "", time.Time{}, compressedFile)
	return true
}
