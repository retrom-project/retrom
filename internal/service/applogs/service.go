package applogs

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"retrom/internal/model"
	"retrom/internal/persistence"
)

const recordWriteTimeout = 5 * time.Second

// Service records and queries persisted operational logs stored in app_log_tab.
type Service struct {
	Repository  *persistence.Repository
	Now         func() time.Time
	DedupWindow time.Duration
}

func (s *Service) now() time.Time {
	if s != nil && s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func (s *Service) dedupWindowMs() int64 {
	if s != nil && s.DedupWindow > 0 {
		return s.DedupWindow.Milliseconds()
	}
	return model.DefaultAppLogDedupWindow.Milliseconds()
}

// Record persists one operational event on a best-effort basis without failing the caller.
func (s *Service) Record(ctx context.Context, input model.AppLogRecordInput) {
	if s == nil || s.Repository == nil {
		return
	}
	if strings.TrimSpace(input.Catalog) == "" {
		input.Catalog = model.AppLogCatalogSystem
	}
	if strings.TrimSpace(input.Level) == "" {
		input.Level = model.AppLogLevelError
	}
	writeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), recordWriteTimeout)
	defer cancel()
	if _, err := s.Repository.RecordAppLog(writeCtx, input, s.now().UnixMilli(), s.dedupWindowMs()); err != nil {
		slog.Warn("persist app log failed",
			"catalog", input.Catalog, "eventCode", input.EventCode, "error", err)
	}
}

// List returns a paginated admin slice of app_log_tab matching optional filters.
func (s *Service) List(ctx context.Context, q model.AppLogQuery) (model.AppLogPage, error) {
	if s == nil || s.Repository == nil {
		return model.AppLogPage{Limit: q.Limit, Offset: q.Offset, Items: []model.AppLogEntry{}}, nil
	}
	if q.Limit < 1 || q.Limit > 100 || q.Offset < 0 || q.Offset >= model.MaxAppLogsWindow {
		return model.AppLogPage{}, model.ErrInvalid
	}
	if q.Catalog != "" && !model.ValidAppLogCatalog(q.Catalog) {
		return model.AppLogPage{}, model.ErrInvalid
	}
	if q.Level != "" && !model.ValidAppLogLevel(q.Level) {
		return model.AppLogPage{}, model.ErrInvalid
	}
	page, err := s.Repository.ListAppLogs(ctx, q)
	if err != nil {
		return model.AppLogPage{}, fmt.Errorf("list app logs: %w", err)
	}
	return page, nil
}

// RecentSummary returns error and warning log counts grouped by catalog over the trailing window.
func (s *Service) RecentSummary(ctx context.Context, windowMinutes int) (model.AppLogSummaryResponse, error) {
	if windowMinutes == 0 {
		windowMinutes = model.DefaultAppLogSummaryMinutes
	}
	if windowMinutes < 1 || windowMinutes > model.MaxAppLogSummaryMinutes {
		return model.AppLogSummaryResponse{}, model.ErrInvalid
	}
	if s == nil || s.Repository == nil {
		return model.AppLogSummaryResponse{
			WindowMinutes: windowMinutes,
			Items:         []model.AppLogCatalogSummary{},
		}, nil
	}
	sinceMs := s.now().Add(-time.Duration(windowMinutes) * time.Minute).UnixMilli()
	items, err := s.Repository.SummarizeRecentAppLogs(ctx, sinceMs)
	if err != nil {
		return model.AppLogSummaryResponse{}, fmt.Errorf("summarize recent app logs: %w", err)
	}
	return model.AppLogSummaryResponse{
		WindowMinutes: windowMinutes,
		Items:         items,
	}, nil
}
