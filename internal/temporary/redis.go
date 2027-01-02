package temporary

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"

	"retrom/internal/model"
)

type Redis struct {
	client *redis.Client
	prefix string
}

const (
	maximumHashFields = 100_000
	maximumHashBytes  = 64 * 1024 * 1024
)

func New(address, prefix string) (*Redis, error) {
	if !strings.Contains(address, "://") {
		address = "redis://" + address
	}
	options, err := redis.ParseURL(address)
	if err != nil {
		return nil, fmt.Errorf("Redis configuration: %w", err)
	}
	options.PoolSize = 20
	options.DialTimeout = 3 * time.Second
	options.ReadTimeout = 5 * time.Second
	options.WriteTimeout = 5 * time.Second
	options.ContextTimeoutEnabled = true
	options.MaxRetries = 2
	return &Redis{client: redis.NewClient(options), prefix: prefix}, nil
}
func (r *Redis) Close() error { return temporaryError(r.client.Close()) }
func (r *Redis) Get(ctx context.Context, key string) (string, error) {
	value, err := r.client.Get(ctx, r.prefix+key).Result()
	if errors.Is(err, redis.Nil) {
		return "", model.ErrContextExpired
	}
	return value, temporaryError(err)
}

func (r *Redis) GetBytes(ctx context.Context, key string) ([]byte, error) {
	value, err := r.client.Get(ctx, r.prefix+key).Bytes()
	if errors.Is(err, redis.Nil) {
		return nil, model.ErrContextExpired
	}
	return value, temporaryError(err)
}

func (r *Redis) Set(ctx context.Context, key, value string, ttl time.Duration) error {
	if len(value) > 8*1024*1024 || ttl <= 0 {
		return model.ErrInvalid
	}
	return temporaryError(r.client.Set(ctx, r.prefix+key, value, ttl).Err())
}

func (r *Redis) SetBytes(ctx context.Context, key string, value []byte, ttl time.Duration) error {
	if len(value) > 8*1024*1024 || ttl <= 0 {
		return model.ErrInvalid
	}
	return temporaryError(r.client.Set(ctx, r.prefix+key, value, ttl).Err())
}

func (r *Redis) Delete(ctx context.Context, key string) error {
	return temporaryError(r.client.Del(ctx, r.prefix+key).Err())
}

func (r *Redis) PutHash(ctx context.Context, key string, values map[string]string, ttl time.Duration) error {
	if ttl <= 0 || len(values) > maximumHashFields {
		return model.ErrInvalid
	}
	total := 0
	for field, value := range values {
		total += len(field) + len(value)
	}
	if total > maximumHashBytes {
		return model.ErrInvalid
	}
	_, err := r.client.TxPipelined(ctx, func(pipe redis.Pipeliner) error {
		pipe.HSet(ctx, r.prefix+key, values)
		pipe.Expire(ctx, r.prefix+key, ttl)
		return nil
	})
	return temporaryError(err)
}

func (r *Redis) HashValue(ctx context.Context, key, field string, ttl time.Duration) (string, error) {
	values, err := r.HashValues(ctx, key, ttl, field)
	if err != nil {
		return "", err
	}
	return values[0], nil
}

// HashValues reads one or more hash fields atomically and refreshes the key TTL when all exist.
func (r *Redis) HashValues(ctx context.Context, key string, ttl time.Duration, fields ...string) ([]string, error) {
	if len(fields) == 0 {
		return nil, model.ErrInvalid
	}
	const script = `if redis.call('EXISTS',KEYS[1])==0 then return {0} end;
 local out={2};
 for i=2,#ARGV do
  local v=redis.call('HGET',KEYS[1],ARGV[i]);
  if not v then return {1} end;
  out[#out+1]=v;
 end;
 if tonumber(ARGV[1])>0 then redis.call('PEXPIRE',KEYS[1],ARGV[1]) end;
 return out`
	args := make([]any, 0, len(fields)+1)
	args = append(args, ttl.Milliseconds())
	for _, field := range fields {
		args = append(args, field)
	}
	result, err := r.client.Eval(ctx, script, []string{r.prefix + key}, args...).Slice()
	if err != nil {
		return nil, temporaryError(err)
	}
	if len(result) < 1 {
		return nil, model.ErrUnavailable
	}
	status, ok := result[0].(int64)
	if !ok {
		return nil, model.ErrUnavailable
	}
	switch status {
	case 0:
		return nil, model.ErrContextExpired
	case 1:
		return nil, model.ErrNotFound
	case 2:
		if len(result) != len(fields)+1 {
			return nil, model.ErrUnavailable
		}
		values := make([]string, len(fields))
		for i := range fields {
			value, valid := result[i+1].(string)
			if !valid {
				return nil, model.ErrUnavailable
			}
			values[i] = value
		}
		return values, nil
	default:
		return nil, model.ErrUnavailable
	}
}

func (r *Redis) Exists(ctx context.Context, key string) (bool, error) {
	n, err := r.client.Exists(ctx, r.prefix+key).Result()
	if err != nil {
		return false, temporaryError(err)
	}
	return n > 0, nil
}
func (r *Redis) Ping(ctx context.Context) error { return temporaryError(r.client.Ping(ctx).Err()) }
func (r *Redis) Limit(ctx context.Context, subject string, maximum int) error {
	return r.LimitWindow(ctx, subject, maximum, 15*time.Minute)
}

// LimitWindow increments a fixed-window counter for subject and returns model.ErrRateLimited
// when the count exceeds maximum within window.
func (r *Redis) LimitWindow(ctx context.Context, subject string, maximum int, window time.Duration) error {
	if maximum <= 0 || window <= 0 {
		return model.ErrInvalid
	}
	const script = `local n=redis.call('INCR',KEYS[1]);
 if n==1 then redis.call('PEXPIRE',KEYS[1],ARGV[1]) end; return n`
	count, err := r.client.Eval(ctx, script, []string{r.prefix + "limit:" + subject}, window.Milliseconds()).Int64()
	if err != nil {
		return temporaryError(err)
	}
	if count > int64(maximum) {
		return model.ErrRateLimited
	}
	return nil
}

func temporaryError(err error) error {
	if err == nil {
		return nil
	}
	return fmt.Errorf("temporary store: %w: %w", model.ErrUnavailable, err)
}
