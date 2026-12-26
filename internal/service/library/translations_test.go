package library

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"retrom/internal/model"
)

func TestInspectTranslationConfigExtractsKindEngineAndOverlay(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name       string
		raw        json.RawMessage
		coreID     string
		wantKind   string
		wantEngine string
		wantOver   bool
	}{
		{
			name:       "rpgmaker_mv_without_overlay",
			raw:        json.RawMessage(`{"content":{"kind":"RPG_MAKER_PROJECT","engine":"RPGMV","entryFile":"www/index.html"},"cores":{"rpgmaker":{"options":{}}}}`),
			coreID:     "rpgmaker",
			wantKind:   "RPG_MAKER_PROJECT",
			wantEngine: "RPGMV",
			wantOver:   false,
		},
		{
			name:       "rpgmaker_mz_with_overlay",
			raw:        json.RawMessage(`{"content":{"kind":"RPG_MAKER_PROJECT","engine":"RPGMZ","entryFile":"index.html"},"cores":{"rpgmaker":{"options":{"overlayRoot":".retrom/patches/mtool"}}}}`),
			coreID:     "rpgmaker",
			wantKind:   "RPG_MAKER_PROJECT",
			wantEngine: "RPGMZ",
			wantOver:   true,
		},
		{
			name:       "rpgmaker_empty_overlay_string",
			raw:        json.RawMessage(`{"content":{"kind":"RPG_MAKER_PROJECT","engine":"RPGXP"},"cores":{"rpgmaker":{"options":{"overlayRoot":""}}}}`),
			coreID:     "rpgmaker",
			wantKind:   "RPG_MAKER_PROJECT",
			wantEngine: "RPGXP",
			wantOver:   false,
		},
		{
			name:       "wolf_with_overlay_for_matching_core",
			raw:        json.RawMessage(`{"content":{"kind":"WOLF_PROJECT"},"cores":{"wolf_web":{"options":{"overlayRoot":".retrom/patches/chs"}}}}`),
			coreID:     "wolf_web",
			wantKind:   "WOLF_PROJECT",
			wantEngine: "",
			wantOver:   true,
		},
		{
			name:       "wolf_overlay_does_not_leak_to_other_core",
			raw:        json.RawMessage(`{"content":{"kind":"WOLF_PROJECT"},"cores":{"wolf_web":{"options":{"overlayRoot":".retrom/patches/chs"}}}}`),
			coreID:     "other",
			wantKind:   "WOLF_PROJECT",
			wantEngine: "",
			wantOver:   false,
		},
		{
			name:       "invalid_json",
			raw:        json.RawMessage(`not-json`),
			coreID:     "rpgmaker",
			wantKind:   "",
			wantEngine: "",
			wantOver:   false,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			gotKind, gotEngine, gotOver := inspectTranslationConfig(tc.raw, tc.coreID)
			if gotKind != tc.wantKind || gotEngine != tc.wantEngine || gotOver != tc.wantOver {
				t.Fatalf("inspectTranslationConfig(%s, %q) = (%q, %q, %t), want (%q, %q, %t)",
					tc.raw, tc.coreID, gotKind, gotEngine, gotOver, tc.wantKind, tc.wantEngine, tc.wantOver)
			}
		})
	}
}

func TestFilterTranslationsStateIsolatesByCoreAndEngine(t *testing.T) {
	t.Parallel()
	items := []model.GameTranslation{
		{ID: "tr-mv", CoreID: "rpgmaker", Engine: "rpgmaker-mv", Enabled: true},
		{ID: "tr-mz-1", CoreID: "rpgmaker", Engine: "rpgmaker-mz", Enabled: false},
		{ID: "tr-mz-2", CoreID: "rpgmaker", Engine: "rpgmaker-mz", Enabled: false},
		{ID: "tr-wolf", CoreID: "wolf_web", Engine: "wolf", Enabled: true},
	}

	mzState := filterTranslationsState(model.GameTranslationsState{
		Supported: true,
		CoreID:    "rpgmaker",
		Engine:    "rpgmaker-mz",
		Items:     []model.GameTranslation{},
	}, items)
	if len(mzState.Items) != 2 || mzState.Items[0].ID != "tr-mz-1" || mzState.Items[1].ID != "tr-mz-2" {
		t.Fatalf("mzState items = %+v, want only tr-mz-1 and tr-mz-2", mzState.Items)
	}
	if mzState.ActiveTranslationID != nil {
		t.Fatalf("mzState activeTranslationId = %v, want nil when enabled item belongs to rpgmaker-mv", *mzState.ActiveTranslationID)
	}

	mvState := filterTranslationsState(model.GameTranslationsState{
		Supported: true,
		CoreID:    "rpgmaker",
		Engine:    "rpgmaker-mv",
		Items:     []model.GameTranslation{},
	}, items)
	if len(mvState.Items) != 1 || mvState.Items[0].ID != "tr-mv" {
		t.Fatalf("mvState items = %+v, want only tr-mv", mvState.Items)
	}
	if mvState.ActiveTranslationID == nil || *mvState.ActiveTranslationID != "tr-mv" {
		t.Fatalf("mvState activeTranslationId = %v, want tr-mv", mvState.ActiveTranslationID)
	}
}

func TestValidateActivatableTranslationRejectsMismatchAndUnsupported(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name    string
		ctx     translationContext
		item    model.GameTranslation
		wantErr error
	}{
		{
			name:    "matching_engine",
			ctx:     translationContext{supported: true, effectiveCore: "rpgmaker", engine: "rpgmaker-mz"},
			item:    model.GameTranslation{CoreID: "rpgmaker", Engine: "rpgmaker-mz"},
			wantErr: nil,
		},
		{
			name:    "mismatched_rpg_engine",
			ctx:     translationContext{supported: true, effectiveCore: "rpgmaker", engine: "rpgmaker-mz"},
			item:    model.GameTranslation{CoreID: "rpgmaker", Engine: "rpgmaker-mv"},
			wantErr: model.ErrInvalid,
		},
		{
			name:    "unsupported_target_empty_engine",
			ctx:     translationContext{supported: false, effectiveCore: "rpgmaker", engine: ""},
			item:    model.GameTranslation{CoreID: "rpgmaker", Engine: "rpgmaker-mv"},
			wantErr: model.ErrInvalid,
		},
		{
			name:    "unsupported_target_same_engine_string",
			ctx:     translationContext{supported: false, effectiveCore: "rpgmaker", engine: "rpgmaker-mv"},
			item:    model.GameTranslation{CoreID: "rpgmaker", Engine: "rpgmaker-mv"},
			wantErr: model.ErrInvalid,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			err := validateActivatableTranslation(tc.ctx, tc.item)
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("validateActivatableTranslation(%+v, %+v) = %v, want %v", tc.ctx, tc.item, err, tc.wantErr)
			}
		})
	}
}

func TestTranslationServiceRequiresAdminBeforeReads(t *testing.T) {
	t.Parallel()
	svc := &Service{}
	member := model.Principal{User: model.User{Role: "user"}}
	if _, err := svc.Translations(t.Context(), member, "game", "rpgmaker"); !errors.Is(err, model.ErrForbidden) {
		t.Fatalf("Translations err = %v, want ErrForbidden", err)
	}
	if _, err := svc.UploadTranslation(t.Context(), member, "game", "rpgmaker", "zh", "zh-Hans", true, strings.NewReader("{}")); !errors.Is(err, model.ErrForbidden) {
		t.Fatalf("UploadTranslation err = %v, want ErrForbidden", err)
	}
	if _, err := svc.SetActiveTranslation(t.Context(), member, "game", nil); !errors.Is(err, model.ErrForbidden) {
		t.Fatalf("SetActiveTranslation err = %v, want ErrForbidden", err)
	}
	if _, _, err := svc.OpenTranslation(t.Context(), member, "game", "id"); !errors.Is(err, model.ErrForbidden) {
		t.Fatalf("OpenTranslation err = %v, want ErrForbidden", err)
	}
	if err := svc.DeleteTranslation(t.Context(), member, "game", "id"); !errors.Is(err, model.ErrForbidden) {
		t.Fatalf("DeleteTranslation err = %v, want ErrForbidden", err)
	}
}
