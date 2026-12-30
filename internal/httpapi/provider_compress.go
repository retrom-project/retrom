package httpapi

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"retrom/internal/providersync"
)

type providerAssetFile struct {
	name        string
	sourcePath  string
	digest      string
	development bool
	file        *os.File
	info        os.FileInfo
}

func (s *Server) providerCompressedStore() *providersync.CompressedStore {
	s.compressedOnce.Do(func() {
		if s.Runtime == nil {
			return
		}
		if root := s.Runtime.CompressedAssetRoot(); root != "" {
			s.compressed = providersync.NewCompressedStore(root)
		}
	})
	return s.compressed
}

func (s *Server) serveProviderAsset(w http.ResponseWriter, r *http.Request, asset providerAssetFile) {
	w.Header().Set("Cache-Control", providerAssetCacheControl(asset.name, asset.info.Size(), asset.development))
	compressible := providersync.CompressibleAsset(asset.name, asset.info.Size())
	if compressible {
		w.Header().Set("Vary", "Accept-Encoding")
	}
	if compressible && len(r.Header.Values("Range")) == 0 && r.Header.Get("If-Match") == "" {
		if encoding := negotiateProviderEncoding(r.Header.Values("Accept-Encoding")); encoding != "" {
			if s.serveCompressedProviderAsset(w, r, asset, encoding) {
				return
			}
		}
	}
	if etag := providerAssetETag(asset.digest, ""); etag != "" {
		w.Header().Set("ETag", etag)
	}
	http.ServeContent(w, r, asset.name, asset.info.ModTime(), asset.file)
}

func (s *Server) serveCompressedProviderAsset(
	w http.ResponseWriter, r *http.Request, asset providerAssetFile, encoding string,
) bool {
	store := s.providerCompressedStore()
	if store == nil || asset.digest == "" {
		return false
	}
	compressedPath, ok, err := store.Ensure(
		context.WithoutCancel(r.Context()), encoding, asset.digest, asset.sourcePath, asset.info.Size(),
	)
	if err != nil {
		slog.Warn("compress Provider asset", "asset", asset.name, "encoding", encoding, "error", err)
		return false
	}
	if !ok {
		return false
	}
	compressedFile, err := os.Open(compressedPath)
	if err != nil {
		slog.Warn("open compressed Provider asset", "asset", asset.name, "encoding", encoding, "error", err)
		return false
	}
	defer closeFile(compressedFile)
	info, err := compressedFile.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	w.Header().Set("Content-Type", providerContentType(asset.name, asset.file))
	w.Header().Set("Content-Encoding", encoding)
	w.Header().Set("ETag", providerAssetETag(asset.digest, encoding))
	writer := &compressedLengthWriter{ResponseWriter: w, size: info.Size()}
	http.ServeContent(writer, r, asset.name, asset.info.ModTime(), compressedFile)
	return true
}

// compressedLengthWriter restores exact wire Content-Length on HTTP 200 GET/HEAD
// responses for precompressed seekable files, which net/http.ServeContent skips
// whenever Content-Encoding is pre-populated, while leaving 304/412 responses untouched.
type compressedLengthWriter struct {
	http.ResponseWriter
	size        int64
	wroteHeader bool
}

func (w *compressedLengthWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

func (w *compressedLengthWriter) WriteHeader(code int) {
	if !w.wroteHeader {
		w.wroteHeader = true
		switch code {
		case http.StatusOK:
			if w.Header().Get("Content-Length") == "" {
				w.Header().Set("Content-Length", strconv.FormatInt(w.size, 10))
			}
		case http.StatusPreconditionFailed:
			w.Header().Del("Content-Encoding")
			w.Header().Del("Content-Type")
		}
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *compressedLengthWriter) Write(p []byte) (int, error) {
	if !w.wroteHeader {
		w.WriteHeader(http.StatusOK)
	}
	n, err := w.ResponseWriter.Write(p)
	if err != nil {
		return n, fmt.Errorf("write compressed response: %w", err)
	}
	return n, nil
}

func (w *compressedLengthWriter) ReadFrom(src io.Reader) (int64, error) {
	if !w.wroteHeader {
		w.WriteHeader(http.StatusOK)
	}
	n, err := io.Copy(w.ResponseWriter, src)
	if err != nil {
		return n, fmt.Errorf("stream compressed response: %w", err)
	}
	return n, nil
}

func providerContentType(name string, file *os.File) string {
	if mediaType := mime.TypeByExtension(filepath.Ext(name)); mediaType != "" {
		return mediaType
	}
	var head [512]byte
	n, err := file.ReadAt(head[:], 0)
	if err != nil && !errors.Is(err, io.EOF) {
		return "application/octet-stream"
	}
	return http.DetectContentType(head[:n])
}

func providerAssetETag(digest, encoding string) string {
	if digest == "" {
		return ""
	}
	if encoding == "" {
		return "\"sha256-" + digest + "\""
	}
	return "\"sha256-" + digest + "-" + encoding + "\""
}

// negotiateProviderEncoding parses RFC 9110 Accept-Encoding values and returns
// "br", "gzip", or "" (identity). It requires explicit br/gzip support rather
// than inferring compression support from "*".
func negotiateProviderEncoding(headers []string) string {
	var brQ, gzipQ float64
	var brForbidden, gzipForbidden bool
	for _, header := range headers {
		for item := range strings.SplitSeq(header, ",") {
			coding, q, ok := parseEncodingDirective(item)
			if !ok {
				continue
			}
			switch coding {
			case providersync.EncodingBrotli:
				if q == 0 {
					brForbidden = true
				} else if q > brQ {
					brQ = q
				}
			case providersync.EncodingGzip:
				if q == 0 {
					gzipForbidden = true
				} else if q > gzipQ {
					gzipQ = q
				}
			}
		}
	}
	if brForbidden {
		brQ = 0
	}
	if gzipForbidden {
		gzipQ = 0
	}
	if brQ == 0 && gzipQ == 0 {
		return ""
	}
	if gzipQ > brQ {
		return providersync.EncodingGzip
	}
	return providersync.EncodingBrotli
}

func parseEncodingDirective(raw string) (string, float64, bool) {
	parts := strings.Split(raw, ";")
	coding := strings.ToLower(strings.TrimSpace(parts[0]))
	if coding != providersync.EncodingBrotli && coding != providersync.EncodingGzip {
		return "", 0, false
	}
	q := 1.0
	for _, param := range parts[1:] {
		key, value, hasValue := strings.Cut(param, "=")
		if !hasValue {
			return "", 0, false
		}
		if strings.ToLower(strings.TrimSpace(key)) != "q" {
			continue
		}
		parsed, ok := parseQValue(strings.TrimSpace(value))
		if !ok {
			return "", 0, false
		}
		q = parsed
	}
	return coding, q, true
}

func parseQValue(raw string) (float64, bool) {
	if raw == "" || len(raw) > 5 || (raw[0] != '0' && raw[0] != '1') {
		return 0, false
	}
	if len(raw) == 1 {
		return float64(raw[0] - '0'), true
	}
	if raw[1] != '.' {
		return 0, false
	}
	for i := 2; i < len(raw); i++ {
		if raw[i] < '0' || raw[i] > '9' || (raw[0] == '1' && raw[i] != '0') {
			return 0, false
		}
	}
	value, err := strconv.ParseFloat(raw, 64)
	return value, err == nil
}
