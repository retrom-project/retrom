package httpapi

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"os"
	"time"

	"retrom/internal/model"
	"retrom/internal/service/runs"
)

func (s *Server) serveRunBlob(w http.ResponseWriter, r *http.Request, blob runs.Blob) error {
	served, err := s.tryServeCompressedRunBlob(w, r, blob)
	if err != nil {
		return err
	}
	if served {
		return nil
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

func (s *Server) tryServeCompressedRunBlob(w http.ResponseWriter, r *http.Request, blob runs.Blob) (bool, error) {
	if !blob.Compressible || !allowsCompressedRunRequest(r) {
		return false, nil
	}
	if isCachedCompressibleBlob(blob) {
		w.Header().Set("Vary", "Accept-Encoding")
		encoding := negotiateProviderEncoding(r.Header.Values("Accept-Encoding"))
		return encoding != "" && s.serveCompressedRunBlob(w, r, blob, encoding), nil
	}
	if r.Method != http.MethodGet || !isInlineCompressibleBlob(blob) {
		return false, nil
	}
	w.Header().Set("Vary", "Accept-Encoding")
	encoding := negotiateProviderEncoding(r.Header.Values("Accept-Encoding"))
	if encoding == "" {
		return false, nil
	}
	return s.serveInlineCompressedRunBlob(w, r, blob, encoding)
}

func allowsCompressedRunRequest(r *http.Request) bool {
	return len(r.Header.Values("Range")) == 0 &&
		len(r.Header.Values("If-Range")) == 0 &&
		len(r.Header.Values("If-Match")) == 0
}

func isCachedCompressibleBlob(blob runs.Blob) bool {
	return blob.CacheSourceSHA256 != "" && blob.CacheVariantPrefix != "" && blob.Offset == 0
}

func isInlineCompressibleBlob(blob runs.Blob) bool {
	return blob.CacheVariantPrefix == "" &&
		blob.SHA256 != "" &&
		blob.SizeBytes >= runs.MinCompressibleTreeBlobBytes &&
		blob.SizeBytes <= runs.MaxCompressibleTreeBlobBytes
}

func (s *Server) serveInlineCompressedRunBlob(
	w http.ResponseWriter, r *http.Request, blob runs.Blob, encoding string,
) (bool, error) {
	file, err := s.Storage.OpenContent(blob.Key, blob.Offset, blob.SizeBytes)
	if errors.Is(err, os.ErrNotExist) {
		return false, model.ErrNotFound
	}
	if err != nil {
		return false, wrap(err)
	}
	defer closeFile(file)
	raw, err := io.ReadAll(io.LimitReader(file.ServeContentReader(), blob.SizeBytes+1))
	if err != nil {
		return false, wrap(err)
	}
	if int64(len(raw)) != blob.SizeBytes {
		return false, nil
	}
	compressed, encoded, err := compressPayload(raw, encoding)
	if err != nil {
		slog.Warn("compress project plaintext blob", "key", blob.Key, "encoding", encoding, "error", err)
		return false, nil
	}
	if encoded == "" || len(compressed) >= len(raw) {
		return false, nil
	}
	w.Header().Set("Content-Type", blob.MediaType)
	w.Header().Set("Content-Encoding", encoded)
	w.Header().Set("ETag", "\"sha256-"+blob.SHA256+"-"+encoded+"\"")
	w.Header().Set("Cache-Control", "private, no-store, no-transform")
	writer := &compressedLengthWriter{ResponseWriter: w, size: int64(len(compressed))}
	http.ServeContent(writer, r, "", time.Time{}, bytes.NewReader(compressed))
	return true, nil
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
