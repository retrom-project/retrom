package persistence

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"retrom/internal/model"
)

const appLogExpireBatchLimit = 500

// RecordAppLog persists one operational log entry into app_log_tab.
// When dedupWindowMs > 0 and an existing row with the same (catalog, fingerprint) was seen within
// the dedup window, its repeat_count is incremented and last_seen_at_ms/detail are refreshed in place.
func (r *Repository) RecordAppLog(ctx context.Context, input model.AppLogRecordInput,
	nowMs, dedupWindowMs int64,
) (int64, error) {
	norm, err := normalizeAppLogInput(input)
	if err != nil {
		return 0, err
	}
	var rowID int64
	err = r.Transaction(ctx, func(tx *Repository) error {
		if dedupWindowMs > 0 {
			existingID, updated, dedupErr := tx.tryBumpDedupAppLog(ctx, norm, nowMs, dedupWindowMs)
			if dedupErr != nil || updated {
				rowID = existingID
				return dedupErr
			}
		}
		insertErr := tx.db.QueryRow(ctx, `INSERT INTO app_log_tab (
 catalog,level,event_code,summary,detail,target_key,fingerprint,repeat_count,first_seen_at_ms,last_seen_at_ms
) VALUES ($1,$2,$3,$4,$5,$6,$7,1,$8,$8) RETURNING id`,
			norm.Catalog, norm.Level, norm.EventCode, norm.Summary, norm.Detail,
			norm.TargetKey, norm.Fingerprint, nowMs).Scan(&rowID)
		return failure("insert app log", insertErr)
	})
	if err != nil {
		return 0, err
	}
	return rowID, nil
}

func (r *Repository) tryBumpDedupAppLog(ctx context.Context, norm model.AppLogRecordInput,
	nowMs, dedupWindowMs int64,
) (int64, bool, error) {
	existingID, found, findErr := r.findRecentAppLogForDedup(
		ctx, norm.Catalog, norm.Fingerprint, nowMs-dedupWindowMs,
	)
	if findErr != nil || !found {
		return 0, false, findErr
	}
	if updErr := r.Execute(ctx, `UPDATE app_log_tab
 SET repeat_count=repeat_count+1,last_seen_at_ms=$2,summary=$3,detail=$4,level=$5
 WHERE id=$1`, existingID, nowMs, norm.Summary, norm.Detail, norm.Level); updErr != nil {
		return 0, false, updErr
	}
	return existingID, true, nil
}

func (r *Repository) findRecentAppLogForDedup(ctx context.Context, catalog, fingerprint string,
	sinceMs int64,
) (int64, bool, error) {
	var id int64
	err := r.db.QueryRow(ctx, `SELECT id FROM app_log_tab
 WHERE catalog=$1 AND fingerprint=$2 AND last_seen_at_ms>=$3
 ORDER BY last_seen_at_ms DESC,id DESC LIMIT 1 FOR UPDATE`,
		catalog, fingerprint, sinceMs).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, failure("lookup dedup app log", err)
	}
	return id, true, nil
}

// ListAppLogs returns a paginated slice of app_log_tab bounded to the newest 2,000 rows.
func (r *Repository) ListAppLogs(ctx context.Context, q model.AppLogQuery) (model.AppLogPage, error) {
	page := model.AppLogPage{Offset: q.Offset, Limit: q.Limit, Items: []model.AppLogEntry{}}
	if q.Offset < 0 || q.Offset >= model.MaxAppLogsWindow || q.Limit < 1 || q.Limit > 100 {
		return page, model.ErrInvalid
	}
	if q.Catalog != "" && !model.ValidAppLogCatalog(q.Catalog) {
		return page, model.ErrInvalid
	}
	if q.Level != "" && !model.ValidAppLogLevel(q.Level) {
		return page, model.ErrInvalid
	}
	whereSQL, args := buildAppLogsWhere(q)
	countSQL := fmt.Sprintf("SELECT count(*) FROM (SELECT 1 FROM app_log_tab%s LIMIT %d) bounded",
		whereSQL, model.MaxAppLogsWindow+1)
	boundedCount, err := r.Count(ctx, countSQL, args...)
	if err != nil {
		return page, err
	}
	if boundedCount > model.MaxAppLogsWindow {
		page.Total = model.MaxAppLogsWindow
		page.Truncated = true
	} else {
		page.Total = boundedCount
	}
	effectiveLimit := min(q.Limit, model.MaxAppLogsWindow-q.Offset)
	limitIdx := len(args) + 1
	offsetIdx := len(args) + 2
	query := fmt.Sprintf(`SELECT id,catalog,level,event_code,summary,detail,target_key,
 repeat_count,first_seen_at_ms,last_seen_at_ms
 FROM app_log_tab%s ORDER BY last_seen_at_ms DESC,id DESC LIMIT $%d OFFSET $%d`,
		whereSQL, limitIdx, offsetIdx)
	rows, err := r.db.Query(ctx, query, append(args, effectiveLimit, q.Offset)...)
	if err != nil {
		return page, failure("list app logs", err)
	}
	defer rows.Close()
	items, err := scanAppLogEntries(rows)
	if err != nil {
		return page, err
	}
	page.Items = items
	return page, nil
}

// SummarizeRecentAppLogs aggregates error and warning log counts per catalog since sinceMs.
func (r *Repository) SummarizeRecentAppLogs(ctx context.Context, sinceMs int64,
) ([]model.AppLogCatalogSummary, error) {
	rows, err := r.db.Query(ctx, `SELECT catalog,
 COALESCE(sum(CASE WHEN level='error' THEN 1 ELSE 0 END), 0),
 COALESCE(sum(CASE WHEN level='warn' THEN 1 ELSE 0 END), 0),
 COALESCE(max(last_seen_at_ms), 0)
 FROM app_log_tab
 WHERE level IN ('error','warn') AND last_seen_at_ms>=$1
 GROUP BY catalog
 ORDER BY max(last_seen_at_ms) DESC,catalog`, sinceMs)
	if err != nil {
		return nil, failure("summarize recent app logs", err)
	}
	defer rows.Close()
	items := make([]model.AppLogCatalogSummary, 0)
	for rows.Next() {
		var item model.AppLogCatalogSummary
		if err = rows.Scan(&item.Catalog, &item.ErrorCount, &item.WarnCount, &item.LatestAtMs); err != nil {
			return nil, failure("scan app log summary", err)
		}
		items = append(items, item)
	}
	return items, failure("iterate app log summary", rows.Err())
}

// ExpireAppLogs removes expired rows older than beforeMs and trims excess oldest rows beyond maxRows
// in bounded batches so periodic cleanup never holds long locks.
func (r *Repository) ExpireAppLogs(ctx context.Context, beforeMs int64, maxRows int) (int64, error) {
	tag, err := r.db.Exec(ctx, `DELETE FROM app_log_tab WHERE id IN (
 SELECT id FROM app_log_tab WHERE last_seen_at_ms<$1
 ORDER BY last_seen_at_ms,id LIMIT $2)`, beforeMs, appLogExpireBatchLimit)
	if err != nil {
		return 0, failure("expire aged app logs", err)
	}
	deleted := tag.RowsAffected()
	if maxRows > 0 {
		capTag, capErr := r.db.Exec(ctx, `DELETE FROM app_log_tab WHERE id IN (
 SELECT id FROM app_log_tab ORDER BY last_seen_at_ms DESC,id DESC OFFSET $1 LIMIT $2)`,
			maxRows, appLogExpireBatchLimit)
		if capErr != nil {
			return deleted, failure("trim excess app logs", capErr)
		}
		deleted += capTag.RowsAffected()
	}
	return deleted, nil
}

func buildAppLogsWhere(q model.AppLogQuery) (string, []any) {
	clauses := make([]string, 0, 3)
	args := make([]any, 0, 3)
	if q.Catalog != "" {
		args = append(args, q.Catalog)
		clauses = append(clauses, fmt.Sprintf("catalog=$%d", len(args)))
	}
	if q.Level != "" {
		args = append(args, q.Level)
		clauses = append(clauses, fmt.Sprintf("level=$%d", len(args)))
	}
	if search := escapeLike(strings.TrimSpace(q.Search)); search != "" {
		args = append(args, "%"+search+"%")
		idx := len(args)
		clauses = append(clauses, fmt.Sprintf(
			"(summary ILIKE $%d ESCAPE '\\' OR detail ILIKE $%d ESCAPE '\\' "+
				"OR target_key ILIKE $%d ESCAPE '\\' OR event_code ILIKE $%d ESCAPE '\\')",
			idx, idx, idx, idx))
	}
	if len(clauses) == 0 {
		return "", args
	}
	return " WHERE " + strings.Join(clauses, " AND "), args
}

func scanAppLogEntries(rows pgx.Rows) ([]model.AppLogEntry, error) {
	items := make([]model.AppLogEntry, 0)
	for rows.Next() {
		var item model.AppLogEntry
		if err := rows.Scan(
			&item.ID, &item.Catalog, &item.Level, &item.EventCode, &item.Summary, &item.Detail,
			&item.TargetKey, &item.RepeatCount, &item.FirstSeenAtMs, &item.LastSeenAtMs,
		); err != nil {
			return nil, failure("scan app log entry", err)
		}
		items = append(items, item)
	}
	return items, failure("iterate app log entries", rows.Err())
}

func normalizeAppLogInput(input model.AppLogRecordInput) (model.AppLogRecordInput, error) {
	catalog := strings.TrimSpace(input.Catalog)
	if !model.ValidAppLogCatalog(catalog) {
		return model.AppLogRecordInput{}, fmt.Errorf("invalid app log catalog %q: %w", catalog, model.ErrInvalid)
	}
	level := strings.TrimSpace(input.Level)
	if !model.ValidAppLogLevel(level) {
		return model.AppLogRecordInput{}, fmt.Errorf("invalid app log level %q: %w", level, model.ErrInvalid)
	}
	summary := truncateRunes(strings.TrimSpace(input.Summary), model.MaxAppLogSummaryLen)
	if summary == "" {
		return model.AppLogRecordInput{}, fmt.Errorf("empty app log summary: %w", model.ErrInvalid)
	}
	eventCode := truncateRunes(strings.TrimSpace(input.EventCode), model.MaxAppLogEventCodeLen)
	detail := truncateRunes(strings.TrimSpace(input.Detail), model.MaxAppLogDetailLen)
	targetKey := truncateRunes(strings.TrimSpace(input.TargetKey), model.MaxAppLogTargetKeyLen)
	fp := strings.TrimSpace(input.Fingerprint)
	if fp == "" {
		sum := sha256.Sum256([]byte(catalog + "|" + level + "|" + eventCode + "|" + targetKey + "|" + summary))
		fp = hex.EncodeToString(sum[:16])
	} else if utf8.RuneCountInString(fp) > model.MaxAppLogFingerprintLen {
		sum := sha256.Sum256([]byte(fp))
		fp = hex.EncodeToString(sum[:16])
	}
	return model.AppLogRecordInput{
		Catalog:     catalog,
		Level:       level,
		EventCode:   eventCode,
		Summary:     summary,
		Detail:      detail,
		TargetKey:   targetKey,
		Fingerprint: fp,
	}, nil
}

func truncateRunes(value string, limit int) string {
	if limit <= 0 || value == "" {
		return ""
	}
	if utf8.RuneCountInString(value) <= limit {
		return value
	}
	runes := []rune(value)
	return string(runes[:limit])
}
