package model

import (
	"encoding/json"
	"time"
)

const (
	BackupEncryptionSchemeV1 = "aes256gcm-stream-v1"
	BackupSnapshotFormatV1   = 1

	BackupStatusPending   = "pending"
	BackupStatusUploading = "uploading"
	BackupStatusSynced    = "synced"
	BackupStatusFailed    = "failed"
	BackupStatusDeleted   = "deleted"

	BackupTaskKindRestore = "restore"

	BackupTaskStateIdle                = "idle"
	BackupTaskStateRunning             = "running"
	BackupTaskStateCompleted           = "completed"
	BackupTaskStateCompletedWithIssues = "completed_with_issues"
	BackupTaskStateFailed              = "failed"
	BackupTaskStateCancelled           = "cancelled"

	BackupSyncStateUnconfigured  = "unconfigured"
	BackupSyncStatePaused        = "paused"
	BackupSyncStateBlockedByTask = "blocked_by_task"
	BackupSyncStateIdle          = "idle"
	BackupSyncStateReconciling   = "reconciling"
	BackupSyncStateUploading     = "uploading"
	BackupSyncStateSnapshotting  = "snapshotting"

	MaxBackupSnapshotUploadBytes int64 = 256 * 1024 * 1024
	MaxBackupObjectsWindow             = 2000
)

// BackupFileRef describes an active durable payload referenced by PostgreSQL.
// SizeBytes is -1 when the table does not record an expected byte length (for example save screenshots).
type BackupFileRef struct {
	Table       string `json:"table"`
	RowID       string `json:"rowId"`
	OwnerID     string `json:"ownerId,omitempty"`
	DisplayName string `json:"displayName,omitempty"`
	Kind        string `json:"kind"`
	StorageKey  string `json:"storageKey"`
	SizeBytes   int64  `json:"sizeBytes"`
	SHA256      string `json:"sha256,omitempty"`
}

// BackupConfig holds the assembled runtime configuration for S3 sidecar backup and restore.
type BackupConfig struct {
	Enabled                    bool
	S3Configured               bool
	SyncEnabled                bool
	PausedAtMs                 *int64
	Endpoint                   string
	Region                     string
	Bucket                     string
	AccessKeyID                string
	SecretAccessKey            string
	Prefix                     string
	ForcePathStyle             bool
	MasterKey                  []byte
	KeyID                      string
	ChunkSizeBytes             int64
	SyncInterval               time.Duration
	Concurrency                int
	UploadRateLimitBytesPerSec int64
	SnapshotIntervalDays       int
	SnapshotKeep               int
	GCGraceDays                int
}

type S3StorageConfigInput struct {
	Endpoint        string `json:"endpoint"`
	Region          string `json:"region"`
	Bucket          string `json:"bucket"`
	Prefix          string `json:"prefix"`
	ForcePathStyle  bool   `json:"forcePathStyle"`
	AccessKeyID     string `json:"accessKeyId"`
	SecretAccessKey string `json:"secretAccessKey"`
	ResetSyncIndex  bool   `json:"resetSyncIndex"`
}

type BackupSettingsInput struct {
	EncryptionKey        string `json:"encryptionKey"`
	ChunkSizeMiB         int    `json:"chunkSizeMiB"`
	SyncIntervalSeconds  int    `json:"syncIntervalSeconds"`
	Concurrency          int    `json:"concurrency"`
	SnapshotIntervalDays int    `json:"snapshotIntervalDays"`
	SnapshotKeep         int    `json:"snapshotKeep"`
	GCGraceDays          int    `json:"gcGraceDays"`
}

type BackupControlInput struct {
	SyncEnabled                *bool  `json:"syncEnabled"`
	UploadRateLimitBytesPerSec *int64 `json:"uploadRateLimitBytesPerSec"`
}

type BackupS3TestResult struct {
	OK            bool   `json:"ok"`
	SnapshotCount int64  `json:"snapshotCount"`
	LatencyMs     int64  `json:"latencyMs"`
	Message       string `json:"message"`
}

type BackupObject struct {
	StorageKey       string `json:"storageKey"`
	SourceTable      string `json:"sourceTable"`
	OwnerID          string `json:"ownerId"`
	DisplayName      string `json:"displayName"`
	PlainSizeBytes   int64  `json:"plainSizeBytes"`
	PlainSHA256      string `json:"plainSha256"`
	ChunkSizeBytes   int64  `json:"chunkSizeBytes"`
	ChunkCount       int64  `json:"chunkCount"`
	UploadedChunks   int64  `json:"uploadedChunks"`
	EncryptionScheme string `json:"encryptionScheme"`
	KeyID            string `json:"keyId"`
	WrappedDEK       []byte `json:"-"`
	RemotePrefix     string `json:"remotePrefix"`
	Status           string `json:"status"`
	AttemptCount     int64  `json:"attemptCount"`
	NextRetryAtMs    int64  `json:"nextRetryAtMs"`
	LastError        string `json:"lastError"`
	SyncedAtMs       *int64 `json:"syncedAtMs"`
	DeletedAtMs      *int64 `json:"deletedAtMs"`
	CreatedAtMs      int64  `json:"createdAtMs"`
	UpdatedAtMs      int64  `json:"updatedAtMs"`
}

type BackupObjectChunk struct {
	StorageKey      string `json:"storageKey"`
	ChunkIndex      int64  `json:"chunkIndex"`
	PlainOffset     int64  `json:"plainOffset"`
	PlainSizeBytes  int64  `json:"plainSizeBytes"`
	PlainSHA256     string `json:"plainSha256"`
	CipherSizeBytes int64  `json:"cipherSizeBytes"`
	CipherSHA256    string `json:"cipherSha256"`
	RemoteKey       string `json:"remoteKey"`
	RemoteETag      string `json:"remoteEtag"`
	CreatedAtMs     int64  `json:"createdAtMs"`
}

type BackupObjectQuery struct {
	Status      string
	SourceTable string
	Search      string
	Limit       int
	Offset      int
}

type BackupObjectPage struct {
	Items     []BackupObject `json:"items"`
	Total     int64          `json:"total"`
	Limit     int            `json:"limit"`
	Offset    int            `json:"offset"`
	Truncated bool           `json:"truncated"`
}

type BackupStatusBucket struct {
	Count int64 `json:"count"`
	Bytes int64 `json:"bytes"`
}

type BackupStatusSummary struct {
	Pending   BackupStatusBucket `json:"pending"`
	Uploading BackupStatusBucket `json:"uploading"`
	Synced    BackupStatusBucket `json:"synced"`
	Failed    BackupStatusBucket `json:"failed"`
	Deleted   BackupStatusBucket `json:"deleted"`
}

type BackupActiveUpload struct {
	StorageKey         string `json:"storageKey"`
	SourceTable        string `json:"sourceTable"`
	OwnerID            string `json:"ownerId"`
	DisplayName        string `json:"displayName"`
	PlainSizeBytes     int64  `json:"plainSizeBytes"`
	UploadedBytes      int64  `json:"uploadedBytes"`
	ChunkIndex         int64  `json:"chunkIndex"`
	ChunkCount         int64  `json:"chunkCount"`
	ChunkUploadedBytes int64  `json:"chunkUploadedBytes"`
	ChunkSizeBytes     int64  `json:"chunkSizeBytes"`
	BytesPerSecond     int64  `json:"bytesPerSecond"`
	StartedAtMs        int64  `json:"startedAtMs"`
}

type BackupSyncStatus struct {
	Enabled               bool   `json:"enabled"`
	PausedAtMs            *int64 `json:"pausedAtMs"`
	State                 string `json:"state"`
	BytesPerSecond        int64  `json:"bytesPerSecond"`
	RemainingBytes        int64  `json:"remainingBytes"`
	ETASeconds            *int64 `json:"etaSeconds"`
	LastCycleStartedAtMs  *int64 `json:"lastCycleStartedAtMs"`
	LastCycleFinishedAtMs *int64 `json:"lastCycleFinishedAtMs"`
	NextScheduledSyncAtMs *int64 `json:"nextScheduledSyncAtMs"`
	SessionUploadedBytes  int64  `json:"sessionUploadedBytes"`
	SessionUploadedFiles  int64  `json:"sessionUploadedFiles"`
}

type BackupSnapshotMeta struct {
	SnapshotID  string `json:"snapshotId"`
	ObjectKey   string `json:"objectKey"`
	CreatedAtMs int64  `json:"createdAtMs"`
	SizeBytes   int64  `json:"sizeBytes"`
}

type BackupTaskIssue struct {
	Category    string `json:"category"`
	ItemID      string `json:"itemId"`
	DisplayName string `json:"displayName"`
	StorageKey  string `json:"storageKey,omitempty"`
	SourceTable string `json:"sourceTable,omitempty"`
	RowID       string `json:"rowId,omitempty"`
	Reason      string `json:"reason"`
	Detail      string `json:"detail"`
}

type BackupTaskState struct {
	Kind           string            `json:"kind"`
	Status         string            `json:"status"`
	StartedAtMs    *int64            `json:"startedAtMs"`
	UpdatedAtMs    *int64            `json:"updatedAtMs"`
	FinishedAtMs   *int64            `json:"finishedAtMs"`
	TotalItems     int64             `json:"totalItems"`
	CompletedItems int64             `json:"completedItems"`
	SkippedItems   int64             `json:"skippedItems"`
	WarningItems   int64             `json:"warningItems"`
	FailedItems    int64             `json:"failedItems"`
	TotalBytes     int64             `json:"totalBytes"`
	ProcessedBytes int64             `json:"processedBytes"`
	BytesPerSecond int64             `json:"bytesPerSecond"`
	CurrentItem    string            `json:"currentItem"`
	CurrentFile    string            `json:"currentFile"`
	CurrentChunk   int64             `json:"currentChunk"`
	TotalChunks    int64             `json:"totalChunks"`
	Warnings       []BackupTaskIssue `json:"warnings"`
	Failures       []BackupTaskIssue `json:"failures"`
	LastError      string            `json:"lastError"`
}

// BackupTaskRecord is the persisted form of BackupTaskState stored in app_kv_tab
// (key "backup.restore_task") so multi-terabyte restore tasks survive backend restarts.
type BackupTaskRecord struct {
	JobID                  string          `json:"jobId"`
	Source                 string          `json:"source"`
	SnapshotID             string          `json:"snapshotId"`
	SnapshotFileKey        string          `json:"snapshotFileKey"`
	AdminUserID            string          `json:"adminUserId"`
	SkipMissingAttachments bool            `json:"skipMissingAttachments"`
	State                  BackupTaskState `json:"state"`
}

type BackupStatusResponse struct {
	Enabled                    bool                 `json:"enabled"`
	S3Configured               bool                 `json:"s3Configured"`
	HasSecretAccessKey         bool                 `json:"hasSecretAccessKey"`
	HasEncryptionKey           bool                 `json:"hasEncryptionKey"`
	Endpoint                   string               `json:"endpoint"`
	Region                     string               `json:"region"`
	Bucket                     string               `json:"bucket"`
	Prefix                     string               `json:"prefix"`
	ForcePathStyle             bool                 `json:"forcePathStyle"`
	AccessKeyID                string               `json:"accessKeyId"`
	KeyID                      string               `json:"keyId"`
	ChunkSizeBytes             int64                `json:"chunkSizeBytes"`
	SyncIntervalSeconds        int64                `json:"syncIntervalSeconds"`
	Concurrency                int                  `json:"concurrency"`
	UploadRateLimitBytesPerSec int64                `json:"uploadRateLimitBytesPerSec"`
	SnapshotIntervalDays       int                  `json:"snapshotIntervalDays"`
	SnapshotKeep               int                  `json:"snapshotKeep"`
	GCGraceDays                int                  `json:"gcGraceDays"`
	Summary                    BackupStatusSummary  `json:"summary"`
	Sync                       BackupSyncStatus     `json:"sync"`
	ActiveUploads              []BackupActiveUpload `json:"activeUploads"`
	LatestSnapshot             *BackupSnapshotMeta  `json:"latestSnapshot"`
	LastSyncError              string               `json:"lastSyncError"`
	Task                       BackupTaskState      `json:"task"`
}

type BackupRestorePreview struct {
	Source              string         `json:"source"`
	SnapshotID          string         `json:"snapshotId"`
	UploadToken         string         `json:"uploadToken,omitempty"`
	CreatedAtMs         int64          `json:"createdAtMs"`
	KeyID               string         `json:"keyId"`
	KeyMatches          bool           `json:"keyMatches"`
	Counts              SnapshotCounts `json:"counts"`
	ExistingDirectories int64          `json:"existingDirectories"`
	ExistingTags        int64          `json:"existingTags"`
	ExistingBIOS        int64          `json:"existingBios"`
	ExistingGames       int64          `json:"existingGames"`
	RequiredBytes       int64          `json:"requiredBytes"`
	AvailableBytes      int64          `json:"availableBytes"`
	SufficientDiskSpace bool           `json:"sufficientDiskSpace"`
}

type BackupGCResult struct {
	DryRun             bool  `json:"dryRun"`
	InspectedSnapshots int64 `json:"inspectedSnapshots"`
	ProtectedObjects   int64 `json:"protectedObjects"`
	CandidateObjects   int64 `json:"candidateObjects"`
	DeletedObjects     int64 `json:"deletedObjects"`
	DeletedChunks      int64 `json:"deletedChunks"`
	ReclaimedBytes     int64 `json:"reclaimedBytes"`
}

// Snapshot NDJSON line structures.

type SnapshotCounts struct {
	Directories int64 `json:"directories"`
	Tags        int64 `json:"tags"`
	BIOS        int64 `json:"bios"`
	Games       int64 `json:"games"`
	Files       int64 `json:"files"`
	TotalBytes  int64 `json:"totalBytes"`
}

type SnapshotHeader struct {
	Type               string         `json:"type"`
	FormatVersion      int            `json:"formatVersion"`
	SnapshotID         string         `json:"snapshotId"`
	CreatedAtMs        int64          `json:"createdAtMs"`
	KeyID              string         `json:"keyId"`
	LibraryFingerprint string         `json:"libraryFingerprint"`
	Counts             SnapshotCounts `json:"counts"`
}

type SnapshotDirectory struct {
	ID            string   `json:"id"`
	PlatformID    string   `json:"platformId"`
	Name          string   `json:"name"`
	Slug          string   `json:"slug"`
	Description   string   `json:"description"`
	DefaultCoreID string   `json:"defaultCoreId"`
	Enabled       bool     `json:"enabled"`
	Version       int64    `json:"version"`
	CreatedAtMs   int64    `json:"createdAtMs"`
	UpdatedAtMs   int64    `json:"updatedAtMs"`
	Cores         []string `json:"cores"`
}

type SnapshotDirectoryRecord struct {
	Type      string            `json:"type"`
	Directory SnapshotDirectory `json:"directory"`
}

type SnapshotTag struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	NameKey     string `json:"nameKey"`
	NSFW        bool   `json:"nsfw"`
	Version     int64  `json:"version"`
	CreatedAtMs int64  `json:"createdAtMs"`
	UpdatedAtMs int64  `json:"updatedAtMs"`
}

type SnapshotTagRecord struct {
	Type string      `json:"type"`
	Tag  SnapshotTag `json:"tag"`
}

type SnapshotBackupRef struct {
	StorageKey       string              `json:"storageKey"`
	SourceTable      string              `json:"sourceTable"`
	OwnerID          string              `json:"ownerId"`
	DisplayName      string              `json:"displayName"`
	PlainSizeBytes   int64               `json:"plainSizeBytes"`
	PlainSHA256      string              `json:"plainSha256"`
	ChunkSizeBytes   int64               `json:"chunkSizeBytes"`
	ChunkCount       int64               `json:"chunkCount"`
	EncryptionScheme string              `json:"encryptionScheme"`
	KeyID            string              `json:"keyId"`
	WrappedDEK       string              `json:"wrappedDek"` // base64
	RemotePrefix     string              `json:"remotePrefix"`
	Chunks           []BackupObjectChunk `json:"chunks"`
}

type SnapshotBIOS struct {
	ID               string `json:"id"`
	RequirementKey   string `json:"requirementKey"`
	OriginalFilename string `json:"originalFilename"`
	StorageKey       string `json:"storageKey"`
	SizeBytes        int64  `json:"sizeBytes"`
	SHA256           string `json:"sha256"`
	CreatedAtMs      int64  `json:"createdAtMs"`
	UpdatedAtMs      int64  `json:"updatedAtMs"`
}

type SnapshotBIOSRecord struct {
	Type   string            `json:"type"`
	BIOS   SnapshotBIOS      `json:"bios"`
	Backup SnapshotBackupRef `json:"backup"`
}

type SnapshotGame struct {
	ID                 string          `json:"id"`
	PlatformInstanceID string          `json:"platformInstanceId"`
	Title              string          `json:"title"`
	TitleInitial       string          `json:"titleInitial"`
	Description        string          `json:"description"`
	Developer          string          `json:"developer"`
	Publisher          string          `json:"publisher"`
	Genre              string          `json:"genre"`
	Players            string          `json:"players"`
	ReleaseYear        *int64          `json:"releaseYear"`
	ContentHash        string          `json:"contentHash"`
	RuntimeConfigJSON  json.RawMessage `json:"runtimeConfigJson"`
	Source             string          `json:"source"`
	Status             string          `json:"status"`
	Version            int64           `json:"version"`
	CreatedAtMs        int64           `json:"createdAtMs"`
	UpdatedAtMs        int64           `json:"updatedAtMs"`
	TitleSortName      string          `json:"titleSortName"`
	TitleSortKey       string          `json:"titleSortKey"`
	TitleOrderVersion  int64           `json:"titleOrderVersion"`
}

type SnapshotGameFile struct {
	ID          string          `json:"id"`
	GameID      string          `json:"gameId"`
	LogicalKey  string          `json:"logicalKey"`
	Role        string          `json:"role"`
	StorageKey  string          `json:"storageKey"`
	SizeBytes   int64           `json:"sizeBytes"`
	SHA256      string          `json:"sha256"`
	ExtInfo     json.RawMessage `json:"extInfo"`
	CreatedAtMs int64           `json:"createdAtMs"`
	UpdatedAtMs int64           `json:"updatedAtMs"`
}

type SnapshotGameMedia struct {
	ID          string `json:"id"`
	GameID      string `json:"gameId"`
	Kind        string `json:"kind"`
	Ordinal     int64  `json:"ordinal"`
	StorageKey  string `json:"storageKey"`
	MediaType   string `json:"mediaType"`
	WidthPx     *int64 `json:"widthPx"`
	HeightPx    *int64 `json:"heightPx"`
	SizeBytes   int64  `json:"sizeBytes"`
	SHA256      string `json:"sha256"`
	CreatedAtMs int64  `json:"createdAtMs"`
	UpdatedAtMs int64  `json:"updatedAtMs"`
}

type SnapshotGameTranslation struct {
	ID                 string `json:"id"`
	GameID             string `json:"gameId"`
	CoreID             string `json:"coreId"`
	Engine             string `json:"engine"`
	Name               string `json:"name"`
	Language           string `json:"language"`
	StorageKey         string `json:"storageKey"`
	SizeBytes          int64  `json:"sizeBytes"`
	SHA256             string `json:"sha256"`
	TotalEntries       int64  `json:"totalEntries"`
	TranslatedEntries  int64  `json:"translatedEntries"`
	TotalSpeakers      int64  `json:"totalSpeakers"`
	TranslatedSpeakers int64  `json:"translatedSpeakers"`
	WarningCount       int64  `json:"warningCount"`
	Enabled            bool   `json:"enabled"`
	Version            int64  `json:"version"`
	CreatedAtMs        int64  `json:"createdAtMs"`
	UpdatedAtMs        int64  `json:"updatedAtMs"`
}

type SnapshotGameRecord struct {
	Type         string                    `json:"type"`
	Game         SnapshotGame              `json:"game"`
	TagIDs       []string                  `json:"tagIds"`
	Files        []SnapshotGameFile        `json:"files"`
	Media        []SnapshotGameMedia       `json:"media"`
	Translations []SnapshotGameTranslation `json:"translations"`
	Backups      []SnapshotBackupRef       `json:"backups"`
}

type SnapshotTrailer struct {
	Type        string `json:"type"`
	RecordCount int64  `json:"recordCount"`
}
