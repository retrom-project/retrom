// Package embedclient implements an OpenAI-compatible HTTP embeddings client
// supporting Cloudflare Workers AI, Ollama, vLLM, and cloud embedding APIs,
// along with L2 normalization, IEEE-754 float16 encoding, and batch splitting.
package embedclient

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const (
	// DefaultTimeout is the default HTTP client timeout when Options.Timeout <= 0.
	DefaultTimeout = 15 * time.Second
	// DefaultMaxRetries is the default retry count for transient 429/5xx/network errors.
	DefaultMaxRetries = 3
	// DefaultInitialBackoff is the initial exponential backoff delay.
	DefaultInitialBackoff = 250 * time.Millisecond
	// DefaultMaxBackoff is the maximum exponential backoff delay.
	DefaultMaxBackoff = 4 * time.Second

	maxResponseBytes    = 32 * 1024 * 1024
	maxErrorSnippetSize = 256
)

var (
	// ErrInvalidConfig indicates missing required client configuration such as BaseURL or Model.
	ErrInvalidConfig = errors.New("embedclient: invalid client configuration")
	// ErrEmptyInput indicates Embed was called with zero input strings.
	ErrEmptyInput = errors.New("embedclient: input slice is empty")
	// ErrContextLengthExceeded indicates an upstream 4xx rejection due to input/context/payload size.
	ErrContextLengthExceeded = errors.New("embedclient: context length or payload limit exceeded")
	// ErrUpstreamStatus indicates a non-2xx upstream HTTP status.
	ErrUpstreamStatus = errors.New("embedclient: upstream returned non-2xx status")
	// ErrInvalidResponse indicates malformed or incomplete JSON embedding response data.
	ErrInvalidResponse = errors.New("embedclient: invalid embedding response")
	// ErrDimensionMismatch indicates inconsistent or unexpected embedding vector dimensions.
	ErrDimensionMismatch = errors.New("embedclient: vector dimension mismatch")
	// ErrNonFiniteVector indicates a vector containing NaN or Inf values.
	ErrNonFiniteVector = errors.New("embedclient: vector contains NaN or Inf")
	// ErrZeroNormVector indicates a vector whose L2 norm is zero.
	ErrZeroNormVector = errors.New("embedclient: vector has zero L2 norm")
	// ErrInvalidFloat16Length indicates a float16 byte slice with an odd byte count.
	ErrInvalidFloat16Length = errors.New("embedclient: float16 byte length must be even")
)

var contextLengthPatterns = [...]string{
	"context length",
	"context_length",
	"maximum context",
	"max_context",
	"too many tokens",
	"token limit",
	"max tokens",
	"max_tokens",
	"exceeds the limit",
	"input is too long",
	"input too long",
	"payload too large",
	"request too large",
	"entity too large",
	"length exceeded",
	"maximum input",
	"input length",
	"exceeded max",
}

// Options configures an OpenAI-compatible embeddings Client.
type Options struct {
	BaseURL        string
	APIKey         string
	Model          string
	Dimensions     int
	Timeout        time.Duration
	MaxRetries     int
	DisableRetry   bool
	InitialBackoff time.Duration
	MaxBackoff     time.Duration
	HTTPClient     *http.Client
}

// Result contains L2-normalized vectors in input order alongside detected dimension and latency.
type Result struct {
	Vectors    [][]float32
	Dimensions int
	Latency    time.Duration
}

// Client invokes POST {BaseURL}/embeddings with bounded retries and strict response validation.
type Client struct {
	endpoint       string
	apiKey         string
	model          string
	dimensions     int
	maxRetries     int
	initialBackoff time.Duration
	maxBackoff     time.Duration
	httpClient     *http.Client
}

type embeddingRequest struct {
	Model      string   `json:"model"`
	Input      []string `json:"input"`
	Dimensions int      `json:"dimensions,omitempty"`
}

type embeddingResponse struct {
	Data []embeddingDatum `json:"data"`
}

type embeddingDatum struct {
	Index     int       `json:"index"`
	Embedding []float64 `json:"embedding"`
}

// New constructs a validated Client from opts.
func New(opts Options) (*Client, error) {
	baseURL := strings.TrimRight(strings.TrimSpace(opts.BaseURL), "/")
	modelName := strings.TrimSpace(opts.Model)
	if baseURL == "" || modelName == "" || opts.Dimensions < 0 {
		return nil, ErrInvalidConfig
	}
	timeout := opts.Timeout
	if timeout <= 0 {
		timeout = DefaultTimeout
	}
	httpClient := opts.HTTPClient
	if httpClient == nil {
		httpClient = &http.Client{Timeout: timeout}
	}
	maxRetries := opts.MaxRetries
	if opts.DisableRetry {
		maxRetries = 0
	} else if maxRetries <= 0 {
		maxRetries = DefaultMaxRetries
	}
	initialBackoff := opts.InitialBackoff
	if initialBackoff <= 0 {
		initialBackoff = DefaultInitialBackoff
	}
	maxBackoff := opts.MaxBackoff
	if maxBackoff <= 0 {
		maxBackoff = DefaultMaxBackoff
	}
	if maxBackoff < initialBackoff {
		maxBackoff = initialBackoff
	}
	return &Client{
		endpoint:       baseURL + "/embeddings",
		apiKey:         strings.TrimSpace(opts.APIKey),
		model:          modelName,
		dimensions:     opts.Dimensions,
		maxRetries:     maxRetries,
		initialBackoff: initialBackoff,
		maxBackoff:     maxBackoff,
		httpClient:     httpClient,
	}, nil
}

// Embed requests embeddings for inputs, retrying transient 429/5xx/network failures with
// bounded exponential backoff while respecting ctx cancellation.
func (c *Client) Embed(ctx context.Context, inputs []string) (*Result, error) {
	if len(inputs) == 0 {
		return nil, ErrEmptyInput
	}
	payload, err := json.Marshal(embeddingRequest{
		Model:      c.model,
		Input:      inputs,
		Dimensions: c.dimensions,
	})
	if err != nil {
		return nil, fmt.Errorf("marshal embedding request: %w", err)
	}

	started := time.Now()
	var lastErr error
	for attempt := 0; attempt <= c.maxRetries; attempt++ {
		vectors, dim, retryAfter, retryable, callErr := c.doAttempt(ctx, payload, len(inputs))
		if callErr == nil {
			return &Result{
				Vectors:    vectors,
				Dimensions: dim,
				Latency:    time.Since(started),
			}, nil
		}
		lastErr = callErr
		if !retryable || attempt == c.maxRetries || ctx.Err() != nil {
			return nil, lastErr
		}
		if err := sleepWithContext(ctx, c.backoffDelay(attempt, retryAfter)); err != nil {
			return nil, fmt.Errorf("wait before embedding retry: %w", err)
		}
	}
	return nil, lastErr
}

// EmbedOne requests and returns the L2-normalized embedding for a single input text.
func (c *Client) EmbedOne(ctx context.Context, input string) ([]float32, error) {
	res, err := c.Embed(ctx, []string{input})
	if err != nil {
		return nil, err
	}
	return res.Vectors[0], nil
}

func (c *Client) doAttempt(
	ctx context.Context,
	payload []byte,
	expectedCount int,
) ([][]float32, int, time.Duration, bool, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, 0, 0, false, fmt.Errorf("build embedding request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if c.apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.apiKey)
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, 0, 0, false, fmt.Errorf("embedding request cancelled: %w", ctx.Err())
		}
		return nil, 0, 0, true, fmt.Errorf("send embedding request: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes+1))
	if err != nil {
		if ctx.Err() != nil {
			return nil, 0, 0, false, fmt.Errorf("read embedding response cancelled: %w", ctx.Err())
		}
		return nil, 0, 0, true, fmt.Errorf("read embedding response: %w", err)
	}
	if len(body) > maxResponseBytes {
		return nil, 0, 0, false, fmt.Errorf("response exceeds %d bytes: %w", maxResponseBytes, ErrInvalidResponse)
	}
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		retryAfter := parseRetryAfter(resp.Header.Get("Retry-After"))
		retryable, statusErr := classifyStatusError(resp.StatusCode, body)
		return nil, 0, retryAfter, retryable, statusErr
	}

	vectors, dim, err := parseAndValidateResponse(body, expectedCount, c.dimensions)
	if err != nil {
		return nil, 0, 0, false, err
	}
	return vectors, dim, 0, false, nil
}

func classifyStatusError(statusCode int, body []byte) (bool, error) {
	snippet := sanitizeErrorSnippet(body)
	if statusCode == http.StatusTooManyRequests || statusCode >= http.StatusInternalServerError {
		return true, fmt.Errorf("http %d (%s): %w", statusCode, snippet, ErrUpstreamStatus)
	}
	if isContextLengthError(statusCode, body) {
		return false, fmt.Errorf("http %d (%s): %w", statusCode, snippet, ErrContextLengthExceeded)
	}
	return false, fmt.Errorf("http %d (%s): %w", statusCode, snippet, ErrUpstreamStatus)
}

func isContextLengthError(statusCode int, body []byte) bool {
	if statusCode == http.StatusRequestEntityTooLarge {
		return true
	}
	if statusCode != http.StatusBadRequest && statusCode != http.StatusUnprocessableEntity {
		return false
	}
	lower := strings.ToLower(string(body))
	for _, pattern := range contextLengthPatterns {
		if strings.Contains(lower, pattern) {
			return true
		}
	}
	return false
}

func sanitizeErrorSnippet(body []byte) string {
	trimmed := strings.TrimSpace(string(body))
	if trimmed == "" {
		return "empty body"
	}
	collapsed := strings.Join(strings.Fields(trimmed), " ")
	if len(collapsed) > maxErrorSnippetSize {
		return collapsed[:maxErrorSnippetSize] + "..."
	}
	return collapsed
}

func parseAndValidateResponse(body []byte, expectedCount, expectedDim int) ([][]float32, int, error) {
	var parsed embeddingResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, 0, fmt.Errorf("decode embedding JSON: %w: %w", ErrInvalidResponse, err)
	}
	if len(parsed.Data) != expectedCount {
		return nil, 0, fmt.Errorf(
			"expected %d embeddings, got %d: %w",
			expectedCount, len(parsed.Data), ErrInvalidResponse,
		)
	}

	ordered := make([][]float32, expectedCount)
	seen := make([]bool, expectedCount)
	dim := 0
	for _, datum := range parsed.Data {
		if datum.Index < 0 || datum.Index >= expectedCount || seen[datum.Index] {
			return nil, 0, fmt.Errorf("invalid or duplicate index %d: %w", datum.Index, ErrInvalidResponse)
		}
		vec, err := convertAndNormalizeDatum(datum.Embedding)
		if err != nil {
			return nil, 0, err
		}
		if dim == 0 {
			dim = len(vec)
		} else if len(vec) != dim {
			return nil, 0, fmt.Errorf("got %d expected %d: %w", len(vec), dim, ErrDimensionMismatch)
		}
		seen[datum.Index] = true
		ordered[datum.Index] = vec
	}
	if dim == 0 {
		return nil, 0, fmt.Errorf("empty vector: %w", ErrDimensionMismatch)
	}
	if expectedDim > 0 && dim != expectedDim {
		return nil, 0, fmt.Errorf("got %d expected configured %d: %w", dim, expectedDim, ErrDimensionMismatch)
	}
	return ordered, dim, nil
}

func convertAndNormalizeDatum(raw []float64) ([]float32, error) {
	if len(raw) == 0 {
		return nil, fmt.Errorf("empty embedding vector: %w", ErrDimensionMismatch)
	}
	vec := make([]float32, len(raw))
	for i, val := range raw {
		if math.IsNaN(val) || math.IsInf(val, 0) {
			return nil, ErrNonFiniteVector
		}
		f32 := float32(val)
		if math.IsNaN(float64(f32)) || math.IsInf(float64(f32), 0) {
			return nil, ErrNonFiniteVector
		}
		vec[i] = f32
	}
	return NormalizeL2(vec)
}

func (c *Client) backoffDelay(attempt int, retryAfter time.Duration) time.Duration {
	delay := c.initialBackoff
	for range attempt {
		delay *= 2
		if delay >= c.maxBackoff {
			delay = c.maxBackoff
			break
		}
	}
	if retryAfter > delay {
		delay = retryAfter
	}
	if delay > c.maxBackoff {
		return c.maxBackoff
	}
	return delay
}

func parseRetryAfter(value string) time.Duration {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return 0
	}
	seconds, err := strconv.Atoi(trimmed)
	if err != nil || seconds <= 0 {
		return 0
	}
	return time.Duration(seconds) * time.Second
}

func sleepWithContext(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return nil
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return fmt.Errorf("retry wait interrupted: %w", ctx.Err())
	case <-timer.C:
		return nil
	}
}
