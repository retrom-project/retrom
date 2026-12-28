package model

import (
	"encoding/json"
	"fmt"
	"regexp"
)

const (
	InputProfileScopeGlobal = "global"
	InputProfileScopeCore   = "core"
	InputProfileScopeGame   = "game"
	InputProfileGlobalKey   = "default"

	MaxInputProfileJSONBytes        = 32 * 1024
	MaxInputKeysPerAction           = 4
	MaxInputGamepadSourcesPerAction = 2
)

var (
	inputCoreKeyPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)
	inputKeyCodePattern = regexp.MustCompile(`^[A-Za-z0-9_]{1,32}$`)

	canonicalInputActions = map[string]bool{
		"dpad_up": true, "dpad_down": true, "dpad_left": true, "dpad_right": true,
		"south": true, "east": true, "west": true, "north": true,
		"l1": true, "r1": true, "l2": true, "r2": true, "l3": true, "r3": true,
		"select": true, "start": true,
		"lstick_up": true, "lstick_down": true, "lstick_left": true, "lstick_right": true,
		"rstick_up": true, "rstick_down": true, "rstick_left": true, "rstick_right": true,
	}

	validInputPortKeys = map[string]bool{
		"0": true, "1": true, "2": true, "3": true,
	}
)

type (
	GamepadSource struct {
		Kind  string `json:"kind"`
		Index int    `json:"index"`
		Dir   *int   `json:"dir,omitempty"`
	}

	PortInputBindings struct {
		Keyboard map[string][]string        `json:"keyboard,omitempty"`
		Gamepad  map[string][]GamepadSource `json:"gamepad,omitempty"`
	}

	InputProfileBindings struct {
		Ports map[string]PortInputBindings `json:"ports"`
	}

	UserInputProfile struct {
		ID          string               `json:"id"`
		Scope       string               `json:"scope"`
		ScopeKey    string               `json:"scopeKey"`
		Bindings    InputProfileBindings `json:"bindings"`
		Version     int64                `json:"version"`
		CreatedAtMs int64                `json:"createdAtMs"`
		UpdatedAtMs int64                `json:"updatedAtMs"`
		GameTitle   string               `json:"gameTitle,omitempty"`
		CoreName    string               `json:"coreName,omitempty"`
	}

	EffectiveInputProfiles struct {
		Global *UserInputProfile `json:"global,omitempty"`
		Core   *UserInputProfile `json:"core,omitempty"`
		Game   *UserInputProfile `json:"game,omitempty"`
	}

	UpsertInputProfileInput struct {
		Bindings        InputProfileBindings `json:"bindings"`
		ExpectedVersion *int64               `json:"expectedVersion,omitempty"`
	}
)

func ValidInputProfileScope(scope string) bool {
	return OneOf(scope, InputProfileScopeGlobal, InputProfileScopeCore, InputProfileScopeGame)
}

func ValidInputProfileScopeKey(scope, scopeKey string) bool {
	switch scope {
	case InputProfileScopeGlobal:
		return scopeKey == InputProfileGlobalKey
	case InputProfileScopeCore:
		return inputCoreKeyPattern.MatchString(scopeKey)
	case InputProfileScopeGame:
		return UUID(scopeKey)
	default:
		return false
	}
}

func ValidateInputProfileBindings(bindings InputProfileBindings) (json.RawMessage, error) {
	if bindings.Ports == nil {
		return nil, Invalid("bindings.ports")
	}
	for portKey, port := range bindings.Ports {
		if !validInputPortKeys[portKey] {
			return nil, Invalid("bindings.ports")
		}
		if err := validatePortInputBindings(port); err != nil {
			return nil, err
		}
	}
	encoded, err := json.Marshal(bindings)
	if err != nil {
		return nil, fmt.Errorf("encode input profile bindings: %w", err)
	}
	if len(encoded) > MaxInputProfileJSONBytes {
		return nil, Invalid("bindings")
	}
	return encoded, nil
}

func validatePortInputBindings(port PortInputBindings) error {
	for action, codes := range port.Keyboard {
		if !canonicalInputActions[action] || codes == nil || len(codes) > MaxInputKeysPerAction {
			return Invalid("bindings.keyboard")
		}
		seen := make(map[string]bool, len(codes))
		for _, code := range codes {
			if !inputKeyCodePattern.MatchString(code) || seen[code] {
				return Invalid("bindings.keyboard")
			}
			seen[code] = true
		}
	}
	for action, sources := range port.Gamepad {
		if !canonicalInputActions[action] || sources == nil || len(sources) > MaxInputGamepadSourcesPerAction {
			return Invalid("bindings.gamepad")
		}
		for _, src := range sources {
			if !validGamepadSource(src) {
				return Invalid("bindings.gamepad")
			}
		}
	}
	return nil
}

func validGamepadSource(src GamepadSource) bool {
	switch src.Kind {
	case "button":
		return src.Dir == nil && src.Index >= 0 && src.Index <= 16
	case "axis":
		return src.Dir != nil && (*src.Dir == -1 || *src.Dir == 1) && src.Index >= 0 && src.Index <= 3
	default:
		return false
	}
}
