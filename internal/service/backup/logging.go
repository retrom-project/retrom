package backup

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"retrom/internal/format/backupcrypto"
	"retrom/internal/model"
)

// AppLogRecorder persists operational backup events into app_log_tab.
type AppLogRecorder interface {
	Record(ctx context.Context, input model.AppLogRecordInput)
}

func (m *Manager) recordAppLog(ctx context.Context, level, eventCode, targetKey,
	summary, detail, fingerprint string,
) {
	if m == nil || m.Logs == nil {
		return
	}
	m.Logs.Record(ctx, model.AppLogRecordInput{
		Catalog:     model.AppLogCatalogBackup,
		Level:       level,
		EventCode:   eventCode,
		Summary:     summary,
		Detail:      detail,
		TargetKey:   targetKey,
		Fingerprint: fingerprint,
	})
}

func (m *Manager) recordBackupErrorLog(ctx context.Context, level, eventCode, headline, targetKey string, err error) {
	if m == nil || m.Logs == nil || err == nil {
		return
	}
	reason, category := classifyBackupError(err)
	summary := headline
	if reason != "" {
		summary = headline + "：" + reason
	}
	fp := eventCode + "|" + targetKey + "|" + category
	m.recordAppLog(ctx, level, eventCode, targetKey, summary, err.Error(), fp)
}

var backupErrorRules = []struct {
	needles  []string
	reason   string
	category string
}{
	{[]string{"connection refused"}, "无法连接 S3 远端存储（连接被拒绝）", "conn_refused"},
	{[]string{"no such host", "server misbehaving"}, "无法解析 S3 远端域名", "dns_error"},
	{[]string{"timeout", "deadline exceeded"}, "S3 远端请求超时", "timeout"},
	{
		[]string{"accessdenied", "statuscode: 403", "signaturedoesnotmatch", "invalidaccesskeyid"},
		"S3 鉴权或访问权限被拒绝", "auth_denied",
	},
	{[]string{"nosuchbucket", "statuscode: 404"}, "S3 存储桶或远端对象不存在", "not_found"},
	{[]string{"no space left"}, "本地磁盘空间不足", "disk_full"},
}

func classifyBackupError(err error) (string, string) {
	if err == nil {
		return "", "none"
	}
	if errors.Is(err, backupcrypto.ErrKeyMismatch) {
		return "主加密密钥与对象不匹配", "key_mismatch"
	}
	if errors.Is(err, ErrGCAborted) {
		return "存在无法校验的远端快照，已中止 GC", "gc_aborted"
	}
	lower := strings.ToLower(err.Error())
	for _, rule := range backupErrorRules {
		if containsAnySubstring(lower, rule.needles) {
			return rule.reason, rule.category
		}
	}
	return firstErrorLine(err.Error()), "other"
}

func containsAnySubstring(text string, needles []string) bool {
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

func formatTaskIssuesForLog(failures, warnings []model.BackupTaskIssue) string {
	lines := make([]string, 0, min(len(failures)+len(warnings), 20))
	for _, issue := range failures {
		if len(lines) >= 15 {
			break
		}
		lines = append(lines, fmt.Sprintf("[失败][%s] %s (%s): %s",
			issue.Category, issue.DisplayName, issue.Reason, issue.Detail))
	}
	for _, issue := range warnings {
		if len(lines) >= 20 {
			break
		}
		lines = append(lines, fmt.Sprintf("[告警][%s] %s (%s): %s",
			issue.Category, issue.DisplayName, issue.Reason, issue.Detail))
	}
	return strings.Join(lines, "\n")
}
