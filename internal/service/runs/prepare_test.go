package runs

import (
	"encoding/json"
	"testing"

	"retrom/internal/model"
	"retrom/internal/runtimeclient"
)

func TestTranslationContentTargetPrefersSavedContext(t *testing.T) {
	t.Parallel()
	mzConfig := json.RawMessage(`{"content":{"kind":"RPG_MAKER_PROJECT","engine":"RPGMZ","entryFile":"index.html"}}`)
	mvSaved := &model.Extinfo{Content: json.RawMessage(`{"kind":"RPG_MAKER_PROJECT","engine":"RPGMV","entryFile":"www/index.html"}`)}

	cases := []struct {
		name       string
		config     json.RawMessage
		saved      *model.Extinfo
		wantKind   string
		wantEngine string
	}{
		{"ordinary_launch", mzConfig, nil, "RPG_MAKER_PROJECT", "RPGMZ"},
		{"saved_with_empty_content_falls_back", mzConfig, &model.Extinfo{}, "RPG_MAKER_PROJECT", "RPGMZ"},
		{"saved_with_whitespace_content_falls_back", mzConfig, &model.Extinfo{Content: json.RawMessage("  ")}, "RPG_MAKER_PROJECT", "RPGMZ"},
		{"saved_context_overrides_runtime_config", mzConfig, mvSaved, "RPG_MAKER_PROJECT", "RPGMV"},
		{"malformed_saved_content_does_not_fall_back", mzConfig, &model.Extinfo{Content: json.RawMessage(`{bad}`)}, "", ""},
		{"malformed_runtime_config", json.RawMessage(`{bad}`), nil, "", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			gotKind, gotEngine := translationContentTarget(tc.config, tc.saved)
			if gotKind != tc.wantKind || gotEngine != tc.wantEngine {
				t.Fatalf("translationContentTarget = (%q, %q), want (%q, %q)", gotKind, gotEngine, tc.wantKind, tc.wantEngine)
			}
		})
	}
}

func TestTranslationMatchesTargetHandlesMultiEngineAndSavedContext(t *testing.T) {
	t.Parallel()
	providerRaw := json.RawMessage(`{
		"providerId": "retrom-runtime",
		"targets": [
			{"id": "rpgmaker-mv", "inputs": [{"role": "game", "kind": "ISOLATED_WEB"}, {"role": "translation", "kind": "ROM_BLOB"}]},
			{"id": "rpgmaker-mz", "inputs": [{"role": "game", "kind": "ISOLATED_WEB"}, {"role": "translation", "kind": "ROM_BLOB"}]},
			{"id": "rpgmaker-xp", "inputs": [{"role": "game", "kind": "FILE_TREE"}]},
			{"id": "wolf", "inputs": [{"role": "game", "kind": "FILE_TREE"}, {"role": "translation", "kind": "ROM_BLOB"}]}
		]
	}`)
	client := &runtimeclient.Client{
		Catalog: model.Catalog{Providers: []json.RawMessage{providerRaw}},
		Bindings: []runtimeclient.Binding{
			{CoreID: "rpgmaker", ProviderID: "retrom-runtime", TargetID: "rpgmaker-mv", PlatformIDs: []string{"rpgmaker"}, ContentKinds: []string{"RPG_MAKER_PROJECT"}, Engine: "RPGMV"},
			{CoreID: "rpgmaker", ProviderID: "retrom-runtime", TargetID: "rpgmaker-mz", PlatformIDs: []string{"rpgmaker"}, ContentKinds: []string{"RPG_MAKER_PROJECT"}, Engine: "RPGMZ"},
			{CoreID: "rpgmaker", ProviderID: "retrom-runtime", TargetID: "rpgmaker-xp", PlatformIDs: []string{"rpgmaker"}, ContentKinds: []string{"RPG_MAKER_PROJECT"}, Engine: "RPGXP"},
			{CoreID: "wolf_web", ProviderID: "retrom-runtime", TargetID: "wolf", PlatformIDs: []string{"wolf"}, ContentKinds: []string{"WOLF_PROJECT"}},
		},
	}
	svc := &Service{Runtime: client}
	rpgDir := model.Directory{PlatformID: "rpgmaker", DefaultCoreID: "rpgmaker", CoreIDs: []string{"rpgmaker"}}
	wolfDir := model.Directory{PlatformID: "wolf", DefaultCoreID: "wolf_web", CoreIDs: []string{"wolf_web"}}
	mvCfg := json.RawMessage(`{"content":{"kind":"RPG_MAKER_PROJECT","engine":"RPGMV"}}`)
	mzCfg := json.RawMessage(`{"content":{"kind":"RPG_MAKER_PROJECT","engine":"RPGMZ"}}`)
	xpCfg := json.RawMessage(`{"content":{"kind":"RPG_MAKER_PROJECT","engine":"RPGXP"}}`)
	wolfCfg := json.RawMessage(`{"content":{"kind":"WOLF_PROJECT"}}`)

	mvActive := model.GameTranslation{CoreID: "rpgmaker", Engine: "rpgmaker-mv"}
	mzActive := model.GameTranslation{CoreID: "rpgmaker", Engine: "rpgmaker-mz"}
	xpActive := model.GameTranslation{CoreID: "rpgmaker", Engine: "rpgmaker-xp"}
	wolfActive := model.GameTranslation{CoreID: "wolf_web", Engine: "wolf"}

	mvSaved := &model.Extinfo{CoreID: "rpgmaker", Content: json.RawMessage(`{"kind":"RPG_MAKER_PROJECT","engine":"RPGMV"}`)}
	mzSaved := &model.Extinfo{CoreID: "rpgmaker", Content: json.RawMessage(`{"kind":"RPG_MAKER_PROJECT","engine":"RPGMZ"}`)}

	cases := []struct {
		name   string
		svc    *Service
		cfg    json.RawMessage
		dir    model.Directory
		coreID string
		saved  *model.Extinfo
		active model.GameTranslation
		want   bool
	}{
		{"rpgmv_matches_current", svc, mvCfg, rpgDir, "", nil, mvActive, true},
		{"rpgmv_rejected_after_switch_to_mz", svc, mzCfg, rpgDir, "rpgmaker", nil, mvActive, false},
		{"mz_active_rejected_when_restoring_mv_save", svc, mzCfg, rpgDir, "rpgmaker", mvSaved, mzActive, false},
		{"mv_active_matches_frozen_mv_save_despite_current_mz", svc, mzCfg, rpgDir, "rpgmaker", mvSaved, mvActive, true},
		{"mz_active_matches_frozen_mz_save_using_saved_core", svc, mvCfg, rpgDir, "", mzSaved, mzActive, true},
		{"unsupported_xp_target_rejected", svc, xpCfg, rpgDir, "rpgmaker", nil, xpActive, false},
		{"core_mismatch_rejected", svc, mvCfg, rpgDir, "other", nil, mvActive, false},
		{"nil_runtime_handled_safely", &Service{}, mvCfg, rpgDir, "rpgmaker", nil, mvActive, false},
		{"wolf_matches_without_binding_engine", svc, wolfCfg, wolfDir, "", nil, wolfActive, true},
		{"wolf_rejects_wrong_engine", svc, wolfCfg, wolfDir, "", nil, model.GameTranslation{CoreID: "wolf_web", Engine: "softpal"}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			got := tc.svc.translationMatchesTarget(tc.cfg, tc.dir, tc.coreID, tc.saved, tc.active)
			if got != tc.want {
				t.Fatalf("translationMatchesTarget = %t, want %t", got, tc.want)
			}
		})
	}
}
