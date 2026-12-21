package accounts

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"retrom/internal/model"
	"retrom/internal/temporary"
)

type fakeRedisServer struct {
	listener  net.Listener
	evalCalls atomic.Int64
	delCalls  atomic.Int64
	mu        sync.Mutex
	counts    map[string]int64
}

func startFakeRedis(t *testing.T) (*temporary.Redis, *fakeRedisServer) {
	t.Helper()
	var lc net.ListenConfig
	ln, err := lc.Listen(t.Context(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen fake redis: %v", err)
	}
	srv := &fakeRedisServer{
		listener: ln,
		counts:   make(map[string]int64),
	}
	go srv.serve()
	t.Cleanup(func() {
		_ = ln.Close()
	})
	client, err := temporary.New(ln.Addr().String(), "test:")
	if err != nil {
		t.Fatalf("create temporary redis client: %v", err)
	}
	t.Cleanup(func() {
		if closeErr := client.Close(); closeErr != nil {
			t.Errorf("close temporary redis client: %v", closeErr)
		}
	})
	return client, srv
}

func (f *fakeRedisServer) serve() {
	for {
		conn, err := f.listener.Accept()
		if err != nil {
			return
		}
		go f.handleConn(conn)
	}
}

func (f *fakeRedisServer) handleConn(conn net.Conn) {
	defer func() { _ = conn.Close() }()
	reader := bufio.NewReader(conn)
	for {
		args, err := readRESPArray(reader)
		if err != nil {
			return
		}
		if len(args) == 0 {
			continue
		}
		cmd := strings.ToUpper(args[0])
		switch cmd {
		case "HELLO":
			_, _ = io.WriteString(conn, "-ERR unknown command\r\n")
		case "CLIENT", "PING":
			_, _ = io.WriteString(conn, "+OK\r\n")
		case "EVAL":
			f.evalCalls.Add(1)
			key := ""
			if len(args) >= 4 {
				key = args[3]
			}
			f.mu.Lock()
			f.counts[key]++
			count := f.counts[key]
			f.mu.Unlock()
			_, _ = fmt.Fprintf(conn, ":%d\r\n", count)
		case "DEL":
			f.delCalls.Add(1)
			f.mu.Lock()
			for _, key := range args[1:] {
				delete(f.counts, key)
			}
			f.mu.Unlock()
			_, _ = io.WriteString(conn, ":1\r\n")
		default:
			_, _ = io.WriteString(conn, "+OK\r\n")
		}
	}
}

func readRESPArray(reader *bufio.Reader) ([]string, error) {
	line, err := reader.ReadString('\n')
	if err != nil {
		return nil, err
	}
	line = strings.TrimRight(line, "\r\n")
	if !strings.HasPrefix(line, "*") {
		return nil, io.EOF
	}
	count, err := strconv.Atoi(line[1:])
	if err != nil || count < 0 {
		return nil, io.EOF
	}
	args := make([]string, 0, count)
	for range count {
		sizeLine, sizeErr := reader.ReadString('\n')
		if sizeErr != nil {
			return nil, sizeErr
		}
		sizeLine = strings.TrimRight(sizeLine, "\r\n")
		if !strings.HasPrefix(sizeLine, "$") {
			return nil, io.EOF
		}
		size, convErr := strconv.Atoi(sizeLine[1:])
		if convErr != nil || size < 0 {
			return nil, io.EOF
		}
		buf := make([]byte, size+2)
		if _, readErr := io.ReadFull(reader, buf); readErr != nil {
			return nil, readErr
		}
		args = append(args, string(buf[:size]))
	}
	return args, nil
}

func TestRateLimitEnforcedByDefault(t *testing.T) {
	t.Parallel()
	redisClient, fake := startFakeRedis(t)
	svc := &Service{
		Redis:   redisClient,
		LinkKey: []byte("0123456789abcdef0123456789abcdef"),
	}

	for attempt := range 2 {
		if err := svc.rate(t.Context(), "login-user", "alice", 2); err != nil {
			t.Fatalf("attempt %d unexpectedly failed: %v", attempt+1, err)
		}
	}
	if err := svc.rate(t.Context(), "login-user", "alice", 2); !errors.Is(err, model.ErrRateLimited) {
		t.Fatalf("3rd attempt error = %v, want %v", err, model.ErrRateLimited)
	}
	if got := fake.evalCalls.Load(); got != 3 {
		t.Fatalf("Redis EVAL calls = %d, want 3", got)
	}

	if err := svc.clearLoginRate(t.Context(), "alice"); err != nil {
		t.Fatalf("clearLoginRate failed: %v", err)
	}
	if got := fake.delCalls.Load(); got != 1 {
		t.Fatalf("Redis DEL calls = %d, want 1", got)
	}
	if err := svc.rate(t.Context(), "login-user", "alice", 2); err != nil {
		t.Fatalf("attempt after clearRate failed: %v", err)
	}

	for range 20 {
		if _, err := svc.Inspect(t.Context(), "invalid", "127.0.0.1"); !errors.Is(err, model.ErrNotFound) {
			t.Fatalf("Inspect within limit error = %v, want %v", err, model.ErrNotFound)
		}
	}
	if _, err := svc.Inspect(t.Context(), "invalid", "127.0.0.1"); !errors.Is(err, model.ErrRateLimited) {
		t.Fatalf("Inspect over limit error = %v, want %v", err, model.ErrRateLimited)
	}
}

func TestRateLimitBypassedWhenDisabled(t *testing.T) {
	t.Parallel()
	redisClient, fake := startFakeRedis(t)
	svc := &Service{
		Redis:            redisClient,
		LinkKey:          []byte("0123456789abcdef0123456789abcdef"),
		DisableRateLimit: true,
	}

	for range 10 {
		if err := svc.rate(t.Context(), "login-user", "alice", 1); err != nil {
			t.Fatalf("rate with DisableRateLimit=true failed: %v", err)
		}
	}
	if err := svc.clearLoginRate(t.Context(), "alice"); err != nil {
		t.Fatalf("clearLoginRate with DisableRateLimit=true failed: %v", err)
	}
	for range 25 {
		if _, err := svc.Inspect(t.Context(), "invalid", "127.0.0.1"); !errors.Is(err, model.ErrNotFound) {
			t.Fatalf("Inspect with DisableRateLimit=true error = %v, want %v", err, model.ErrNotFound)
		}
	}
	if got := fake.evalCalls.Load(); got != 0 {
		t.Fatalf("Redis EVAL calls = %d, want 0", got)
	}
	if got := fake.delCalls.Load(); got != 0 {
		t.Fatalf("Redis DEL calls = %d, want 0", got)
	}

	nilRedisSvc := &Service{DisableRateLimit: true}
	if err := nilRedisSvc.rate(t.Context(), "initialize", "127.0.0.1", 1); err != nil {
		t.Fatalf("rate with nil Redis and DisableRateLimit=true failed: %v", err)
	}
	if err := nilRedisSvc.clearLoginRate(t.Context(), "alice"); err != nil {
		t.Fatalf("clearLoginRate with nil Redis and DisableRateLimit=true failed: %v", err)
	}
}
