package backup

import (
	"bytes"
	"context"
	"errors"
	"io"
	"sync"
	"testing"
	"time"

	"retrom/internal/model"
	"retrom/internal/remotestore"
)

func TestUploadRateLimiterPacesConcurrentReadersAndCancels(t *testing.T) {
	// 256 KiB/s limit (burst capped at 256 KiB). Two concurrent readers each sending 256 KiB
	// (512 KiB total -> 256 KiB past initial burst) must take at least ~0.85s combined.
	limiter := newUploadRateLimiter(256 * 1024)
	payload := make([]byte, 256*1024)
	start := time.Now()

	var wg sync.WaitGroup
	errCh := make(chan error, 2)
	for range 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r := &rateLimitedReader{ctx: t.Context(), reader: bytes.NewReader(payload), limiter: limiter}
			n, err := io.Copy(io.Discard, r)
			if err != nil {
				errCh <- err
				return
			}
			if n != int64(len(payload)) {
				errCh <- errors.New("short read")
			}
		}()
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatalf("unexpected rate limited copy error: %v", err)
	}
	if elapsed := time.Since(start); elapsed < 750*time.Millisecond {
		t.Fatalf("expected shared limiter to pace 512 KiB at 256 KiB/s, finished too fast in %v", elapsed)
	}

	// Cancellation must abort wait promptly without waiting full refill window.
	cancelCtx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := limiter.Wait(cancelCtx, 1024*1024); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled, got %v", err)
	}
}

func TestWaitDebounceWindowCoalescesBurstAndAllowsImmediateWake(t *testing.T) {
	mgr := NewManager(testUnitBackupConfig(), nil, nil, remotestore.NewMemory(), time.Now)
	mgr.NotifyDebounce = 80 * time.Millisecond

	for range 50 {
		mgr.Notify()
	}
	start := time.Now()
	if !mgr.waitDebounceWindow(t.Context()) {
		t.Fatal("expected debounce window to complete")
	}
	if elapsed := time.Since(start); elapsed < 60*time.Millisecond {
		t.Fatalf("expected debounce window to hold ~80ms, returned in %v", elapsed)
	}

	// Immediate trigger bypasses debounce immediately.
	mgr.NotifyDebounce = 5 * time.Second
	mgr.NotifyImmediate()
	startImm := time.Now()
	if !mgr.waitDebounceWindow(t.Context()) {
		t.Fatal("expected immediate wake to complete")
	}
	if elapsed := time.Since(startImm); elapsed > 500*time.Millisecond {
		t.Fatalf("expected immediate wake to bypass 5s debounce, took %v", elapsed)
	}
}

func testUnitBackupConfig() model.BackupConfig {
	return model.BackupConfig{Enabled: true}
}
