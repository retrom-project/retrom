package backup

import (
	"context"
	"fmt"
	"io"
	"sync"
	"time"
)

const (
	rateLimitMaxBurstBytes int64 = 256 * 1024
	rateLimitReadStepBytes       = 32 * 1024
)

// uploadRateLimiter is a thread-safe shared token bucket pacing aggregate S3 upload bandwidth
// across all concurrent backup upload workers.
type uploadRateLimiter struct {
	ratePerSec float64
	burst      float64

	mu     sync.Mutex
	tokens float64
	last   time.Time
}

func newUploadRateLimiter(bytesPerSec int64) *uploadRateLimiter {
	if bytesPerSec <= 0 {
		return nil
	}
	burst := min(bytesPerSec, rateLimitMaxBurstBytes)
	return &uploadRateLimiter{
		ratePerSec: float64(bytesPerSec),
		burst:      float64(burst),
		tokens:     float64(burst),
		last:       time.Now(),
	}
}

func (l *uploadRateLimiter) Wait(ctx context.Context, n int64) error {
	if l == nil || n <= 0 {
		return nil
	}
	var wait time.Duration
	l.mu.Lock()
	now := time.Now()
	if elapsed := now.Sub(l.last).Seconds(); elapsed > 0 {
		l.tokens = min(l.burst, l.tokens+elapsed*l.ratePerSec)
		l.last = now
	}
	l.tokens -= float64(n)
	if l.tokens < 0 {
		wait = time.Duration((-l.tokens / l.ratePerSec) * float64(time.Second))
	}
	l.mu.Unlock()

	if wait <= 0 {
		return nil
	}
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return fmt.Errorf("upload rate limit wait cancelled: %w", ctx.Err())
	case <-timer.C:
		return nil
	}
}

type rateLimitedReader struct {
	ctx     context.Context
	reader  io.Reader
	limiter *uploadRateLimiter
}

func (r *rateLimitedReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, fmt.Errorf("rate-limited upload cancelled: %w", err)
	}
	buf := p
	if len(buf) > rateLimitReadStepBytes {
		buf = buf[:rateLimitReadStepBytes]
	}
	n, err := r.reader.Read(buf)
	if n > 0 {
		if waitErr := r.limiter.Wait(r.ctx, int64(n)); waitErr != nil {
			return n, waitErr
		}
	}
	if err != nil {
		if err == io.EOF {
			return n, io.EOF
		}
		return n, fmt.Errorf("read rate-limited stream: %w", err)
	}
	return n, nil
}
