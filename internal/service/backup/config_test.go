package backup

import (
	"errors"
	"testing"
	"time"

	"retrom/internal/format/backupcrypto"
	"retrom/internal/model"
)

func TestNormalizeS3StorageConfigDefaultsAndValidation(t *testing.T) {
	cfg, err := NormalizeS3StorageConfig(model.S3StorageConfig{
		Endpoint:        " https://s3.example.com ",
		Bucket:          " my-bucket ",
		Prefix:          "/custom/prefix/",
		AccessKeyID:     " ak ",
		SecretAccessKey: " sk ",
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg.Endpoint != "https://s3.example.com" || cfg.Region != "auto" || cfg.Bucket != "my-bucket" ||
		cfg.Prefix != "custom/prefix" || cfg.AccessKeyID != "ak" || cfg.SecretAccessKey != "sk" {
		t.Fatalf("unexpected normalized S3 config: %+v", cfg)
	}

	if _, err = NormalizeS3StorageConfig(model.S3StorageConfig{
		Bucket: "my-bucket", AccessKeyID: "ak",
	}); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("expected ErrInvalid when secret missing, got %v", err)
	}

	if _, err = NormalizeS3StorageConfig(model.S3StorageConfig{
		Endpoint: "ftp://invalid", Bucket: "my-bucket", AccessKeyID: "ak", SecretAccessKey: "sk",
	}); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("expected ErrInvalid for non-http endpoint, got %v", err)
	}
}

func TestNormalizeBackupSettingsAndControlValidation(t *testing.T) {
	defaults := DefaultBackupSettings()
	defaults.EncryptionKey = "0123456789ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef"
	norm, key, err := NormalizeBackupSettings(defaults)
	if err != nil {
		t.Fatalf("valid settings failed: %v", err)
	}
	if len(key) != 32 || len(norm.KeyID) != 16 ||
		norm.EncryptionKey != "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" {
		t.Fatalf("unexpected normalized settings: %+v keyLen=%d", norm, len(key))
	}

	badChunk := defaults
	badChunk.ChunkSizeMiB = 9999
	if _, _, err = NormalizeBackupSettings(badChunk); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("expected ErrInvalid for chunk size out of range, got %v", err)
	}

	badKey := defaults
	badKey.EncryptionKey = "bad"
	if _, _, err = NormalizeBackupSettings(badKey); !errors.Is(err, backupcrypto.ErrInvalidKey) {
		t.Fatalf("expected ErrInvalidKey, got %v", err)
	}

	ctrlUnlimited, err := NormalizeBackupControl(model.BackupControlConfig{
		SyncEnabled:                true,
		UploadRateLimitBytesPerSec: 0,
	})
	if err != nil || ctrlUnlimited.UploadRateLimitBytesPerSec != 0 || ctrlUnlimited.PausedAtMs != nil {
		t.Fatalf("unexpected unlimited control: %+v err=%v", ctrlUnlimited, err)
	}

	if _, err = NormalizeBackupControl(model.BackupControlConfig{
		UploadRateLimitBytesPerSec: 1024, // below 64 KiB/s minimum non-zero floor
	}); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("expected ErrInvalid for sub-minimum rate limit, got %v", err)
	}
}

func TestAssembleBackupConfigStagedReadiness(t *testing.T) {
	empty, err := AssembleBackupConfig(nil, nil, nil)
	if err != nil || empty.S3Configured || empty.Enabled || empty.SyncEnabled {
		t.Fatalf("expected unconfigured defaults, got %+v err=%v", empty, err)
	}
	assertDefaultBackupTimings(t, empty)

	s3Cfg := model.S3StorageConfig{Bucket: "b", AccessKeyID: "ak", SecretAccessKey: "sk"}
	s3Only, err := AssembleBackupConfig(&s3Cfg, nil, nil)
	if err != nil || !s3Only.S3Configured || s3Only.Enabled {
		t.Fatalf("expected S3Configured=true Enabled=false without master key, got %+v err=%v", s3Only, err)
	}

	settings := DefaultBackupSettings()
	settings.EncryptionKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	full, err := AssembleBackupConfig(&s3Cfg, &settings, nil)
	if err != nil || !full.S3Configured || !full.Enabled || full.SyncEnabled || len(full.KeyID) != 16 {
		t.Fatalf("expected fully configured with sync initially paused, got %+v err=%v", full, err)
	}
}

func assertDefaultBackupTimings(t *testing.T, cfg model.BackupConfig) {
	t.Helper()
	if cfg.ChunkSizeBytes != 128*1024*1024 || cfg.SyncInterval != 300*time.Second ||
		cfg.UploadRateLimitBytesPerSec != 1024*1024 {
		t.Fatalf("unexpected baseline defaults: %+v", cfg)
	}
}
