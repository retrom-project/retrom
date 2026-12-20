package scans

import (
	"encoding/json"
	"errors"
	"testing"

	"retrom/internal/model"
)

func TestConfigureWithLaunchFallbackRetriesOriginalOnAmbiguousPatches(t *testing.T) {
	t.Parallel()
	var calls []map[string]any
	want := json.RawMessage(`{"content":{"kind":"KIRIKIRI_PROJECT","entryFile":"data.xp3"}}`)
	got, err := configureWithLaunchFallback(func(payload map[string]any) (json.RawMessage, error) {
		calls = append(calls, payload)
		if len(calls) == 1 {
			return nil, &model.RuntimeContentError{Code: "RUNTIME_LAUNCH_REQUIRED", Message: "multiple launches"}
		}
		return want, nil
	}, map[string]any{"platformId": "kirikiri"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if string(got) != string(want) || len(calls) != 2 {
		t.Fatalf("got=%s calls=%d", got, len(calls))
	}
	if _, hasSelection := calls[0]["selection"]; hasSelection {
		t.Fatal("initial configure call must not pre-select original")
	}
	selection, ok := calls[1]["selection"].(map[string]any)
	if !ok || selection["launch"] != "original" {
		t.Fatalf("expected fallback selection.launch=original, got %#v", calls[1]["selection"])
	}
}

func TestConfigureWithLaunchFallbackPreservesOtherContentErrors(t *testing.T) {
	t.Parallel()
	cause := &model.RuntimeContentError{Code: "RUNTIME_PATCH_MANIFEST_INVALID", Message: "tampered"}
	count := 0
	_, err := configureWithLaunchFallback(func(map[string]any) (json.RawMessage, error) {
		count++
		return nil, cause
	}, map[string]any{"platformId": "kirikiri"})
	if !errors.Is(err, cause) || count != 1 {
		t.Fatalf("expected single fail-closed call returning %v, got err=%v calls=%d", cause, err, count)
	}
}
