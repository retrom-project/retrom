package runs

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"

	"retrom/internal/model"
)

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
