// Package searchnorm provides pure-Go text normalization, Traditional-to-Simplified
// Chinese conversion, CJK pinyin extraction, query tokenization, and embedding document
// construction for Retrom hybrid search.
package searchnorm

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

const (
	// MaxQueryTokens is the maximum number of deduplicated query tokens returned by Tokenize.
	MaxQueryTokens = 8

	// DefaultMaxEmbeddingRunes is the default rune budget for BuildEmbeddingDocument.
	DefaultMaxEmbeddingRunes = 1400

	// DefaultMaxLexicalDescRunes is the memory bound for normalized lexical descriptions.
	DefaultMaxLexicalDescRunes = 4096

	embeddingDocVersionPrefix = "v1\n"
	sentenceSnapTailPercent   = 15
)

var hackIntentKeywords = [...]string{
	"hack",
	"改版",
	"修改",
	"无敌",
	"无限",
	"简化",
	"加强",
	"作弊",
	"全人物",
}

// EmbeddingInput holds the structured metadata fields used to build a game's embedding text.
type EmbeddingInput struct {
	Title         string
	DirectoryName string
	PlatformID    string
	Genre         string
	Tags          []string
	Developer     string
	Publisher     string
	ReleaseYear   *int64
	Players       string
	Description   string
}

// Normalize applies Unicode NFKC normalization, lowercasing, built-in Traditional-to-Simplified
// Chinese mapping, and whitespace collapsing.
func Normalize(s string) string {
	if s == "" {
		return ""
	}
	folded := strings.ToLower(norm.NFKC.String(s))
	trad := loadTradToSimp()

	var b strings.Builder
	b.Grow(len(folded))
	pendingSpace := false
	for _, r := range folded {
		if unicode.IsSpace(r) {
			if b.Len() > 0 {
				pendingSpace = true
			}
			continue
		}
		if pendingSpace {
			b.WriteByte(' ')
			pendingSpace = false
		}
		if simp, ok := trad[r]; ok {
			r = simp
		}
		b.WriteRune(r)
	}
	return b.String()
}

// TitlePinyin returns the spaceless lowercase full pinyin and initials for Latin+Han titles.
// ASCII letters and digits are preserved cleanly in both outputs while punctuation and spaces
// are omitted.
func TitlePinyin(s string) (string, string) {
	normalized := Normalize(s)
	if normalized == "" {
		return "", ""
	}
	var full strings.Builder
	var initials strings.Builder
	full.Grow(len(normalized) * 2)
	initials.Grow(len(normalized))

	for _, r := range normalized {
		switch {
		case r >= cjkStart && r <= cjkEnd:
			if py := hanPinyin(r); py != "" {
				full.WriteString(py)
				initials.WriteByte(py[0])
			}
		case isASCIIAlphaNum(r):
			full.WriteRune(r)
			initials.WriteRune(r)
		case unicode.Is(unicode.Latin, r):
			appendFoldedLatin(&full, &initials, r)
		}
	}
	return full.String(), initials.String()
}

func isASCIIAlphaNum(r rune) bool {
	return (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9')
}

func appendFoldedLatin(full, initials *strings.Builder, r rune) {
	for _, base := range norm.NFD.String(string(r)) {
		if isASCIIAlphaNum(base) {
			full.WriteRune(base)
			initials.WriteRune(base)
		}
	}
}

// Tokenize normalizes q, splits on whitespace, deduplicates preserving first-appearance order,
// and caps the result at MaxQueryTokens (8).
func Tokenize(q string) []string {
	normalized := Normalize(q)
	if normalized == "" {
		return []string{}
	}
	fields := strings.Fields(normalized)
	limit := len(fields)
	if limit > MaxQueryTokens {
		limit = MaxQueryTokens
	}
	tokens := make([]string, 0, limit)
	seen := make(map[string]struct{}, limit)
	for _, field := range fields {
		if _, exists := seen[field]; exists {
			continue
		}
		seen[field] = struct{}{}
		tokens = append(tokens, field)
		if len(tokens) == MaxQueryTokens {
			break
		}
	}
	return tokens
}

// HasHackIntent reports whether any query token indicates user intent for hack/mod variants.
func HasHackIntent(tokens []string) bool {
	for _, token := range tokens {
		normalized := Normalize(token)
		if normalized == "" {
			continue
		}
		for _, keyword := range hackIntentKeywords {
			if strings.Contains(normalized, keyword) {
				return true
			}
		}
	}
	return false
}

// TruncateRunes returns at most maxRunes Unicode runes from s without splitting UTF-8 sequences.
func TruncateRunes(s string, maxRunes int) string {
	if maxRunes <= 0 || s == "" {
		return ""
	}
	if len(s) <= maxRunes {
		return s
	}
	count := 0
	for idx := range s {
		if count == maxRunes {
			return s[:idx]
		}
		count++
	}
	return s
}

// BuildEmbeddingDocument formats doc using the structured template, truncating only the
// description to fit maxInputRunes (snapping back within the trailing 15% window to a newline
// or sentence terminator when available), and returns the rendered text and lowercase SHA-256
// hex source hash over "v1\n" + text.
func BuildEmbeddingDocument(doc EmbeddingInput, maxInputRunes int) (string, string) {
	if maxInputRunes <= 0 {
		maxInputRunes = DefaultMaxEmbeddingRunes
	}
	header := strings.Join(buildEmbeddingHeaderLines(doc), "\n")
	text := appendDescriptionToHeader(header, strings.TrimSpace(doc.Description), maxInputRunes)
	if utf8.RuneCountInString(text) > maxInputRunes {
		text = strings.TrimSpace(TruncateRunes(text, maxInputRunes))
	}

	sum := sha256.Sum256([]byte(embeddingDocVersionPrefix + text))
	return text, hex.EncodeToString(sum[:])
}

func appendDescriptionToHeader(header, desc string, maxInputRunes int) string {
	if desc == "" {
		return header
	}
	descPrefix := "简介："
	if header != "" {
		descPrefix = "\n简介："
	}
	remaining := maxInputRunes - utf8.RuneCountInString(header) - utf8.RuneCountInString(descPrefix)
	if remaining <= 0 {
		return header
	}
	trimmed := truncateWithSentenceSnap(desc, remaining)
	if trimmed == "" {
		return header
	}
	return header + descPrefix + trimmed
}

func buildEmbeddingHeaderLines(doc EmbeddingInput) []string {
	lines := make([]string, 0, 5)
	if title := strings.TrimSpace(doc.Title); title != "" {
		lines = append(lines, "标题："+title)
	}
	if platform := formatPlatformLine(doc.DirectoryName, doc.PlatformID); platform != "" {
		lines = append(lines, platform)
	}
	if genre := strings.TrimSpace(doc.Genre); genre != "" {
		lines = append(lines, "类型："+genre)
	}
	if tags := formatTagsLine(doc.Tags); tags != "" {
		lines = append(lines, tags)
	}
	if meta := formatMetadataLine(doc); meta != "" {
		lines = append(lines, meta)
	}
	return lines
}

func formatPlatformLine(directoryName, platformID string) string {
	dir := strings.TrimSpace(directoryName)
	plat := strings.TrimSpace(platformID)
	switch {
	case dir != "" && plat != "":
		return fmt.Sprintf("平台：%s (%s)", dir, plat)
	case dir != "":
		return "平台：" + dir
	case plat != "":
		return "平台：" + plat
	default:
		return ""
	}
}

func formatTagsLine(rawTags []string) string {
	if len(rawTags) == 0 {
		return ""
	}
	tags := make([]string, 0, len(rawTags))
	seen := make(map[string]struct{}, len(rawTags))
	for _, raw := range rawTags {
		tag := strings.TrimSpace(raw)
		if tag == "" {
			continue
		}
		if _, exists := seen[tag]; exists {
			continue
		}
		seen[tag] = struct{}{}
		tags = append(tags, tag)
	}
	if len(tags) == 0 {
		return ""
	}
	return "标签：" + strings.Join(tags, "、")
}

func formatMetadataLine(doc EmbeddingInput) string {
	parts := make([]string, 0, 4)
	if dev := strings.TrimSpace(doc.Developer); dev != "" {
		parts = append(parts, "开发商："+dev)
	}
	if pub := strings.TrimSpace(doc.Publisher); pub != "" {
		parts = append(parts, "发行商："+pub)
	}
	if doc.ReleaseYear != nil && *doc.ReleaseYear > 0 {
		parts = append(parts, fmt.Sprintf("年份：%d", *doc.ReleaseYear))
	}
	if players := strings.TrimSpace(doc.Players); players != "" {
		parts = append(parts, "人数："+players)
	}
	if len(parts) == 0 {
		return ""
	}
	return strings.Join(parts, "｜")
}

func truncateWithSentenceSnap(s string, maxRunes int) string {
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return strings.TrimSpace(s)
	}
	cut := runes[:maxRunes]
	tailWindow := (maxRunes * sentenceSnapTailPercent) / 100
	windowStart := maxRunes - tailWindow
	if snapped, ok := snapAtTailBoundary(cut, windowStart); ok {
		return snapped
	}
	return strings.TrimSpace(string(cut))
}

func snapAtTailBoundary(cut []rune, windowStart int) (string, bool) {
	if windowStart <= 0 || windowStart >= len(cut) {
		return "", false
	}
	for i := len(cut) - 1; i >= windowStart; i-- {
		var candidate []rune
		switch {
		case cut[i] == '\n':
			candidate = cut[:i]
		case isSentenceTerminator(cut[i]):
			candidate = cut[:i+1]
		default:
			continue
		}
		if snapped := strings.TrimSpace(string(candidate)); snapped != "" {
			return snapped, true
		}
	}
	return "", false
}

func isSentenceTerminator(r rune) bool {
	switch r {
	case '。', '！', '？', '.', '!', '?':
		return true
	default:
		return false
	}
}
