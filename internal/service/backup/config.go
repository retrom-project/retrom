package backup

import (
	"encoding/hex"
	"fmt"
	"net/url"
	"strings"
	"time"

	"retrom/internal/format/backupcrypto"
	"retrom/internal/model"
)

const (
	defaultRegion                = "auto"
	defaultPrefix                = "retrom"
	defaultChunkSizeMiB          = 128
	minChunkSizeMiB              = 16
	maxChunkSizeMiB              = 512
	defaultSyncIntervalSeconds   = 300
	minSyncIntervalSeconds       = 30
	maxSyncIntervalSeconds       = 86400
	defaultConcurrency           = 2
	minConcurrency               = 1
	maxConcurrency               = 8
	defaultUploadLimitBytesPerSc = 1 * 1024 * 1024
	minNonZeroUploadLimitBytes   = 64 * 1024
	maxUploadLimitBytesPerSec    = 10240 * 1024 * 1024
	defaultSnapshotIntervalDays  = 7
	maxSnapshotIntervalDays      = 365
	defaultSnapshotKeep          = 10
	minSnapshotKeep              = 1
	maxSnapshotKeep              = 100
	defaultGCGraceDays           = 30
	maxGCGraceDays               = 365
	maxConfigStringLen           = 512
)

// DefaultBackupSettings returns baseline backup policy parameters before admin customization.
func DefaultBackupSettings() model.BackupSettingsConfig {
	return model.BackupSettingsConfig{
		ChunkSizeMiB:         defaultChunkSizeMiB,
		SyncIntervalSeconds:  defaultSyncIntervalSeconds,
		Concurrency:          defaultConcurrency,
		SnapshotIntervalDays: defaultSnapshotIntervalDays,
		SnapshotKeep:         defaultSnapshotKeep,
		GCGraceDays:          defaultGCGraceDays,
	}
}

// DefaultBackupControl returns baseline runtime sync control state.
// Sync defaults to disabled until an admin explicitly turns it on after configuring S3 and keys.
func DefaultBackupControl() model.BackupControlConfig {
	return model.BackupControlConfig{
		SyncEnabled:                false,
		UploadRateLimitBytesPerSec: defaultUploadLimitBytesPerSc,
	}
}

// NormalizeS3StorageConfig validates and normalizes S3 remote storage settings.
func NormalizeS3StorageConfig(in model.S3StorageConfig) (model.S3StorageConfig, error) {
	out := model.S3StorageConfig{
		Endpoint:        strings.TrimSpace(in.Endpoint),
		Region:          strings.TrimSpace(in.Region),
		Bucket:          strings.TrimSpace(in.Bucket),
		Prefix:          strings.Trim(strings.TrimSpace(in.Prefix), "/"),
		ForcePathStyle:  in.ForcePathStyle,
		AccessKeyID:     strings.TrimSpace(in.AccessKeyID),
		SecretAccessKey: strings.TrimSpace(in.SecretAccessKey),
	}
	if out.Region == "" {
		out.Region = defaultRegion
	}
	if out.Prefix == "" {
		out.Prefix = defaultPrefix
	}
	if out.Bucket == "" || out.AccessKeyID == "" || out.SecretAccessKey == "" {
		return model.S3StorageConfig{}, fmt.Errorf("bucket and S3 credentials are required: %w", model.ErrInvalid)
	}
	if !boundedConfigStrings(out.Endpoint, out.Region, out.Bucket, out.Prefix, out.AccessKeyID, out.SecretAccessKey) {
		return model.S3StorageConfig{}, fmt.Errorf("S3 configuration field exceeds maximum length: %w", model.ErrInvalid)
	}
	if out.Endpoint != "" {
		if err := validateEndpointURL(out.Endpoint); err != nil {
			return model.S3StorageConfig{}, err
		}
	}
	return out, nil
}

func validateEndpointURL(raw string) error {
	parsed, err := url.Parse(raw)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return fmt.Errorf("S3 endpoint must be a valid http(s) URL: %w", model.ErrInvalid)
	}
	return nil
}

func boundedConfigStrings(values ...string) bool {
	for _, value := range values {
		if len(value) > maxConfigStringLen {
			return false
		}
	}
	return true
}

// NormalizeBackupSettings validates backup policy fields and optional master encryption key.
func NormalizeBackupSettings(in model.BackupSettingsConfig) (model.BackupSettingsConfig, []byte, error) {
	if in.ChunkSizeMiB < minChunkSizeMiB || in.ChunkSizeMiB > maxChunkSizeMiB {
		return model.BackupSettingsConfig{}, nil, fmt.Errorf("chunkSizeMiB out of range: %w", model.ErrInvalid)
	}
	if in.SyncIntervalSeconds < minSyncIntervalSeconds || in.SyncIntervalSeconds > maxSyncIntervalSeconds {
		return model.BackupSettingsConfig{}, nil, fmt.Errorf("syncIntervalSeconds out of range: %w", model.ErrInvalid)
	}
	if in.Concurrency < minConcurrency || in.Concurrency > maxConcurrency {
		return model.BackupSettingsConfig{}, nil, fmt.Errorf("concurrency out of range: %w", model.ErrInvalid)
	}
	if in.SnapshotIntervalDays < 0 || in.SnapshotIntervalDays > maxSnapshotIntervalDays {
		return model.BackupSettingsConfig{}, nil, fmt.Errorf("snapshotIntervalDays out of range: %w", model.ErrInvalid)
	}
	if in.SnapshotKeep < minSnapshotKeep || in.SnapshotKeep > maxSnapshotKeep {
		return model.BackupSettingsConfig{}, nil, fmt.Errorf("snapshotKeep out of range: %w", model.ErrInvalid)
	}
	if in.GCGraceDays < 0 || in.GCGraceDays > maxGCGraceDays {
		return model.BackupSettingsConfig{}, nil, fmt.Errorf("gcGraceDays out of range: %w", model.ErrInvalid)
	}
	out := in
	out.EncryptionKey = strings.TrimSpace(in.EncryptionKey)
	if out.EncryptionKey == "" {
		out.KeyID = ""
		return out, nil, nil
	}
	masterKey, err := backupcrypto.ParseMasterKey(out.EncryptionKey)
	if err != nil {
		return model.BackupSettingsConfig{}, nil, fmt.Errorf("encryptionKey: %w", err)
	}
	out.EncryptionKey = hex.EncodeToString(masterKey)
	out.KeyID = backupcrypto.KeyID(masterKey)
	return out, masterKey, nil
}

// NormalizeBackupControl validates runtime sync switch and upload rate limit settings.
func NormalizeBackupControl(in model.BackupControlConfig) (model.BackupControlConfig, error) {
	if in.UploadRateLimitBytesPerSec < 0 ||
		(in.UploadRateLimitBytesPerSec > 0 && in.UploadRateLimitBytesPerSec < minNonZeroUploadLimitBytes) ||
		in.UploadRateLimitBytesPerSec > maxUploadLimitBytesPerSec {
		return model.BackupControlConfig{}, fmt.Errorf("uploadRateLimitBytesPerSec out of range: %w", model.ErrInvalid)
	}
	out := in
	if out.SyncEnabled {
		out.PausedAtMs = nil
	} else if in.PausedAtMs != nil {
		v := *in.PausedAtMs
		out.PausedAtMs = &v
	}
	return out, nil
}

// AssembleBackupConfig combines persisted S3 storage, backup settings, and sync control records
// into one immutable runtime BackupConfig snapshot.
func AssembleBackupConfig(
	s3Cfg *model.S3StorageConfig,
	settings *model.BackupSettingsConfig,
	control *model.BackupControlConfig,
) (model.BackupConfig, error) {
	effSettings := DefaultBackupSettings()
	if settings != nil {
		effSettings = *settings
	}
	normSettings, masterKey, err := NormalizeBackupSettings(effSettings)
	if err != nil {
		return model.BackupConfig{}, err
	}
	effControl := DefaultBackupControl()
	if control != nil {
		effControl = *control
	}
	normControl, err := NormalizeBackupControl(effControl)
	if err != nil {
		return model.BackupConfig{}, err
	}

	cfg := model.BackupConfig{
		SyncEnabled:                normControl.SyncEnabled,
		PausedAtMs:                 normControl.PausedAtMs,
		MasterKey:                  masterKey,
		KeyID:                      normSettings.KeyID,
		ChunkSizeBytes:             int64(normSettings.ChunkSizeMiB) * 1024 * 1024,
		SyncInterval:               time.Duration(normSettings.SyncIntervalSeconds) * time.Second,
		Concurrency:                normSettings.Concurrency,
		UploadRateLimitBytesPerSec: normControl.UploadRateLimitBytesPerSec,
		SnapshotIntervalDays:       normSettings.SnapshotIntervalDays,
		SnapshotKeep:               normSettings.SnapshotKeep,
		GCGraceDays:                normSettings.GCGraceDays,
	}
	if s3Cfg != nil {
		normS3, s3Err := NormalizeS3StorageConfig(*s3Cfg)
		if s3Err != nil {
			return model.BackupConfig{}, s3Err
		}
		cfg.S3Configured = true
		cfg.Endpoint = normS3.Endpoint
		cfg.Region = normS3.Region
		cfg.Bucket = normS3.Bucket
		cfg.Prefix = normS3.Prefix
		cfg.ForcePathStyle = normS3.ForcePathStyle
		cfg.AccessKeyID = normS3.AccessKeyID
		cfg.SecretAccessKey = normS3.SecretAccessKey
	}
	cfg.Enabled = cfg.S3Configured && len(cfg.MasterKey) == backupcrypto.MasterKeyBytes
	return cfg, nil
}
