package backup

import (
	"errors"
	"testing"
	"time"

	"retrom/internal/format/backupcrypto"
	"retrom/internal/model"
)

func TestConfigFromEnvDisabledWhenBucketUnset(t *testing.T) {
	cfg, err := ConfigFromEnv(func(string) string { return "" })
	if err != nil || cfg.Enabled {
		t.Fatalf("expected disabled config, got %+v err=%v", cfg, err)
	}
}

func TestConfigFromEnvDefaultsAndValidation(t *testing.T) {
	env := map[string]string{
		"RETROM_BACKUP_S3_BUCKET":            "my-bucket",
		"RETROM_BACKUP_S3_ACCESS_KEY_ID":     "ak",
		"RETROM_BACKUP_S3_SECRET_ACCESS_KEY": "sk",
		"RETROM_BACKUP_ENCRYPTION_KEY":       "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
	}
	cfg, err := ConfigFromEnv(func(k string) string { return env[k] })
	if err != nil {
		t.Fatalf("valid config failed: %v", err)
	}
	if !cfg.Enabled || cfg.Region != "auto" || cfg.Prefix != "retrom" ||
		cfg.ChunkSizeBytes != 128*1024*1024 || cfg.SyncInterval != 300*time.Second ||
		cfg.Concurrency != 2 || cfg.UploadRateLimitBytesPerSec != 1*1024*1024 ||
		cfg.SnapshotIntervalDays != 7 || cfg.SnapshotKeep != 10 ||
		cfg.GCGraceDays != 30 || len(cfg.KeyID) != 16 {
		t.Fatalf("unexpected defaults: %+v", cfg)
	}

	env["RETROM_BACKUP_CHUNK_SIZE_MIB"] = "9999"
	if _, err = ConfigFromEnv(func(k string) string { return env[k] }); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("expected ErrInvalid for chunk size out of range, got %v", err)
	}
	env["RETROM_BACKUP_CHUNK_SIZE_MIB"] = "64"
	env["RETROM_BACKUP_ENCRYPTION_KEY"] = "bad"
	if _, err = ConfigFromEnv(func(k string) string { return env[k] }); !errors.Is(err, backupcrypto.ErrInvalidKey) {
		t.Fatalf("expected ErrInvalidKey, got %v", err)
	}
}

func TestConfigFromEnvUploadRateLimit(t *testing.T) {
	env := map[string]string{
		"RETROM_BACKUP_S3_BUCKET":                "my-bucket",
		"RETROM_BACKUP_S3_ACCESS_KEY_ID":         "ak",
		"RETROM_BACKUP_S3_SECRET_ACCESS_KEY":     "sk",
		"RETROM_BACKUP_ENCRYPTION_KEY":           "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		"RETROM_BACKUP_UPLOAD_LIMIT_MIB_PER_SEC": "0",
	}
	cfgUnlimited, err := ConfigFromEnv(func(k string) string { return env[k] })
	if err != nil || cfgUnlimited.UploadRateLimitBytesPerSec != 0 {
		t.Fatalf("expected 0 unlimited upload rate, got %+v err=%v", cfgUnlimited, err)
	}
	env["RETROM_BACKUP_UPLOAD_LIMIT_MIB_PER_SEC"] = "5"
	cfgLimit, err := ConfigFromEnv(func(k string) string { return env[k] })
	if err != nil || cfgLimit.UploadRateLimitBytesPerSec != 5*1024*1024 {
		t.Fatalf("expected 5 MiB/s upload limit, got %+v err=%v", cfgLimit, err)
	}
	env["RETROM_BACKUP_UPLOAD_LIMIT_MIB_PER_SEC"] = "-1"
	if _, err = ConfigFromEnv(func(k string) string { return env[k] }); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("expected ErrInvalid for negative upload limit, got %v", err)
	}
}
