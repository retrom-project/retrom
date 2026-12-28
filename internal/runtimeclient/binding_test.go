package runtimeclient

import (
	"encoding/json"
	"testing"
)

func TestBindingJSONPreservesEngineAndControlGuide(t *testing.T) {
	raw := `{
		"coreId": "rpgmaker",
		"providerId": "retrom-runtime",
		"targetId": "rpgmaker-mv",
		"platformIds": ["rpgmaker"],
		"contentKinds": ["RPG_MAKER_PROJECT"],
		"engine": "RPGMV",
		"controlGuide": {
			"summary": "RPG Maker MV",
			"schemes": [{"device": "keyboard", "label": "键盘", "groups": [{"title": "移动", "bindings": [{"action": "移动", "keys": ["↑"]}]}]}]
		},
		"inputSchema": {
			"mode": "GAMEPAD_ONLY",
			"maxLocalPorts": 1,
			"actions": [{"id": "south", "label": "确认", "group": "action"}],
			"defaults": {"ports": {"0": {"keyboard": {}, "gamepad": {"south": [{"kind": "button", "index": 0}]}}}}
		},
		"remoteKeyMap": {
			"KeyJ": 0,
			"Enter": 0,
			"Escape": 1
		}
	}`
	var binding Binding
	if err := json.Unmarshal([]byte(raw), &binding); err != nil {
		t.Fatalf("unmarshal binding: %v", err)
	}
	if binding.Engine != "RPGMV" {
		t.Fatalf("expected engine RPGMV, got %q", binding.Engine)
	}
	if len(binding.ControlGuide) == 0 {
		t.Fatal("expected controlGuide to be preserved")
	}
	if len(binding.InputSchema) == 0 {
		t.Fatal("expected inputSchema to be preserved")
	}
	if binding.RemoteKeyMap["Enter"] != 0 || binding.RemoteKeyMap["Escape"] != 1 {
		t.Fatalf("expected remoteKeyMap to be preserved, got %v", binding.RemoteKeyMap)
	}
	encoded, err := json.Marshal(binding)
	if err != nil {
		t.Fatalf("marshal binding: %v", err)
	}
	var roundTrip map[string]any
	if err := json.Unmarshal(encoded, &roundTrip); err != nil {
		t.Fatalf("unmarshal round-trip: %v", err)
	}
	if roundTrip["engine"] != "RPGMV" {
		t.Fatalf("round-trip engine mismatch: %v", roundTrip["engine"])
	}
	if _, ok := roundTrip["controlGuide"].(map[string]any); !ok {
		t.Fatalf("round-trip controlGuide missing: %v", roundTrip["controlGuide"])
	}
	if _, ok := roundTrip["inputSchema"].(map[string]any); !ok {
		t.Fatalf("round-trip inputSchema missing: %v", roundTrip["inputSchema"])
	}
	if _, ok := roundTrip["remoteKeyMap"].(map[string]any); !ok {
		t.Fatalf("round-trip remoteKeyMap missing: %v", roundTrip["remoteKeyMap"])
	}
}
