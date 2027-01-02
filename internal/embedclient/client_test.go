package embedclient

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestClientOmitsDimensionsWhenZeroAndAuthWhenEmpty(t *testing.T) {
	t.Parallel()
	var gotPath string
	var gotAuth string
	var rawBody map[string]any

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotAuth = r.Header.Get("Authorization")
		if err := json.NewDecoder(r.Body).Decode(&rawBody); err != nil {
			t.Errorf("decode body: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"index":1,"embedding":[0,3,4]},{"index":0,"embedding":[3,4,0]}]}`))
	}))
	defer server.Close()

	client, err := New(Options{
		BaseURL: server.URL + "/v1/",
		Model:   "@cf/baai/bge-m3",
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}

	res, err := client.Embed(t.Context(), []string{"first", "second"})
	if err != nil {
		t.Fatalf("Embed: %v", err)
	}
	if gotPath != "/v1/embeddings" {
		t.Fatalf("path = %q, want /v1/embeddings", gotPath)
	}
	if gotAuth != "" {
		t.Fatalf("expected empty Authorization header, got %q", gotAuth)
	}
	if _, hasDims := rawBody["dimensions"]; hasDims {
		t.Fatalf("expected dimensions omitted when 0, body=%v", rawBody)
	}
	if res.Dimensions != 3 || len(res.Vectors) != 2 {
		t.Fatalf("unexpected result metadata: dim=%d count=%d", res.Dimensions, len(res.Vectors))
	}
	// Ordered strictly by index and L2 normalized: [3,4,0] -> [0.6,0.8,0], [0,3,4] -> [0,0.6,0.8].
	if math.Abs(float64(res.Vectors[0][0])-0.6) > 1e-5 || math.Abs(float64(res.Vectors[0][1])-0.8) > 1e-5 {
		t.Fatalf("vector[0] = %v, want [0.6 0.8 0]", res.Vectors[0])
	}
	if math.Abs(float64(res.Vectors[1][1])-0.6) > 1e-5 || math.Abs(float64(res.Vectors[1][2])-0.8) > 1e-5 {
		t.Fatalf("vector[1] = %v, want [0 0.6 0.8]", res.Vectors[1])
	}
}

func TestClientSendsBearerAndDimensionsWhenPositive(t *testing.T) {
	t.Parallel()
	var gotAuth string
	var gotDims float64

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if d, ok := body["dimensions"].(float64); ok {
			gotDims = d
		}
		_, _ = w.Write([]byte(`{"data":[{"index":0,"embedding":[1,0,0,0]}]}`))
	}))
	defer server.Close()

	client, err := New(Options{
		BaseURL:    server.URL,
		APIKey:     "cf-secret-token",
		Model:      "text-embedding-3-small",
		Dimensions: 4,
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	vec, err := client.EmbedOne(t.Context(), "hello")
	if err != nil {
		t.Fatalf("EmbedOne: %v", err)
	}
	if gotAuth != "Bearer cf-secret-token" {
		t.Fatalf("Authorization = %q", gotAuth)
	}
	if gotDims != 4 {
		t.Fatalf("dimensions sent = %v, want 4", gotDims)
	}
	if len(vec) != 4 || vec[0] != 1 {
		t.Fatalf("unexpected vec = %v", vec)
	}
}

func TestClientRetriesTransientErrorsAndRespectsContext(t *testing.T) {
	t.Parallel()
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		n := attempts.Add(1)
		if n == 1 {
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"error":"rate limited"}`))
			return
		}
		if n == 2 {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`upstream unavailable`))
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"index":0,"embedding":[1,1]}]}`))
	}))
	defer server.Close()

	client, err := New(Options{
		BaseURL:        server.URL,
		Model:          "bge-m3",
		MaxRetries:     3,
		InitialBackoff: time.Millisecond,
		MaxBackoff:     5 * time.Millisecond,
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	res, err := client.Embed(t.Context(), []string{"retry me"})
	if err != nil {
		t.Fatalf("expected retry success, got %v", err)
	}
	if attempts.Load() != 3 || res.Dimensions != 2 {
		t.Fatalf("attempts=%d dim=%d", attempts.Load(), res.Dimensions)
	}

	// Context cancellation aborts retry backoff immediately.
	slowServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer slowServer.Close()

	slowClient, err := New(Options{
		BaseURL:        slowServer.URL,
		Model:          "bge-m3",
		MaxRetries:     3,
		InitialBackoff: 5 * time.Second,
		MaxBackoff:     10 * time.Second,
	})
	if err != nil {
		t.Fatalf("New slowClient: %v", err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	_, err = slowClient.Embed(ctx, []string{"cancel me"})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected context.DeadlineExceeded, got %v", err)
	}
}

func TestClientClassifiesContextLengthAndNonRetryableErrors(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name      string
		status    int
		body      string
		wantErr   error
		wantCalls int32
	}{
		{
			name:      "http_413_payload_too_large",
			status:    http.StatusRequestEntityTooLarge,
			body:      "payload too large",
			wantErr:   ErrContextLengthExceeded,
			wantCalls: 1,
		},
		{
			name:      "http_400_context_length",
			status:    http.StatusBadRequest,
			body:      `{"error":{"message":"This model's maximum context length is 512 tokens"}}`,
			wantErr:   ErrContextLengthExceeded,
			wantCalls: 1,
		},
		{
			name:      "http_422_too_many_tokens",
			status:    http.StatusUnprocessableEntity,
			body:      `{"detail":"input is too long: too many tokens"}`,
			wantErr:   ErrContextLengthExceeded,
			wantCalls: 1,
		},
		{
			name:      "http_401_unauthorized_no_retry",
			status:    http.StatusUnauthorized,
			body:      `{"error":"invalid api key"}`,
			wantErr:   ErrUpstreamStatus,
			wantCalls: 1,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				calls.Add(1)
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer server.Close()

			client, err := New(Options{
				BaseURL:        server.URL,
				Model:          "bge-m3",
				MaxRetries:     3,
				InitialBackoff: time.Millisecond,
			})
			if err != nil {
				t.Fatalf("New: %v", err)
			}
			_, err = client.Embed(t.Context(), []string{"text"})
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("err = %v, want %v", err, tc.wantErr)
			}
			if calls.Load() != tc.wantCalls {
				t.Fatalf("calls = %d, want %d", calls.Load(), tc.wantCalls)
			}
		})
	}
}

func TestClientRejectsInvalidResponses(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name       string
		dimensions int
		inputs     []string
		body       string
		wantErr    error
	}{
		{
			name:    "count_mismatch",
			inputs:  []string{"a", "b"},
			body:    `{"data":[{"index":0,"embedding":[1,0]}]}`,
			wantErr: ErrInvalidResponse,
		},
		{
			name:    "duplicate_index",
			inputs:  []string{"a", "b"},
			body:    `{"data":[{"index":0,"embedding":[1,0]},{"index":0,"embedding":[0,1]}]}`,
			wantErr: ErrInvalidResponse,
		},
		{
			name:    "out_of_range_index",
			inputs:  []string{"a"},
			body:    `{"data":[{"index":2,"embedding":[1,0]}]}`,
			wantErr: ErrInvalidResponse,
		},
		{
			name:    "non_uniform_dimensions",
			inputs:  []string{"a", "b"},
			body:    `{"data":[{"index":0,"embedding":[1,0]},{"index":1,"embedding":[1,0,0]}]}`,
			wantErr: ErrDimensionMismatch,
		},
		{
			name:       "configured_dimension_mismatch",
			dimensions: 4,
			inputs:     []string{"a"},
			body:       `{"data":[{"index":0,"embedding":[1,0]}]}`,
			wantErr:    ErrDimensionMismatch,
		},
		{
			name:    "zero_norm_vector",
			inputs:  []string{"a"},
			body:    `{"data":[{"index":0,"embedding":[0,0,0]}]}`,
			wantErr: ErrZeroNormVector,
		},
		{
			name:    "float32_overflow_inf",
			inputs:  []string{"a"},
			body:    `{"data":[{"index":0,"embedding":[1e300,0]}]}`,
			wantErr: ErrNonFiniteVector,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(tc.body))
			}))
			defer server.Close()

			client, err := New(Options{
				BaseURL:    server.URL,
				Model:      "bge-m3",
				Dimensions: tc.dimensions,
			})
			if err != nil {
				t.Fatalf("New: %v", err)
			}
			_, err = client.Embed(t.Context(), tc.inputs)
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("err = %v, want %v", err, tc.wantErr)
			}
		})
	}
}
