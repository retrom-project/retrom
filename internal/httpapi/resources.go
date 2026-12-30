package httpapi

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/andybalholm/brotli"

	"retrom/internal/model"
	"retrom/internal/providersync"
	"retrom/internal/runtimeclient"
	"retrom/internal/service/runs"
	"retrom/internal/storage"
)

const minCompressedJSONBytes = 1024

func (s *Server) createRun(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input model.RunInput
	if err := decode(r, &input); err != nil {
		return err
	}
	run, err := s.Runs.Create(r.Context(), p, input)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, run)
}

func (s *Server) getRun(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	run, err := s.Runs.Get(r.Context(), p, r.PathValue("runId"))
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, run.Run)
}

func (s *Server) closeRun(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	runID := r.PathValue("runId")
	if err := s.Runs.Close(r.Context(), p, runID); err != nil {
		return wrap(err)
	}
	if s.Rooms != nil {
		s.Rooms.CloseByHostRun(r.Context(), runID)
	}
	return noContent(w, nil)
}

func (s *Server) runEvent(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input struct {
		Event string `json:"event"`
	}
	if err := decode(r, &input); err != nil {
		return err
	}
	return noContent(w, s.Runs.Event(r.Context(), p, r.PathValue("runId"), input.Event))
}

func (s *Server) runResource(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	blob, index, err := s.Runs.Resource(r.Context(), p, r.PathValue("runId"), r.PathValue("resourceId"))
	if err != nil {
		return wrap(err)
	}
	if index != nil || r.PathValue("filename") != blob.Filename {
		return model.ErrNotFound
	}
	return s.serveRunBlob(w, r, blob)
}

type runIndexEntry struct {
	Path      string `json:"path"`
	URL       string `json:"url"`
	SHA256    string `json:"sha256"`
	SizeBytes int64  `json:"sizeBytes"`
	MediaType string `json:"mediaType"`
}

type runIndexPayload struct {
	SchemaVersion int             `json:"schemaVersion"`
	Files         []runIndexEntry `json:"files"`
}

func (s *Server) runIndex(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	_, index, err := s.Runs.Resource(r.Context(), p, r.PathValue("runId"), r.PathValue("indexId"))
	if err != nil {
		return wrap(err)
	}
	if index == nil {
		return model.ErrNotFound
	}
	runID := r.PathValue("runId")
	files := make([]runIndexEntry, 0, len(index))
	for _, file := range index {
		files = append(files, runIndexEntry{
			Path:      file.LogicalPath,
			URL:       runs.ResourceURL(runID, file),
			SHA256:    file.SHA256,
			SizeBytes: file.SizeBytes,
			MediaType: file.MediaType,
		})
	}
	return respondCompressedJSON(w, r, runIndexPayload{SchemaVersion: 1, Files: files})
}

func respondCompressedJSON(w http.ResponseWriter, r *http.Request, value any) error {
	return respondCompressedJSONStatus(w, r, http.StatusOK, value)
}

func respondCompressedJSONStatus(w http.ResponseWriter, r *http.Request, status int, value any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return fmt.Errorf("encode response: %w", err)
	}
	w.Header().Set("Content-Type", "application/json")
	payload := raw
	if r != nil && len(raw) >= minCompressedJSONBytes {
		w.Header().Add("Vary", "Accept-Encoding")
		encoding := negotiateProviderEncoding(r.Header.Values("Accept-Encoding"))
		compressed, encoded, compErr := compressPayload(raw, encoding)
		if compErr != nil {
			return compErr
		}
		if encoded != "" && len(compressed) < len(raw) {
			w.Header().Set("Content-Encoding", encoded)
			payload = compressed
		}
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
	w.WriteHeader(status)
	if r != nil && r.Method == http.MethodHead {
		return nil
	}
	if _, err := w.Write(payload); err != nil {
		return fmt.Errorf("write response: %w", err)
	}
	return nil
}

func compressPayload(raw []byte, encoding string) ([]byte, string, error) {
	switch encoding {
	case providersync.EncodingBrotli:
		var buf bytes.Buffer
		zw := brotli.NewWriterLevel(&buf, 4)
		if _, err := zw.Write(raw); err != nil {
			return nil, "", fmt.Errorf("compress brotli: %w", err)
		}
		if err := zw.Close(); err != nil {
			return nil, "", fmt.Errorf("finish brotli: %w", err)
		}
		return buf.Bytes(), providersync.EncodingBrotli, nil
	case providersync.EncodingGzip:
		var buf bytes.Buffer
		zw, err := gzip.NewWriterLevel(&buf, gzip.DefaultCompression)
		if err != nil {
			return nil, "", fmt.Errorf("init gzip: %w", err)
		}
		if _, err := zw.Write(raw); err != nil {
			return nil, "", fmt.Errorf("compress gzip: %w", err)
		}
		if err := zw.Close(); err != nil {
			return nil, "", fmt.Errorf("finish gzip: %w", err)
		}
		return buf.Bytes(), providersync.EncodingGzip, nil
	default:
		return raw, "", nil
	}
}

func (s *Server) serveManaged(w http.ResponseWriter, r *http.Request, key string) error {
	return s.serveManagedFile(w, r, key, "private, no-store, no-transform", "", "")
}

func (s *Server) serveManagedImmutable(w http.ResponseWriter, r *http.Request, key, mediaType, etag string) error {
	return s.serveManagedFile(w, r, key, "private, max-age=31536000, immutable, no-transform", mediaType, etag)
}

func (s *Server) serveManagedFile(w http.ResponseWriter, r *http.Request, key, cacheControl,
	mediaType, etag string,
) error {
	file, err := s.Storage.Read(key)
	if errors.Is(err, os.ErrNotExist) {
		return model.ErrNotFound
	}
	if err != nil {
		return wrap(err)
	}
	defer closeFile(file)
	info, err := file.Stat()
	if err != nil {
		return fmt.Errorf("stat resource: %w", err)
	}
	if !info.Mode().IsRegular() {
		return model.ErrNotFound
	}
	w.Header().Set("Cache-Control", cacheControl)
	if mediaType != "" {
		w.Header().Set("Content-Type", mediaType)
	}
	if etag != "" {
		w.Header().Set("ETag", etag)
	}
	http.ServeContent(w, r, "", info.ModTime(), file)
	return nil
}

func (s *Server) providerAsset(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	provider, exists := s.Runtime.Providers[r.PathValue("providerId")]
	if !exists || provider.BundleSHA256 != r.PathValue("bundle") {
		return model.ErrNotFound
	}
	name, development, err := s.providerAssetPath(provider, r.PathValue("asset"))
	if err != nil {
		return err
	}
	w.Header().Set("Cross-Origin-Embedder-Policy", "require-corp")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	rootPath, filePath := provider.Root, name
	if asset, exists := s.Runtime.Overrides[provider.ProviderID][name]; development && exists {
		rootPath, filePath = asset.Root, asset.Name
	}
	root, err := os.OpenRoot(rootPath)
	if err != nil {
		return fmt.Errorf("open Provider resource: %w", err)
	}
	defer closeRoot(root)
	file, err := root.Open(filePath)
	if err != nil {
		return model.ErrNotFound
	}
	defer closeFile(file)
	info, err := file.Stat()
	if err != nil {
		return fmt.Errorf("stat Provider resource: %w", err)
	}
	if !info.Mode().IsRegular() {
		return model.ErrNotFound
	}
	if strings.HasPrefix(filepath.Base(name), ".") || !s.Runtime.AssetAllowed(provider.ProviderID, name) {
		return model.ErrNotFound
	}
	s.serveProviderAsset(w, r, providerAssetFile{
		name:        name,
		sourcePath:  filepath.Join(rootPath, filepath.FromSlash(filePath)),
		digest:      s.Runtime.AssetDigest(provider.ProviderID, name, development),
		development: development,
		file:        file,
		info:        info,
	})
	return nil
}

func (s *Server) providerAssetPath(provider runtimeclient.Provider, name string) (string, bool, error) {
	if !storage.SafeRelative(name) {
		return "", false, model.ErrInvalid
	}
	if !strings.HasPrefix(name, "dev/") {
		return name, false, nil
	}
	parts := strings.SplitN(name, "/", 3)
	if len(parts) != 3 || parts[1] != provider.ModuleSHA256 || len(s.Runtime.Overrides[provider.ProviderID]) == 0 {
		return "", true, model.ErrNotFound
	}
	if !storage.SafeRelative(parts[2]) {
		return "", true, model.ErrInvalid
	}
	return parts[2], true, nil
}

func providerAssetCacheControl(name string, size int64, development bool) string {
	// Core binaries have a digest-keyed Content I/O cache; HTTP owns small static loaders and presentation assets.
	if !development && size <= 8*1024*1024 {
		switch filepath.Ext(name) {
		case ".js", ".mjs", ".json", ".css", ".html", ".svg", ".png", ".jpg", ".woff", ".woff2", ".ttf", ".otf", ".ico":
			return "private, max-age=31536000, immutable, no-transform"
		}
	}
	return "private, no-store, no-transform"
}

func (s *Server) isolationAsset(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	name := r.PathValue("asset")
	if name != "shell.html" && name != "service-worker.js" {
		return model.ErrNotFound
	}
	if !model.UUID(r.PathValue("runId")) {
		return model.ErrInvalid
	}
	w.Header().Set("Cross-Origin-Embedder-Policy", "require-corp")
	w.Header().Set("Cross-Origin-Resource-Policy", "cross-origin")
	w.Header().Set("Content-Security-Policy",
		"default-src 'none'; script-src 'unsafe-inline' 'self'; worker-src 'self'; "+
			"connect-src 'self'; frame-ancestors "+s.Origin)
	mediaType := "text/html; charset=utf-8"
	if name == "service-worker.js" {
		w.Header().Set("Service-Worker-Allowed", "/run/"+r.PathValue("runId")+"/")
		mediaType = "text/javascript; charset=utf-8"
	}
	return serveCompressedStaticFile(w, r, filepath.Join(s.WebRoot, "public/runtime-isolation", name), mediaType)
}

func serveCompressedStaticFile(w http.ResponseWriter, r *http.Request, path, mediaType string) error {
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return model.ErrNotFound
	}
	if err != nil {
		return fmt.Errorf("read static resource: %w", err)
	}
	sum := sha256.Sum256(raw)
	digest := hex.EncodeToString(sum[:])
	encoding := negotiateProviderEncoding(r.Header.Values("Accept-Encoding"))
	payload := raw
	encoded := ""
	if len(raw) >= minCompressedJSONBytes && encoding != "" {
		compressed, gotEncoding, compErr := compressPayload(raw, encoding)
		if compErr == nil && gotEncoding != "" && len(compressed) < len(raw) {
			payload = compressed
			encoded = gotEncoding
		}
	}
	etag := providerAssetETag(digest, encoded)
	w.Header().Set("Cache-Control", "private, max-age=300, must-revalidate")
	w.Header().Set("Vary", "Accept-Encoding")
	w.Header().Set("ETag", etag)
	if ifNoneMatchMatches(r.Header.Values("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return nil
	}
	w.Header().Set("Content-Type", mediaType)
	if encoded != "" {
		w.Header().Set("Content-Encoding", encoded)
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
	if r.Method == http.MethodHead {
		w.WriteHeader(http.StatusOK)
		return nil
	}
	if _, err := w.Write(payload); err != nil {
		return fmt.Errorf("write static resource: %w", err)
	}
	return nil
}

func closeFile(file io.Closer) {
	if err := file.Close(); err != nil {
		slog.Error("close HTTP resource", "error", err)
	}
}

func closeRoot(root *os.Root) {
	if err := root.Close(); err != nil {
		slog.Error("close resource root", "error", err)
	}
}
