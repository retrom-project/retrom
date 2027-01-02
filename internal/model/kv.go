package model

// KVSpec binds an app_kv_tab key to its single authoritative Go struct type.
// All app_kv_tab entries must serialize and deserialize via concrete Go structs, never maps.
type KVSpec[T any] struct {
	Key string
}

// KVRecord represents one row in app_kv_tab with its strongly typed JSON payload.
type KVRecord[T any] struct {
	ID              int64
	Key             string
	Value           T
	Version         int64
	UpdatedByUserID string
	CreatedAtMs     int64
	UpdatedAtMs     int64
}

// S3StorageConfig is persisted under app_kv_tab key "storage.s3".
type S3StorageConfig struct {
	Endpoint        string `json:"endpoint"`
	Region          string `json:"region"`
	Bucket          string `json:"bucket"`
	Prefix          string `json:"prefix"`
	ForcePathStyle  bool   `json:"forcePathStyle"`
	AccessKeyID     string `json:"accessKeyId"`
	SecretAccessKey string `json:"secretAccessKey"`
}

// BackupSettingsConfig is persisted under app_kv_tab key "backup.config".
type BackupSettingsConfig struct {
	EncryptionKey        string `json:"encryptionKey"`
	KeyID                string `json:"keyId"`
	ChunkSizeMiB         int    `json:"chunkSizeMiB"`
	SyncIntervalSeconds  int    `json:"syncIntervalSeconds"`
	Concurrency          int    `json:"concurrency"`
	SnapshotIntervalDays int    `json:"snapshotIntervalDays"`
	SnapshotKeep         int    `json:"snapshotKeep"`
	GCGraceDays          int    `json:"gcGraceDays"`
}

// BackupControlConfig is persisted under app_kv_tab key "backup.control".
type BackupControlConfig struct {
	SyncEnabled                bool   `json:"syncEnabled"`
	PausedAtMs                 *int64 `json:"pausedAtMs"`
	UploadRateLimitBytesPerSec int64  `json:"uploadRateLimitBytesPerSec"`
}

var (
	KVStorageS3              = KVSpec[S3StorageConfig]{Key: "storage.s3"}
	KVBackupConfig           = KVSpec[BackupSettingsConfig]{Key: "backup.config"}
	KVBackupControl          = KVSpec[BackupControlConfig]{Key: "backup.control"}
	KVBackupRestoreTask      = KVSpec[BackupTaskRecord]{Key: "backup.restore_task"}
	KVSearchEmbeddingConfig  = KVSpec[EmbeddingProviderConfig]{Key: "search.embedding_config"}
	KVSearchEmbeddingControl = KVSpec[EmbeddingControlConfig]{Key: "search.embedding_control"}
)
