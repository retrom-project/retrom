//go:build integration

package persistence_test

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/testsupport"
)

func TestInputProfilesUpsertAndCAS(t *testing.T) {
	t.Parallel()
	repository := testsupport.Database(t)
	ctx := t.Context()
	userA := uuid.NewString()

	bindingsV1 := json.RawMessage(`{"ports":{"0":{"keyboard":{"south":["KeyP"]}}}}`)
	bindingsV2 := json.RawMessage(`{"ports":{"0":{"keyboard":{"south":["Space"],"east":[]}}}}`)
	zero, one, stale := int64(0), int64(1), int64(9)

	globalA, err := repository.UpsertInputProfile(
		ctx, userA, uuid.NewString(), "global", "default", bindingsV1, &zero, 1000,
	)
	if err != nil || globalA.Version != 1 || globalA.Scope != "global" || globalA.ScopeKey != "default" {
		t.Fatalf("create global profile failed: %+v err=%v", globalA, err)
	}
	if _, err = repository.UpsertInputProfile(
		ctx, userA, uuid.NewString(), "global", "default", bindingsV2, &zero, 1100,
	); !errors.Is(err, model.ErrConflict) {
		t.Fatalf("expected conflict on duplicate create, got %v", err)
	}
	if _, err = repository.UpsertInputProfile(
		ctx, userA, uuid.NewString(), "global", "default", bindingsV2, &stale, 1200,
	); !errors.Is(err, model.ErrConflict) {
		t.Fatalf("expected conflict on stale version, got %v", err)
	}
	updatedA, err := repository.UpsertInputProfile(
		ctx, userA, uuid.NewString(), "global", "default", bindingsV2, &one, 1300,
	)
	if err != nil || updatedA.Version != 2 || len(updatedA.Bindings.Ports["0"].Keyboard["east"]) != 0 {
		t.Fatalf("update global profile failed: %+v err=%v", updatedA, err)
	}
}

func TestInputProfilesEffectiveListIsolationAndDelete(t *testing.T) {
	t.Parallel()
	f := testsupport.Library(t)
	f.Publish(t)
	ctx := t.Context()
	userA, userB := f.Principal.User.ID, uuid.NewString()
	bindings := json.RawMessage(`{"ports":{"0":{"keyboard":{"south":["KeyP"]}}}}`)

	mustUpsertProfile(t, f, userA, "global", "default", bindings, 1000)
	mustUpsertProfile(t, f, userA, "core", "fceumm", bindings, 1100)
	mustUpsertProfile(t, f, userA, "game", f.Game.ID, bindings, 1200)
	mustUpsertProfile(t, f, userB, "global", "default", bindings, 1300)

	effectiveA, err := f.Repository.EffectiveInputProfiles(ctx, userA, "fceumm", f.Game.ID)
	assertEffectiveTiers(t, effectiveA, err, true, true, true)
	effectiveB, err := f.Repository.EffectiveInputProfiles(ctx, userB, "fceumm", f.Game.ID)
	assertEffectiveTiers(t, effectiveB, err, true, false, false)

	listed, err := f.Repository.InputProfiles(ctx, userA, "", true)
	if err != nil || len(listed) != 3 || listed[2].GameTitle == "" {
		t.Fatalf("list profiles: %+v err=%v", listed, err)
	}
	if err = f.Repository.DeleteInputProfile(ctx, userA, "core", "fceumm"); err != nil {
		t.Fatal(err)
	}
	if err = f.Repository.DeleteInputProfile(ctx, userA, "core", "fceumm"); err != nil {
		t.Fatalf("expected idempotent delete, got %v", err)
	}
	afterDelete, err := f.Repository.EffectiveInputProfiles(ctx, userA, "fceumm", f.Game.ID)
	assertEffectiveTiers(t, afterDelete, err, true, false, true)
}

func assertEffectiveTiers(
	t *testing.T, got model.EffectiveInputProfiles, err error, wantGlobal, wantCore, wantGame bool,
) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
	if (got.Global != nil) != wantGlobal || (got.Core != nil) != wantCore || (got.Game != nil) != wantGame {
		t.Fatalf("effective=%+v want=(%v,%v,%v)", got, wantGlobal, wantCore, wantGame)
	}
}

func mustUpsertProfile(
	t *testing.T, f testsupport.Fixture, userID, scope, scopeKey string, bindings json.RawMessage, now int64,
) {
	t.Helper()
	if _, err := f.Repository.UpsertInputProfile(
		t.Context(), userID, uuid.NewString(), scope, scopeKey, bindings, nil, now,
	); err != nil {
		t.Fatal(err)
	}
}
