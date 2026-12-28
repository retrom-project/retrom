package storage

import (
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"syscall"

	"retrom/internal/model"
)

const (
	managedZone = "managed"
	workZone    = "work"
	cacheZone   = "cache"
)

// ErrCrossDevice indicates managed/ and work/ are on different filesystems, which breaks
// atomic rename publication and hardlink staging.
var ErrCrossDevice = errors.New("managed and work directories must share a filesystem")

// deviceID is replaced only by tests verifying the cross-device startup guard.
var deviceID = statDevice

func initializeZones(root *os.Root, absolute string) error {
	for _, zone := range []string{managedZone, workZone, cacheZone} {
		if err := root.MkdirAll(zone, 0o700); err != nil {
			return fmt.Errorf("create %s directory: %w", zone, err)
		}
	}
	managedInfo, err := root.Lstat(managedZone)
	if err != nil {
		return fmt.Errorf("stat managed zone: %w", err)
	}
	workInfo, err := root.Lstat(workZone)
	if err != nil {
		return fmt.Errorf("stat work zone: %w", err)
	}
	if !managedInfo.IsDir() || managedInfo.Mode()&os.ModeSymlink != 0 ||
		!workInfo.IsDir() || workInfo.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("storage zone must be a real directory: %w", model.ErrInvalid)
	}
	managedDev, err := deviceID(managedInfo)
	if err != nil {
		return fmt.Errorf("inspect managed device: %w", err)
	}
	workDev, err := deviceID(workInfo)
	if err != nil {
		return fmt.Errorf("inspect work device: %w", err)
	}
	if managedDev != workDev {
		return ErrCrossDevice
	}
	warnLegacyManagedDirectories(root, absolute)
	return nil
}

func statDevice(info os.FileInfo) (uint64, error) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return 0, fmt.Errorf("unsupported stat metadata: %w", model.ErrInvalid)
	}
	return stat.Dev, nil
}

func warnLegacyManagedDirectories(root *os.Root, absolute string) {
	for _, name := range []string{"thumbnails", "runs", "temporary"} {
		if _, err := root.Lstat(managedZone + "/" + name); err == nil {
			slog.Warn("legacy non-durable directory remains under managed root; move or clean before backup",
				"directory", filepath.Join(absolute, managedZone, name))
		}
	}
}

func resolvePath(key string) (string, error) {
	if !SafeRelative(key) {
		return "", model.ErrInvalid
	}
	top, _, _ := strings.Cut(key, "/")
	switch top {
	case "games", "saves", "bios":
		return managedZone + "/" + key, nil
	case "temporary", "runs", "backup-restore":
		return workZone + "/" + key, nil
	case "thumbnails", "translations":
		return cacheZone + "/" + key, nil
	default:
		return "", model.ErrInvalid
	}
}

func logicalFromPhysical(physical string) (string, bool) {
	for _, prefix := range []string{managedZone + "/", workZone + "/", cacheZone + "/"} {
		if rest, ok := strings.CutPrefix(physical, prefix); ok {
			return rest, true
		}
	}
	return "", false
}

// DataRoot returns the absolute RETROM_DATA_DIR path backing this Store.
func (s *Store) DataRoot() string { return s.directory }

// ManagedRoot returns the absolute path of the durable managed/ zone.
func (s *Store) ManagedRoot() string { return filepath.Join(s.directory, managedZone) }
