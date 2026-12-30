//go:build integration

package persistence_test

import (
	"errors"
	"strings"
	"testing"
	"time"

	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/testsupport"
)

func TestAppLogsRecordDedupFilterSummaryAndExpire(t *testing.T) {
	repo := testsupport.Database(t)
	assertSchemaPolicy(t, repo)

	baseNow := int64(1800000000000)
	dedupMs := model.DefaultAppLogDedupWindow.Milliseconds()

	assertAppLogValidation(t, repo, baseNow, dedupMs)
	firstID := assertAppLogDedupBehavior(t, repo, baseNow, dedupMs)
	assertAppLogListAndSummary(t, repo, baseNow, firstID)
	assertAppLogExpirationAndCap(t, repo, baseNow)
}

func assertAppLogValidation(t *testing.T, repo *persistence.Repository, nowMs, dedupMs int64) {
	t.Helper()
	ctx := t.Context()
	if _, err := repo.RecordAppLog(ctx, model.AppLogRecordInput{
		Catalog: "unknown", Level: model.AppLogLevelError, Summary: "bad",
	}, nowMs, dedupMs); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("expected ErrInvalid for unknown catalog, got %v", err)
	}
	if _, err := repo.RecordAppLog(ctx, model.AppLogRecordInput{
		Catalog: model.AppLogCatalogBackup, Level: "fatal", Summary: "bad",
	}, nowMs, dedupMs); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("expected ErrInvalid for unknown level, got %v", err)
	}
	if _, err := repo.RecordAppLog(ctx, model.AppLogRecordInput{
		Catalog: model.AppLogCatalogBackup, Level: model.AppLogLevelError, Summary: "   ",
	}, nowMs, dedupMs); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("expected ErrInvalid for empty summary, got %v", err)
	}
}

func assertAppLogDedupBehavior(t *testing.T, repo *persistence.Repository, baseNow, dedupMs int64) int64 {
	t.Helper()
	ctx := t.Context()
	id1, err := repo.RecordAppLog(ctx, model.AppLogRecordInput{
		Catalog:     model.AppLogCatalogBackup,
		Level:       model.AppLogLevelError,
		EventCode:   "auto_snapshot_failed",
		Summary:     "自动快照巡检失败：无法连接 S3 远端存储",
		Detail:      "dial tcp 127.0.0.1:19455: connect: connection refused",
		TargetKey:   "",
		Fingerprint: "auto_snapshot_failed||conn_refused",
	}, baseNow, dedupMs)
	if err != nil || id1 <= 0 {
		t.Fatalf("first RecordAppLog failed: id=%d err=%v", id1, err)
	}
	// Within 10-minute dedup window: must collapse into same row and increment repeat_count.
	id2, err := repo.RecordAppLog(ctx, model.AppLogRecordInput{
		Catalog:     model.AppLogCatalogBackup,
		Level:       model.AppLogLevelError,
		EventCode:   "auto_snapshot_failed",
		Summary:     "自动快照巡检失败：无法连接 S3 远端存储",
		Detail:      "dial tcp 127.0.0.1:19455: connect: connection refused (attempt 2)",
		Fingerprint: "auto_snapshot_failed||conn_refused",
	}, baseNow+2*time.Minute.Milliseconds(), dedupMs)
	if err != nil || id2 != id1 {
		t.Fatalf("expected dedup reuse id=%d, got id=%d err=%v", id1, id2, err)
	}
	// Outside 10-minute dedup window: must create a fresh row.
	id3, err := repo.RecordAppLog(ctx, model.AppLogRecordInput{
		Catalog:     model.AppLogCatalogBackup,
		Level:       model.AppLogLevelError,
		EventCode:   "auto_snapshot_failed",
		Summary:     "自动快照巡检失败：无法连接 S3 远端存储",
		Detail:      "outside dedup window",
		Fingerprint: "auto_snapshot_failed||conn_refused",
	}, baseNow+15*time.Minute.Milliseconds(), dedupMs)
	if err != nil || id3 == id1 {
		t.Fatalf("expected new row outside dedup window, got id=%d prev=%d err=%v", id3, id1, err)
	}
	return id1
}

func assertAppLogListAndSummary(t *testing.T, repo *persistence.Repository, baseNow, dedupID int64) {
	t.Helper()
	seedAdditionalAppLogs(t, repo, baseNow)
	assertFilteredAppLogs(t, repo, dedupID)
	assertRecentAppLogSummary(t, repo, baseNow)
}

func seedAdditionalAppLogs(t *testing.T, repo *persistence.Repository, baseNow int64) {
	t.Helper()
	ctx := t.Context()
	entries := []struct {
		in    model.AppLogRecordInput
		nowMs int64
	}{
		{
			in: model.AppLogRecordInput{
				Catalog:   model.AppLogCatalogScan,
				Level:     model.AppLogLevelWarn,
				EventCode: "scan_partial",
				Summary:   strings.Repeat("汉", 300),
				Detail:    "contains 100% literal percent_underscore",
				TargetKey: "roms/demo_100%",
			},
			nowMs: baseNow + 10*time.Minute.Milliseconds(),
		},
		{
			in: model.AppLogRecordInput{
				Catalog:   model.AppLogCatalogBackup,
				Level:     model.AppLogLevelInfo,
				EventCode: "backup_info",
				Summary:   "informational event",
			},
			nowMs: baseNow + 12*time.Minute.Milliseconds(),
		},
		{
			in: model.AppLogRecordInput{
				Catalog:   model.AppLogCatalogBIOS,
				Level:     model.AppLogLevelError,
				EventCode: "bios_old",
				Summary:   "old bios error",
			},
			nowMs: baseNow - 2*time.Hour.Milliseconds(),
		},
	}
	for _, entry := range entries {
		if _, err := repo.RecordAppLog(ctx, entry.in, entry.nowMs, 0); err != nil {
			t.Fatal(err)
		}
	}
}

func assertFilteredAppLogs(t *testing.T, repo *persistence.Repository, dedupID int64) {
	t.Helper()
	ctx := t.Context()
	backupPage, err := repo.ListAppLogs(ctx, model.AppLogQuery{
		Catalog: model.AppLogCatalogBackup, Level: model.AppLogLevelError, Limit: 10, Offset: 0,
	})
	if err != nil || backupPage.Total != 2 || len(backupPage.Items) != 2 {
		t.Fatalf("unexpected backup error page: %+v err=%v", backupPage, err)
	}
	if backupPage.Items[1].ID != dedupID || backupPage.Items[1].RepeatCount != 2 {
		t.Fatalf("expected collapsed row id=%d repeat=2, got %+v", dedupID, backupPage.Items[1])
	}
	scanPage, err := repo.ListAppLogs(ctx, model.AppLogQuery{
		Catalog: model.AppLogCatalogScan, Search: "100%", Limit: 10, Offset: 0,
	})
	if err != nil || scanPage.Total != 1 || len([]rune(scanPage.Items[0].Summary)) != model.MaxAppLogSummaryLen {
		t.Fatalf("unexpected scan page: %+v err=%v", scanPage, err)
	}
}

func assertRecentAppLogSummary(t *testing.T, repo *persistence.Repository, baseNow int64) {
	t.Helper()
	sinceMs := baseNow + 20*time.Minute.Milliseconds() - time.Hour.Milliseconds()
	summary, err := repo.SummarizeRecentAppLogs(t.Context(), sinceMs)
	if err != nil || len(summary) != 2 {
		t.Fatalf("unexpected recent summary: %+v err=%v", summary, err)
	}
	if summary[0].Catalog != model.AppLogCatalogBackup || summary[0].ErrorCount != 2 || summary[0].WarnCount != 0 {
		t.Fatalf("unexpected backup summary: %+v", summary[0])
	}
	if summary[1].Catalog != model.AppLogCatalogScan || summary[1].ErrorCount != 0 || summary[1].WarnCount != 1 {
		t.Fatalf("unexpected scan summary: %+v", summary[1])
	}
}

func assertAppLogExpirationAndCap(t *testing.T, repo *persistence.Repository, baseNow int64) {
	t.Helper()
	ctx := t.Context()
	// Insert an 8-day-old row.
	if _, err := repo.RecordAppLog(ctx, model.AppLogRecordInput{
		Catalog:   model.AppLogCatalogSystem,
		Level:     model.AppLogLevelError,
		EventCode: "expired_err",
		Summary:   "expired eight days ago",
	}, baseNow-8*24*time.Hour.Milliseconds(), 0); err != nil {
		t.Fatal(err)
	}
	cutoff := baseNow - model.DefaultAppLogRetention.Milliseconds()
	deleted, err := repo.ExpireAppLogs(ctx, cutoff, 3)
	if err != nil || deleted < 2 {
		t.Fatalf("expected expired + cap trim deletions >=2, got deleted=%d err=%v", deleted, err)
	}
	remaining, err := repo.ListAppLogs(ctx, model.AppLogQuery{Limit: 20, Offset: 0})
	if err != nil || remaining.Total != 3 {
		t.Fatalf("expected maxRows=3 remaining after trim, got %+v err=%v", remaining, err)
	}
}
