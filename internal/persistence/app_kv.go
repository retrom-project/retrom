package persistence

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"

	"github.com/jackc/pgx/v5"

	"retrom/internal/model"
)

func ensureStructValueType[T any](key string) error {
	if reflect.TypeFor[T]().Kind() != reflect.Struct {
		return fmt.Errorf("app_kv_tab key %q requires struct value type: %w", key, model.ErrInvalid)
	}
	return nil
}

// GetKV loads one strongly typed JSON entry from app_kv_tab by key.
func GetKV[T any](ctx context.Context, r *Repository, spec model.KVSpec[T]) (model.KVRecord[T], bool, error) {
	if err := ensureStructValueType[T](spec.Key); err != nil {
		return model.KVRecord[T]{}, false, err
	}
	if spec.Key == "" {
		return model.KVRecord[T]{}, false, fmt.Errorf("empty kv key: %w", model.ErrInvalid)
	}
	var rec model.KVRecord[T]
	var raw []byte
	err := r.db.QueryRow(ctx, `SELECT id,kv_key,value,version,updated_by_user_id,created_at_ms,updated_at_ms
 FROM app_kv_tab WHERE kv_key=$1`, spec.Key).Scan(
		&rec.ID, &rec.Key, &raw, &rec.Version, &rec.UpdatedByUserID, &rec.CreatedAtMs, &rec.UpdatedAtMs,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.KVRecord[T]{}, false, nil
	}
	if err != nil {
		return model.KVRecord[T]{}, false, failure("read app_kv "+spec.Key, err)
	}
	if err = json.Unmarshal(raw, &rec.Value); err != nil {
		return model.KVRecord[T]{}, false, fmt.Errorf("decode app_kv %s: %w", spec.Key, err)
	}
	return rec, true, nil
}

// SetKV upserts one strongly typed JSON entry into app_kv_tab and increments its version.
func SetKV[T any](ctx context.Context, r *Repository, spec model.KVSpec[T],
	value T, updatedBy string, nowMs int64,
) (model.KVRecord[T], error) {
	if err := ensureStructValueType[T](spec.Key); err != nil {
		return model.KVRecord[T]{}, err
	}
	if spec.Key == "" {
		return model.KVRecord[T]{}, fmt.Errorf("empty kv key: %w", model.ErrInvalid)
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return model.KVRecord[T]{}, fmt.Errorf("encode app_kv %s: %w", spec.Key, err)
	}
	rec := model.KVRecord[T]{
		Key:             spec.Key,
		Value:           value,
		UpdatedByUserID: updatedBy,
	}
	err = r.db.QueryRow(ctx, `INSERT INTO app_kv_tab (
 kv_key,value,version,updated_by_user_id,created_at_ms,updated_at_ms
) VALUES ($1,$2::jsonb,1,$3,$4,$4)
ON CONFLICT (kv_key) DO UPDATE SET
 value=EXCLUDED.value,
 version=app_kv_tab.version+1,
 updated_by_user_id=EXCLUDED.updated_by_user_id,
 updated_at_ms=EXCLUDED.updated_at_ms
RETURNING id,version,created_at_ms,updated_at_ms`,
		spec.Key, raw, updatedBy, nowMs).Scan(&rec.ID, &rec.Version, &rec.CreatedAtMs, &rec.UpdatedAtMs)
	if err != nil {
		return model.KVRecord[T]{}, failure("write app_kv "+spec.Key, err)
	}
	return rec, nil
}

// DeleteKV removes one entry from app_kv_tab if present.
func DeleteKV[T any](ctx context.Context, r *Repository, spec model.KVSpec[T]) error {
	if spec.Key == "" {
		return fmt.Errorf("empty kv key: %w", model.ErrInvalid)
	}
	return r.Execute(ctx, `DELETE FROM app_kv_tab WHERE kv_key=$1`, spec.Key)
}
