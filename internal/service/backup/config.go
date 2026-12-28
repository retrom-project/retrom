package backup

import (
	"fmt"
	"strconv"
	"strings"
	"time"

	"retrom/internal/format/backupcrypto"
	"retrom/internal/model"
)

const (
	defaultRegion               = "auto"
	defaultPrefix               = "retrom"
	defaultChunkSizeMiB         = 128
	minChunkSizeMiB             = 16
	maxChunkSizeMiB             = 512
	defaultSyncIntervalSeconds  = 300
	minSyncIntervalSeconds      = 30
	maxSyncIntervalSeconds      = 86400
	defaultConcurrency          = 2
	minConcurrency              = 1
	maxConcurrency              = 8
	defaultUploadLimitMiBPerSec = 1
	maxUploadLimitMiBPerSec     = 10240
	defaultSnapshotIntervalDays = 7
	maxSnapshotIntervalDays     = 365
	defaultSnapshotKeep         = 10
	minSnapshotKeep             = 1
	maxSnapshotKeep             = 100
	defaultGCGraceDays          = 30
	maxGCGraceDays              = 365
)

// ConfigFromEnv parses optional RETROM_BACKUP_* settings. When RETROM_BACKUP_S3_BUCKET is empty,
// sidecar S3 backup stays disabled with no error.
func ConfigFromEnv(lookup func(string) string) (model.BackupConfig, error) {
	bucket := strings.TrimSpace(lookup("RETROM_BACKUP_S3_BUCKET"))
	if bucket == "" {
		return model.BackupConfig{Enabled: false}, nil
	}
	accessKey := strings.TrimSpace(lookup("RETROM_BACKUP_S3_ACCESS_KEY_ID"))
	secretKey := strings.TrimSpace(lookup("RETROM_BACKUP_S3_SECRET_ACCESS_KEY"))
	if accessKey == "" || secretKey == "" {
		return model.BackupConfig{}, fmt.Errorf("backup S3 credentials required when bucket is set: %w", model.ErrInvalid)
	}
	masterKey, err := backupcrypto.ParseMasterKey(lookup("RETROM_BACKUP_ENCRYPTION_KEY"))
	if err != nil {
		return model.BackupConfig{}, fmt.Errorf("RETROM_BACKUP_ENCRYPTION_KEY: %w", err)
	}
	chunkMiB, err := parseIntRange(lookup, "RETROM_BACKUP_CHUNK_SIZE_MIB",
		defaultChunkSizeMiB, minChunkSizeMiB, maxChunkSizeMiB)
	if err != nil {
		return model.BackupConfig{}, err
	}
	syncSecs, err := parseIntRange(lookup, "RETROM_BACKUP_SYNC_INTERVAL_SECONDS",
		defaultSyncIntervalSeconds, minSyncIntervalSeconds, maxSyncIntervalSeconds)
	if err != nil {
		return model.BackupConfig{}, err
	}
	concurrency, err := parseIntRange(lookup, "RETROM_BACKUP_CONCURRENCY",
		defaultConcurrency, minConcurrency, maxConcurrency)
	if err != nil {
		return model.BackupConfig{}, err
	}
	uploadLimitMiB, err := parseIntRange(lookup, "RETROM_BACKUP_UPLOAD_LIMIT_MIB_PER_SEC",
		defaultUploadLimitMiBPerSec, 0, maxUploadLimitMiBPerSec)
	if err != nil {
		return model.BackupConfig{}, err
	}
	snapDays, err := parseIntRange(lookup, "RETROM_BACKUP_SNAPSHOT_INTERVAL_DAYS",
		defaultSnapshotIntervalDays, 0, maxSnapshotIntervalDays)
	if err != nil {
		return model.BackupConfig{}, err
	}
	snapKeep, err := parseIntRange(lookup, "RETROM_BACKUP_SNAPSHOT_KEEP",
		defaultSnapshotKeep, minSnapshotKeep, maxSnapshotKeep)
	if err != nil {
		return model.BackupConfig{}, err
	}
	gcDays, err := parseIntRange(lookup, "RETROM_BACKUP_GC_GRACE_DAYS",
		defaultGCGraceDays, 0, maxGCGraceDays)
	if err != nil {
		return model.BackupConfig{}, err
	}
	forcePathStyle, err := parseBoolDefault(lookup, "RETROM_BACKUP_S3_FORCE_PATH_STYLE", false)
	if err != nil {
		return model.BackupConfig{}, err
	}
	region := strings.TrimSpace(lookup("RETROM_BACKUP_S3_REGION"))
	if region == "" {
		region = defaultRegion
	}
	prefix := strings.Trim(strings.TrimSpace(lookup("RETROM_BACKUP_S3_PREFIX")), "/")
	if prefix == "" {
		prefix = defaultPrefix
	}
	return model.BackupConfig{
		Enabled:                    true,
		Endpoint:                   strings.TrimSpace(lookup("RETROM_BACKUP_S3_ENDPOINT")),
		Region:                     region,
		Bucket:                     bucket,
		AccessKeyID:                accessKey,
		SecretAccessKey:            secretKey,
		Prefix:                     prefix,
		ForcePathStyle:             forcePathStyle,
		MasterKey:                  masterKey,
		KeyID:                      backupcrypto.KeyID(masterKey),
		ChunkSizeBytes:             int64(chunkMiB) * 1024 * 1024,
		SyncInterval:               time.Duration(syncSecs) * time.Second,
		Concurrency:                concurrency,
		UploadRateLimitBytesPerSec: int64(uploadLimitMiB) * 1024 * 1024,
		SnapshotIntervalDays:       snapDays,
		SnapshotKeep:               snapKeep,
		GCGraceDays:                gcDays,
	}, nil
}

func parseIntRange(lookup func(string) string, name string, fallback, low, high int) (int, error) {
	raw := strings.TrimSpace(lookup(name))
	if raw == "" {
		return fallback, nil
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value < low || value > high {
		return 0, fmt.Errorf("%s must be between %d and %d: %w", name, low, high, model.ErrInvalid)
	}
	return value, nil
}

func parseBoolDefault(lookup func(string) string, name string, fallback bool) (bool, error) {
	raw := strings.TrimSpace(lookup(name))
	if raw == "" {
		return fallback, nil
	}
	value, err := strconv.ParseBool(raw)
	if err != nil {
		return false, fmt.Errorf("%s must be boolean: %w", name, model.ErrInvalid)
	}
	return value, nil
}
