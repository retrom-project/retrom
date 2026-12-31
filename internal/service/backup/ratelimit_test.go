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

	cancelCtx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := limiter.Wait(cancelCtx, 1024*1024); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled, got %v", err)
	}
}

func TestUploadRateLimiterHotUpdateWakesPendingWait(t *testing.T) {
	limiter := newUploadRateLimiter(64 * 1024)
	// Drain initial burst so next wait would sleep ~4 seconds.
	if err := limiter.Wait(t.Context(), 64*1024); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	start := time.Now()
	go func() {
		done <- limiter.Wait(t.Context(), 256*1024)
	}()
	time.Sleep(40 * time.Millisecond)
	limiter.SetRate(0) // Remove throttling live.
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("expected nil after live rate update, got %v", err)
		}
		if elapsed := time.Since(start); elapsed > time.Second {
			t.Fatalf("expected live rate update to wake waiter promptly, took %v", elapsed)
		}
	case <-time.After(time.Second):
		t.Fatal("rate limiter waiter did not wake after SetRate(0)")
	}
}

func TestThroughputMeterSlidingWindowAndStallDecay(t *testing.T) {
	var meter throughputMeter
	base := time.Unix(1700000000, 0)

	// Feed steady 1 MiB/s (512 KiB every 500ms) for 6 seconds.
	for i := range 12 {
		now := base.Add(time.Duration(i) * 500 * time.Millisecond)
		meter.add(now, 512*1024)
	}
	steady := meter.bytesPerSecond(base.Add(5500 * time.Millisecond))
	if steady != 1024*1024 {
		t.Fatalf("expected steady 1 MiB/s, got %d", steady)
	}

	// Stall for 2.5 seconds -> rate decays to ~50%.
	half := meter.bytesPerSecond(base.Add(8000 * time.Millisecond))
	if half <= 0 || half >= steady {
		t.Fatalf("expected partial decay during stall, got %d (steady=%d)", half, steady)
	}

	// Stall for >= 5 seconds -> rate cleanly reaches 0 B/s.
	zero := meter.bytesPerSecond(base.Add(11000 * time.Millisecond))
	if zero != 0 {
		t.Fatalf("expected 0 B/s after full window stall, got %d", zero)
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
	return model.BackupConfig{Enabled: true, S3Configured: true, SyncEnabled: true}
}
