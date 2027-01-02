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
	if err = f.Repository.DeleteInputProfile(ctx, userA, "core", "fceumm", "", 1400); err != nil {
		t.Fatal(err)
	}
	if err = f.Repository.DeleteInputProfile(ctx, userA, "core", "fceumm", "", 1401); err != nil {
		t.Fatalf("expected idempotent delete, got %v", err)
	}
	afterDelete, err := f.Repository.EffectiveInputProfiles(ctx, userA, "fceumm", f.Game.ID)
	assertEffectiveTiers(t, afterDelete, err, true, false, true)
}

func mustExtPatch(t *testing.T, raw string) model.PatchInputProfileExtInfoInput {
	t.Helper()
	var patch model.PatchInputProfileExtInfoInput
	if err := json.Unmarshal([]byte(raw), &patch); err != nil {
		t.Fatal(err)
	}
	return patch
}

func assertProfileTouchDisabled(t *testing.T, profile model.UserInputProfile, wantStick string) {
	t.Helper()
	if profile.ExtInfo.Touch == nil || profile.ExtInfo.Touch.GamepadEnabled == nil ||
		*profile.ExtInfo.Touch.GamepadEnabled {
		t.Fatalf("unexpected gamepadEnabled: %+v", profile.ExtInfo)
	}
	if wantStick != "" && (profile.ExtInfo.Touch.StickMode == nil || *profile.ExtInfo.Touch.StickMode != wantStick) {
		t.Fatalf("unexpected stickMode: %+v", profile.ExtInfo)
	}
}

func TestInputProfilesExtInfoPatchAndPartDelete(t *testing.T) {
	t.Parallel()
	repository := testsupport.Database(t)
	ctx := t.Context()
	userID := uuid.NewString()
	bindings := json.RawMessage(`{"ports":{"0":{"keyboard":{"south":["KeyP"]}}}}`)

	created, err := repository.PatchInputProfileExtInfo(
		ctx, userID, uuid.NewString(), "core", "kirikiri2",
		mustExtPatch(t, `{"touch":{"gamepadEnabled":false}}`), 1000,
	)
	if err != nil || created.Version != 1 {
		t.Fatalf("patch create failed: %+v err=%v", created, err)
	}
	assertProfileTouchDisabled(t, created, "")

	merged, err := repository.PatchInputProfileExtInfo(
		ctx, userID, uuid.NewString(), "core", "kirikiri2",
		mustExtPatch(t, `{"touch":{"stickMode":"FIXED"}}`), 1100,
	)
	if err != nil || merged.Version != 2 {
		t.Fatalf("patch merge failed: %+v err=%v", merged, err)
	}
	assertProfileTouchDisabled(t, merged, model.TouchStickModeFixed)

	withBindings, err := repository.UpsertInputProfile(
		ctx, userID, uuid.NewString(), "core", "kirikiri2", bindings, &merged.Version, 1200,
	)
	if err != nil {
		t.Fatal(err)
	}
	assertProfileTouchDisabled(t, withBindings, model.TouchStickModeFixed)

	if err = repository.DeleteInputProfile(ctx, userID, "core", "kirikiri2", model.InputProfilePartBindings, 1300); err != nil {
		t.Fatal(err)
	}
	eff, err := repository.EffectiveInputProfiles(ctx, userID, "kirikiri2", "")
	if err != nil || eff.Core == nil || !model.IsEmptyInputProfileBindings(eff.Core.Bindings) {
		t.Fatalf("expected bindings cleared and extInfo kept: %+v err=%v", eff.Core, err)
	}
	assertProfileTouchDisabled(t, *eff.Core, model.TouchStickModeFixed)

	if err = repository.DeleteInputProfile(ctx, userID, "core", "kirikiri2", model.InputProfilePartExtInfo, 1400); err != nil {
		t.Fatal(err)
	}
	eff, err = repository.EffectiveInputProfiles(ctx, userID, "kirikiri2", "")
	if err != nil || eff.Core != nil {
		t.Fatalf("expected row deleted after clearing both parts: %+v err=%v", eff.Core, err)
	}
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
