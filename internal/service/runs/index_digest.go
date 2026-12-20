package runs

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strconv"
	"strings"

	"retrom/internal/model"
)

// treeBlobID derives a deterministic per-run blob ID for a file inside an
// indexed tree resource. Any change to role, ordinal, path, content digest, or
// size produces a new ID while identical files keep a stable ID across runs.
func treeBlobID(role string, ordinal int, file Blob) string {
	h := sha256.New()
	_, _ = h.Write([]byte("retrom-tree-blob-v1\x00"))
	_, _ = h.Write([]byte(role))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(strconv.Itoa(ordinal)))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(file.LogicalPath))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(file.SHA256))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(strconv.FormatInt(file.SizeBytes, 10)))
	sum := h.Sum(nil)
	return hex.EncodeToString(sum[:16])
}

// treeIndexID derives a content-addressed 64-hex index ID covering every file's
// logical path, size, content hash, media type, filename, and deterministic blob ID.
// Any file addition, deletion, rename, edit, or media-type change yields a new ID.
func treeIndexID(role string, ordinal int, files []Blob) string {
	h := sha256.New()
	_, _ = h.Write([]byte("retrom-tree-index-v1\x00"))
	_, _ = h.Write([]byte(role))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(strconv.Itoa(ordinal)))
	_, _ = h.Write([]byte{0})
	for _, file := range files {
		_, _ = h.Write([]byte(file.LogicalPath))
		_, _ = h.Write([]byte{0})
		_, _ = h.Write([]byte(strconv.FormatInt(file.SizeBytes, 10)))
		_, _ = h.Write([]byte{0})
		_, _ = h.Write([]byte(file.SHA256))
		_, _ = h.Write([]byte{0})
		_, _ = h.Write([]byte(file.MediaType))
		_, _ = h.Write([]byte{0})
		_, _ = h.Write([]byte(file.Filename))
		_, _ = h.Write([]byte{0})
		_, _ = h.Write([]byte(file.ID))
		_, _ = h.Write([]byte{'\n'})
	}
	return hex.EncodeToString(h.Sum(nil))
}

// projectIndexDigest verifies the runtime's projected immutable path/size/hash
// facts; contentDigest continues to identify the complete imported game.
func projectIndexDigest(files []Blob) (string, error) {
	entries := make([][]any, 0, len(files))
	for _, file := range files {
		if file.SizeBytes < 0 || file.SizeBytes > 9007199254740991 || len(file.SHA256) != 64 {
			return "", model.ErrInvalid
		}
		if _, err := hex.DecodeString(file.SHA256); err != nil || strings.ToLower(file.SHA256) != file.SHA256 {
			return "", model.ErrInvalid
		}
		entries = append(entries, []any{file.LogicalPath, file.SizeBytes, file.SHA256})
	}
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(entries); err != nil {
		return "", model.ErrInvalid
	}
	// Canonical JSON strings carry these Unicode separators literally; Go's
	// encoder quotes them for JavaScript embedding even with HTML escaping off.
	replacer := strings.NewReplacer(`\u2028`, "\u2028", `\u2029`, "\u2029")
	canonical := replacer.Replace(strings.TrimSuffix(buffer.String(), "\n"))
	digest := sha256.Sum256([]byte(canonical))
	return hex.EncodeToString(digest[:]), nil
}
