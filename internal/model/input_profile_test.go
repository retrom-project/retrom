package model_test

import (
	"errors"
	"testing"

	"retrom/internal/model"
)

func TestInputProfileScopeKeyValidation(t *testing.T) {
	if !model.ValidInputProfileScopeKey(model.InputProfileScopeGlobal, "default") {
		t.Fatal("expected global/default to be valid")
	}
	if model.ValidInputProfileScopeKey(model.InputProfileScopeGlobal, "other") {
		t.Fatal("expected global/other to be invalid")
	}
	if !model.ValidInputProfileScopeKey(model.InputProfileScopeCore, "snes9x") {
		t.Fatal("expected core/snes9x to be valid")
	}
	if model.ValidInputProfileScopeKey(model.InputProfileScopeCore, "Bad Core!") {
		t.Fatal("expected invalid core key to fail")
	}
	if !model.ValidInputProfileScopeKey(model.InputProfileScopeGame, "550e8400-e29b-41d4-a716-446655440000") {
		t.Fatal("expected valid game uuid")
	}
	if model.ValidInputProfileScopeKey(model.InputProfileScopeGame, "not-a-uuid") {
		t.Fatal("expected invalid game uuid to fail")
	}
}

func TestValidateInputProfileBindings(t *testing.T) {
	neg := -1
	valid := model.InputProfileBindings{
		Ports: map[string]model.PortInputBindings{
			"0": {
				Keyboard: map[string][]string{
					"south": {"KeyP", "Space"},
					"east":  {},
				},
				Gamepad: map[string][]model.GamepadSource{
					"south":      {{Kind: "button", Index: 0}},
					"lstick_up":  {{Kind: "axis", Index: 1, Dir: &neg}},
					"lstick_low": nil,
				},
			},
		},
	}
	delete(valid.Ports["0"].Gamepad, "lstick_low")
	raw, err := model.ValidateInputProfileBindings(valid)
	if err != nil {
		t.Fatalf("expected valid bindings, got %v", err)
	}
	if len(raw) == 0 {
		t.Fatal("expected encoded JSON")
	}

	invalidCases := map[string]model.InputProfileBindings{
		"nil ports": {},
		"bad port": {
			Ports: map[string]model.PortInputBindings{"4": {}},
		},
		"unknown action": {
			Ports: map[string]model.PortInputBindings{
				"0": {Keyboard: map[string][]string{"jump": {"Space"}}},
			},
		},
		"duplicate key": {
			Ports: map[string]model.PortInputBindings{
				"0": {Keyboard: map[string][]string{"south": {"KeyJ", "KeyJ"}}},
			},
		},
		"too many keys": {
			Ports: map[string]model.PortInputBindings{
				"0": {Keyboard: map[string][]string{"south": {"KeyA", "KeyB", "KeyC", "KeyD", "KeyE"}}},
			},
		},
		"bad button dir": {
			Ports: map[string]model.PortInputBindings{
				"0": {Gamepad: map[string][]model.GamepadSource{"south": {{Kind: "button", Index: 0, Dir: &neg}}}},
			},
		},
		"axis missing dir": {
			Ports: map[string]model.PortInputBindings{
				"0": {Gamepad: map[string][]model.GamepadSource{"lstick_up": {{Kind: "axis", Index: 1}}}},
			},
		},
		"axis out of range": {
			Ports: map[string]model.PortInputBindings{
				"0": {Gamepad: map[string][]model.GamepadSource{"lstick_up": {{Kind: "axis", Index: 5, Dir: &neg}}}},
			},
		},
	}
	for name, tc := range invalidCases {
		t.Run(name, func(t *testing.T) {
			if _, err := model.ValidateInputProfileBindings(tc); !errors.Is(err, model.ErrInvalid) {
				t.Fatalf("case %s: expected ErrInvalid, got %v", name, err)
			}
		})
	}
}
