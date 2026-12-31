package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"retrom/internal/model"
	"retrom/internal/providersync"
)

type cachedJSONPayload struct {
	raw    []byte
	digest string
	brotli []byte
	gzip   []byte
	err    error
}

func newCachedJSONPayload(value any) *cachedJSONPayload {
	raw, err := json.Marshal(value)
	if err != nil {
		return &cachedJSONPayload{err: fmt.Errorf("encode catalog response: %w", err)}
	}
	sum := sha256.Sum256(raw)
	payload := &cachedJSONPayload{
		raw:    raw,
		digest: hex.EncodeToString(sum[:]),
	}
	if len(raw) >= minCompressedJSONBytes {
		if br, enc, brErr := compressPayload(raw, providersync.EncodingBrotli); brErr == nil &&
			enc != "" && len(br) < len(raw) {
			payload.brotli = br
		}
		if gz, enc, gzErr := compressPayload(raw, providersync.EncodingGzip); gzErr == nil &&
			enc != "" && len(gz) < len(raw) {
			payload.gzip = gz
		}
	}
	return payload
}

func (c *cachedJSONPayload) serve(w http.ResponseWriter, r *http.Request, cacheControl string) error {
	if c.err != nil {
		return c.err
	}
	encoding := negotiateProviderEncoding(r.Header.Values("Accept-Encoding"))
	body := c.raw
	encoded := ""
	switch encoding {
	case providersync.EncodingBrotli:
		if len(c.brotli) > 0 {
			body = c.brotli
			encoded = providersync.EncodingBrotli
		}
	case providersync.EncodingGzip:
		if len(c.gzip) > 0 {
			body = c.gzip
			encoded = providersync.EncodingGzip
		}
	}
	etag := providerAssetETag(c.digest, encoded)
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Set("Vary", "Accept-Encoding")
	w.Header().Set("ETag", etag)
	if ifNoneMatchMatches(r.Header.Values("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return nil
	}
	w.Header().Set("Content-Type", "application/json")
	if encoded != "" {
		w.Header().Set("Content-Encoding", encoded)
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	if r.Method == http.MethodHead {
		w.WriteHeader(http.StatusOK)
		return nil
	}
	if _, err := w.Write(body); err != nil {
		return fmt.Errorf("write cached JSON response: %w", err)
	}
	return nil
}

func ifNoneMatchMatches(headers []string, etag string) bool {
	if etag == "" || len(headers) == 0 {
		return false
	}
	target := strings.TrimPrefix(etag, "W/")
	for _, header := range headers {
		for item := range strings.SplitSeq(header, ",") {
			candidate := strings.TrimSpace(item)
			if candidate == "*" || strings.TrimPrefix(candidate, "W/") == target {
				return true
			}
		}
	}
	return false
}

func (s *Server) ensureCatalogCaches() {
	s.catalogCacheOnce.Do(func() {
		s.fullCatalogCache = newCachedJSONPayload(s.Runtime.Catalog)
		s.summaryCatalogCache = newCachedJSONPayload(s.Runtime.CatalogSummary())
	})
}

func (s *Server) catalog(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	s.ensureCatalogCaches()
	return s.fullCatalogCache.serve(w, r, "private, max-age=3600, must-revalidate")
}

func (s *Server) catalogSummary(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	s.ensureCatalogCaches()
	return s.summaryCatalogCache.serve(w, r, "private, max-age=3600, must-revalidate")
}

func (s *Server) providerModules(w http.ResponseWriter, r *http.Request, _ model.Principal) error {
	return respond(w, r, model.List[model.RuntimeProviderModule]{Items: s.Runtime.ProviderModules()})
}

func (s *Server) directories(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	admin := strings.Contains(r.URL.Path, "/admin/")
	items, err := s.Directory.List(r.Context(), admin, admin || p.User.AllowNSFW)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, model.List[model.Directory]{Items: items})
}

func (s *Server) writeDirectory(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input model.DirectoryInput
	if err := decode(r, &input); err != nil {
		return err
	}
	item, err := s.Directory.Write(r.Context(), p, r.PathValue("directoryId"), input)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, item)
}

func (s *Server) deleteDirectory(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	version, err := versionBody(r)
	if err != nil {
		return err
	}
	return noContent(w, s.Directory.Delete(r.Context(), p, r.PathValue("directoryId"), version))
}

func (s *Server) tags(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	q, err := query(r)
	if err != nil {
		return err
	}
	q.IncludeNSFW = strings.Contains(r.URL.Path, "/admin/") || p.User.AllowNSFW
	items, err := s.Tags.List(r.Context(), q)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, items)
}

func (s *Server) writeTag(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input struct {
		Name    string `json:"name"`
		NSFW    *bool  `json:"nsfw"`
		Version int64  `json:"version"`
	}
	if err := decode(r, &input); err != nil {
		return err
	}
	item, err := s.Tags.Write(r.Context(), p, r.PathValue("tagId"), input.Name, input.NSFW, input.Version)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, item)
}

func (s *Server) deleteTag(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	version, err := versionBody(r)
	if err != nil {
		return err
	}
	return noContent(w, s.Tags.Delete(r.Context(), p, r.PathValue("tagId"), version))
}

func versionBody(r *http.Request) (int64, error) {
	var input struct {
		Version int64 `json:"version"`
	}
	if err := decode(r, &input); err != nil {
		return 0, err
	}
	if input.Version < 1 {
		return 0, model.ErrInvalid
	}
	return input.Version, nil
}

func noContent(w http.ResponseWriter, err error) error {
	if err != nil {
		return wrap(err)
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}
