package model

import "time"

const (
	AppLogCatalogBackup  = "backup"
	AppLogCatalogSearch  = "search"
	AppLogCatalogScan    = "scan"
	AppLogCatalogBIOS    = "bios"
	AppLogCatalogCleanup = "cleanup"
	AppLogCatalogSystem  = "system"

	AppLogLevelError = "error"
	AppLogLevelWarn  = "warn"
	AppLogLevelInfo  = "info"

	MaxAppLogsWindow            = 2000
	DefaultAppLogSummaryMinutes = 60
	MaxAppLogSummaryMinutes     = 7 * 24 * 60
	DefaultAppLogRetention      = 7 * 24 * time.Hour
	DefaultAppLogDedupWindow    = 10 * time.Minute
	DefaultAppLogMaxRows        = 10000

	MaxAppLogSummaryLen     = 240
	MaxAppLogDetailLen      = 4096
	MaxAppLogTargetKeyLen   = 512
	MaxAppLogEventCodeLen   = 64
	MaxAppLogFingerprintLen = 128
)

// AppLogEntry represents one persisted operational error/warning log row in app_log_tab.
type AppLogEntry struct {
	ID            int64  `json:"id"`
	Catalog       string `json:"catalog"`
	Level         string `json:"level"`
	EventCode     string `json:"eventCode"`
	Summary       string `json:"summary"`
	Detail        string `json:"detail"`
	TargetKey     string `json:"targetKey"`
	RepeatCount   int64  `json:"repeatCount"`
	FirstSeenAtMs int64  `json:"firstSeenAtMs"`
	LastSeenAtMs  int64  `json:"lastSeenAtMs"`
}

// AppLogRecordInput carries one structured operational event to persist into app_log_tab.
type AppLogRecordInput struct {
	Catalog     string
	Level       string
	EventCode   string
	Summary     string
	Detail      string
	TargetKey   string
	Fingerprint string
}

// AppLogQuery defines filter and pagination criteria for admin log listing.
type AppLogQuery struct {
	Catalog string
	Level   string
	Search  string
	Limit   int
	Offset  int
}

// AppLogPage is a bounded paginated slice of app_log_tab rows.
type AppLogPage struct {
	Total     int64         `json:"total"`
	Limit     int           `json:"limit"`
	Offset    int           `json:"offset"`
	Truncated bool          `json:"truncated"`
	Items     []AppLogEntry `json:"items"`
}

// AppLogCatalogSummary reports recent error and warning counts for one catalog.
type AppLogCatalogSummary struct {
	Catalog    string `json:"catalog"`
	ErrorCount int64  `json:"errorCount"`
	WarnCount  int64  `json:"warnCount"`
	LatestAtMs int64  `json:"latestAtMs"`
}

// AppLogSummaryResponse reports recent abnormal log counts grouped by catalog over a sliding window.
type AppLogSummaryResponse struct {
	WindowMinutes int                    `json:"windowMinutes"`
	Items         []AppLogCatalogSummary `json:"items"`
}

func ValidAppLogCatalog(catalog string) bool {
	return OneOf(catalog,
		AppLogCatalogBackup,
		AppLogCatalogSearch,
		AppLogCatalogScan,
		AppLogCatalogBIOS,
		AppLogCatalogCleanup,
		AppLogCatalogSystem,
	)
}

func ValidAppLogLevel(level string) bool {
	return OneOf(level, AppLogLevelError, AppLogLevelWarn, AppLogLevelInfo)
}
