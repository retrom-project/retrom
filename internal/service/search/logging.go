package search

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"

	"retrom/internal/embedclient"
	"retrom/internal/model"
)

const (
	eventCodeEmbeddingBatchFailed      = "embedding_batch_failed"
	eventCodeEmbeddingItemFailed       = "embedding_item_failed"
	eventCodeEmbeddingContextShrunk    = "embedding_context_shrunk"
	eventCodeEmbeddingClientInitFailed = "embedding_client_init_failed"
	eventCodeEmbeddingPersistFailed    = "embedding_persist_failed"
	eventCodeEmbeddingStatesLoadFailed = "embedding_states_load_failed"
	eventCodeEmbeddingOrphanCleanup    = "embedding_orphan_cleanup_failed"
	eventCodeEmbeddingSnapshotRefresh  = "embedding_snapshot_refresh_failed"
	eventCodeEmbeddingMarkFailedError  = "embedding_mark_failed_error"

	maxLoggedBatchGameIDs = 10
)

var (
	bearerSecretPattern = regexp.MustCompile(`(?i)\bbearer\s+[^\s"',;)\]]+`)
	secretParamPattern  = regexp.MustCompile(
		`(?i)\b(api[_-]?key|access[_-]?token|secret|token|authorization)=([^\s&"',;)\]]+)`,
	)
	urlUserInfoPattern = regexp.MustCompile(`(https?://)([^:@/\s]+):([^@/\s]+)@`)
)

var embeddingErrorRules = []struct {
	needles  []string
	reason   string
	category string
}{
	{
		[]string{"http 401", "http 403", "unauthorized", "forbidden", "invalid api key", "authentication"},
		"Embedding 接口鉴权或访问权限被拒绝", "auth_denied",
	},
	{
		[]string{"http 429", "rate limit", "too many requests", "quota"},
		"Embedding 接口触发限流或额度不足", "rate_limited",
	},
	{
		[]string{"http 404", "model not found", "not found"},
		"Embedding 接口路径或模型不存在", "not_found",
	},
	{
		[]string{"http 500", "http 502", "http 503", "http 504", "bad gateway", "service unavailable"},
		"Embedding 服务端异常或暂不可用", "upstream_5xx",
	},
	{[]string{"connection refused"}, "无法连接 Embedding 服务（连接被拒绝）", "conn_refused"},
	{[]string{"no such host", "server misbehaving"}, "无法解析 Embedding 服务域名", "dns_error"},
	{[]string{"timeout", "deadline exceeded"}, "Embedding 请求超时", "timeout"},
	{[]string{"x509", "certificate", "tls"}, "Embedding 服务 TLS 证书校验失败", "tls_error"},
}

func (m *Manager) recordSearchLog(ctx context.Context, input model.AppLogRecordInput) {
	if m == nil || m.Logs == nil {
		return
	}
	input.Catalog = model.AppLogCatalogSearch
	m.Logs.Record(ctx, input)
}

func (m *Manager) lookupGameTitle(gameID string) string {
	if m == nil || gameID == "" {
		return ""
	}
	snap := m.snapshot.Load()
	if snap == nil {
		return ""
	}
	entry, _, ok := snap.entryByID(gameID)
	if !ok {
		return ""
	}
	return strings.TrimSpace(entry.Title)
}

func (m *Manager) recordBatchEmbedFailure(
	ctx context.Context,
	cfg model.EmbeddingProviderConfig,
	batch []embedclient.BatchItem,
	cause error,
) {
	if m == nil || m.Logs == nil || cause == nil || len(batch) == 0 {
		return
	}
	if len(batch) == 1 {
		item := batch[0]
		m.recordSearchLog(ctx, buildSingleEmbedFailureLog(cfg, item, m.lookupGameTitle(item.ID), cause))
		return
	}
	m.recordSearchLog(ctx, buildBatchEmbedFailureLog(cfg, batch, cause))
}

func (m *Manager) recordShrinkWarning(
	ctx context.Context,
	gameID, modelName string,
	configuredRunes, usedRunes int,
) {
	if m == nil || m.Logs == nil {
		return
	}
	m.recordSearchLog(ctx, buildShrinkWarningLog(
		gameID, m.lookupGameTitle(gameID), modelName, configuredRunes, usedRunes,
	))
}

func (m *Manager) recordWorkerError(
	ctx context.Context,
	level, eventCode, headline, targetKey string,
	cfg model.EmbeddingProviderConfig,
	extraDetail string,
	cause error,
) {
	if m == nil || m.Logs == nil || cause == nil {
		return
	}
	m.recordSearchLog(ctx, buildWorkerErrorLog(level, eventCode, headline, targetKey, cfg, extraDetail, cause))
}

func buildSingleEmbedFailureLog(
	cfg model.EmbeddingProviderConfig,
	item embedclient.BatchItem,
	title string,
	cause error,
) model.AppLogRecordInput {
	sanitizedErr := sanitizeEmbeddingError(cause.Error(), cfg.APIKey)
	reason, category := classifyEmbeddingError(cause, sanitizedErr)
	modelName := strings.TrimSpace(cfg.Model)
	label := title
	if label == "" {
		label = item.ID
	}
	summary := fmt.Sprintf("游戏向量构建失败（%s）：%s", label, reason)

	fp := eventCodeEmbeddingItemFailed + "|" + modelName + "|" + category
	if category == "context_length" {
		fp = eventCodeEmbeddingItemFailed + "|" + modelName + "|" + item.ID + "|" + category
	}

	var detail strings.Builder
	fmt.Fprintf(&detail, "gameId=%s", item.ID)
	if title != "" {
		fmt.Fprintf(&detail, " title=%s", title)
	}
	fmt.Fprintf(&detail, " model=%s runes=%d", modelName, item.Runes)
	if safeURL := sanitizeBaseURL(cfg.BaseURL); safeURL != "" {
		fmt.Fprintf(&detail, " baseUrl=%s", safeURL)
	}
	fmt.Fprintf(&detail, "\nerror=%s", sanitizedErr)

	return model.AppLogRecordInput{
		Catalog:     model.AppLogCatalogSearch,
		Level:       model.AppLogLevelError,
		EventCode:   eventCodeEmbeddingItemFailed,
		Summary:     summary,
		Detail:      detail.String(),
		TargetKey:   item.ID,
		Fingerprint: fp,
	}
}

func buildBatchEmbedFailureLog(
	cfg model.EmbeddingProviderConfig,
	batch []embedclient.BatchItem,
	cause error,
) model.AppLogRecordInput {
	sanitizedErr := sanitizeEmbeddingError(cause.Error(), cfg.APIKey)
	reason, category := classifyEmbeddingError(cause, sanitizedErr)
	modelName := strings.TrimSpace(cfg.Model)
	summary := fmt.Sprintf("批量向量构建失败（%d 款游戏）：%s", len(batch), reason)

	sampleCount := min(len(batch), maxLoggedBatchGameIDs)
	ids := make([]string, sampleCount)
	for i := range sampleCount {
		ids[i] = batch[i].ID
	}
	gameIDsText := strings.Join(ids, ",")
	if len(batch) > sampleCount {
		gameIDsText += fmt.Sprintf(" (+%d)", len(batch)-sampleCount)
	}

	var detail strings.Builder
	fmt.Fprintf(&detail, "model=%s batchSize=%d", modelName, len(batch))
	if safeURL := sanitizeBaseURL(cfg.BaseURL); safeURL != "" {
		fmt.Fprintf(&detail, " baseUrl=%s", safeURL)
	}
	fmt.Fprintf(&detail, " gameIds=%s\nerror=%s", gameIDsText, sanitizedErr)

	return model.AppLogRecordInput{
		Catalog:     model.AppLogCatalogSearch,
		Level:       model.AppLogLevelError,
		EventCode:   eventCodeEmbeddingBatchFailed,
		Summary:     summary,
		Detail:      detail.String(),
		TargetKey:   fmt.Sprintf("%s (+%d)", batch[0].ID, len(batch)-1),
		Fingerprint: eventCodeEmbeddingBatchFailed + "|" + modelName + "|" + category,
	}
}

func buildShrinkWarningLog(
	gameID, title, modelName string,
	configuredRunes, usedRunes int,
) model.AppLogRecordInput {
	trimmedModel := strings.TrimSpace(modelName)
	label := title
	if label == "" {
		label = gameID
	}
	summary := fmt.Sprintf(
		"游戏向量文本超出模型上下文上限（%s），已自动裁剪至 %d 字符（建议调小 maxInputRunes）",
		label, usedRunes,
	)
	var detail strings.Builder
	fmt.Fprintf(&detail, "gameId=%s", gameID)
	if title != "" {
		fmt.Fprintf(&detail, " title=%s", title)
	}
	fmt.Fprintf(&detail, " model=%s configuredMaxInputRunes=%d shrunkRunes=%d",
		trimmedModel, configuredRunes, usedRunes)

	return model.AppLogRecordInput{
		Catalog:     model.AppLogCatalogSearch,
		Level:       model.AppLogLevelWarn,
		EventCode:   eventCodeEmbeddingContextShrunk,
		Summary:     summary,
		Detail:      detail.String(),
		TargetKey:   gameID,
		Fingerprint: eventCodeEmbeddingContextShrunk + "|" + trimmedModel,
	}
}

func buildWorkerErrorLog(
	level, eventCode, headline, targetKey string,
	cfg model.EmbeddingProviderConfig,
	extraDetail string,
	cause error,
) model.AppLogRecordInput {
	sanitizedErr := sanitizeEmbeddingError(cause.Error(), cfg.APIKey)
	reason, category := classifyEmbeddingError(cause, sanitizedErr)
	summary := headline
	if reason != "" {
		summary = headline + "：" + reason
	}
	modelName := strings.TrimSpace(cfg.Model)
	fpParts := []string{eventCode}
	if modelName != "" {
		fpParts = append(fpParts, modelName)
	}
	fpParts = append(fpParts, category)

	var detail strings.Builder
	if modelName != "" {
		fmt.Fprintf(&detail, "model=%s", modelName)
	}
	if safeURL := sanitizeBaseURL(cfg.BaseURL); safeURL != "" {
		if detail.Len() > 0 {
			detail.WriteByte(' ')
		}
		fmt.Fprintf(&detail, "baseUrl=%s", safeURL)
	}
	if trimmedExtra := strings.TrimSpace(extraDetail); trimmedExtra != "" {
		if detail.Len() > 0 {
			detail.WriteByte(' ')
		}
		detail.WriteString(trimmedExtra)
	}
	if detail.Len() > 0 {
		detail.WriteByte('\n')
	}
	fmt.Fprintf(&detail, "error=%s", sanitizedErr)

	return model.AppLogRecordInput{
		Catalog:     model.AppLogCatalogSearch,
		Level:       level,
		EventCode:   eventCode,
		Summary:     summary,
		Detail:      detail.String(),
		TargetKey:   targetKey,
		Fingerprint: strings.Join(fpParts, "|"),
	}
}

func classifyEmbeddingError(err error, sanitizedText string) (string, string) {
	if err == nil {
		return "", "none"
	}
	if reason, category, matched := classifySentinelEmbeddingError(err); matched {
		return reason, category
	}
	lower := strings.ToLower(sanitizedText)
	for _, rule := range embeddingErrorRules {
		if containsAnyNeedle(lower, rule.needles) {
			return rule.reason, rule.category
		}
	}
	return firstErrorLine(sanitizedText), "other"
}

func classifySentinelEmbeddingError(err error) (string, string, bool) {
	switch {
	case errors.Is(err, embedclient.ErrContextLengthExceeded):
		return "输入文本超出模型上下文长度限制", "context_length", true
	case errors.Is(err, embedclient.ErrDimensionMismatch):
		return "返回向量维度与配置不一致", "dimension_mismatch", true
	case errors.Is(err, embedclient.ErrNonFiniteVector):
		return "返回向量包含无效数值（NaN/Inf）", "invalid_vector", true
	case errors.Is(err, embedclient.ErrZeroNormVector):
		return "返回零向量，无法归一化", "zero_vector", true
	case errors.Is(err, embedclient.ErrInvalidResponse):
		return "Embedding 接口响应格式无效", "invalid_response", true
	case errors.Is(err, embedclient.ErrInvalidConfig):
		return "Embedding 客户端配置无效", "invalid_config", true
	default:
		return "", "", false
	}
}

func sanitizeEmbeddingError(raw, apiKey string) string {
	out := strings.TrimSpace(raw)
	if out == "" {
		return ""
	}
	if secret := strings.TrimSpace(apiKey); secret != "" {
		out = strings.ReplaceAll(out, secret, "[REDACTED]")
	}
	out = bearerSecretPattern.ReplaceAllString(out, "Bearer [REDACTED]")
	out = secretParamPattern.ReplaceAllString(out, "$1=[REDACTED]")
	out = urlUserInfoPattern.ReplaceAllString(out, "$1[REDACTED]@")
	return out
}

func sanitizeBaseURL(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Host == "" {
		return ""
	}
	parsed.User = nil
	parsed.RawQuery = ""
	parsed.Fragment = ""
	return parsed.String()
}

func containsAnyNeedle(text string, needles []string) bool {
	for _, needle := range needles {
		if strings.Contains(text, needle) {
			return true
		}
	}
	return false
}

func firstErrorLine(text string) string {
	trimmed := strings.TrimSpace(text)
	if idx := strings.IndexAny(trimmed, "\r\n"); idx >= 0 {
		trimmed = strings.TrimSpace(trimmed[:idx])
	}
	runes := []rune(trimmed)
	if len(runes) > 120 {
		return string(runes[:120]) + "…"
	}
	return trimmed
}
