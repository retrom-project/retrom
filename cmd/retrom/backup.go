package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"strings"

	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/service/backup"
	"retrom/internal/storage"
)

type backupOptions struct {
	command      string
	phase        string
	output       string
	durableDir   string
	verifySHA256 bool
}

func parseBackupOptions(args []string) (backupOptions, error) {
	options := backupOptions{}
	if len(args) == 0 || !model.OneOf(args[0], "snapshot", "verify") {
		return options, fmt.Errorf("backup requires snapshot or verify: %w", model.ErrInvalid)
	}
	options.command = args[0]
	flags := flag.NewFlagSet(options.command, flag.ContinueOnError)
	if options.command == "snapshot" {
		flags.StringVar(&options.phase, "phase", "", "snapshot phase: pin or finalize")
		flags.StringVar(&options.output, "output", "", "target snapshot directory on the same filesystem as managed/")
	} else {
		flags.BoolVar(&options.verifySHA256, "verify-sha256", false, "stream-verify SHA-256 digests for all active files")
		flags.StringVar(&options.durableDir, "durable-dir", "",
			"durable directory to verify (defaults to RETROM_DATA_DIR/managed)")
	}
	if err := flags.Parse(args[1:]); err != nil {
		return options, fmt.Errorf("parse backup options: %w", err)
	}
	if flags.NArg() != 0 {
		return options, model.ErrInvalid
	}
	if options.command == "snapshot" {
		if !model.OneOf(options.phase, storage.SnapshotPhasePin, storage.SnapshotPhaseFinalize) ||
			strings.TrimSpace(options.output) == "" {
			return options, model.ErrInvalid
		}
	}
	return options, nil
}

func backupCLI(ctx context.Context, args []string) error {
	options, err := parseBackupOptions(args)
	if err != nil {
		return err
	}
	encoder := json.NewEncoder(os.Stdout)
	if options.command == "snapshot" {
		return runBackupSnapshot(ctx, options, encoder)
	}
	return runBackupVerify(ctx, options, encoder)
}

func runBackupSnapshot(ctx context.Context, options backupOptions, encoder *json.Encoder) error {
	managed, err := storage.Open(environment("RETROM_DATA_DIR", ".pfb/workspace/data"))
	if err != nil {
		return fmt.Errorf("open backup storage: %w", err)
	}
	defer func() {
		if closeErr := managed.Close(); closeErr != nil {
			slog.Error("close backup storage", "error", closeErr)
		}
	}()
	service := backup.Service{Storage: managed}
	result, err := service.Snapshot(ctx, options.output, options.phase)
	if err != nil {
		return fmt.Errorf("snapshot durable files: %w", err)
	}
	if err = encoder.Encode(result); err != nil {
		return fmt.Errorf("write snapshot summary: %w", err)
	}
	return nil
}

func runBackupVerify(ctx context.Context, options backupOptions, encoder *json.Encoder) error {
	repo, err := persistence.Open(ctx, os.Getenv("RETROM_DATABASE_URL"))
	if err != nil {
		return fmt.Errorf("open backup database: %w", err)
	}
	defer repo.Close()
	var managed *storage.Store
	if strings.TrimSpace(options.durableDir) == "" {
		managed, err = storage.Open(environment("RETROM_DATA_DIR", ".pfb/workspace/data"))
		if err != nil {
			return fmt.Errorf("open backup storage: %w", err)
		}
		defer func() {
			if closeErr := managed.Close(); closeErr != nil {
				slog.Error("close backup storage", "error", closeErr)
			}
		}()
	}
	service := backup.Service{Repository: repo, Storage: managed}
	report, verifyErr := service.Verify(ctx, options.durableDir, options.verifySHA256)
	if encodeErr := encoder.Encode(report); encodeErr != nil {
		return fmt.Errorf("write verification summary: %w", encodeErr)
	}
	if verifyErr != nil {
		return fmt.Errorf("verify backup durability: %w", verifyErr)
	}
	return nil
}
