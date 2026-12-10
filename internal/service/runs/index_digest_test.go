package runs

import (
	"errors"
	"strings"
	"testing"

	"retrom/internal/model"
	"retrom/internal/runtimeclient"
)

func TestMappedTreeIndexDigestPreservesCompleteContentIdentity(t *testing.T) {
	t.Parallel()
	selected := []Blob{
		{LogicalPath: "game/画面<&\u2028>.exe", SHA256: strings.Repeat("a", 64), SizeBytes: 123},
		{LogicalPath: "game/base/config.int", SHA256: strings.Repeat("b", 64), SizeBytes: 3},
	}
	plan := runtimeclient.Resource{
		Kind: "FILE_TREE", IndexDigest: "b886cc3c9b940aae4f7773b81113da7c45720f6abfc0de47a5cbad8874b11b7f",
		Paths: map[string]string{"game/画面<&\u2028>.exe": "画面<&\u2028>.exe", "game/base/config.int": "base/config.int"},
	}
	run := &Context{Run: model.Run{ID: "run-id"}, Indexes: make(map[string][]Blob)}
	resource := make(map[string]any)
	service := &Service{}
	complete := strings.Repeat("d", 64)
	if err := service.treeResource(run, resource, selected, plan, runtimeclient.Prepared{ROMHash: complete}); err != nil {
		t.Fatal(err)
	}
	if resource["contentDigest"] != complete || resource["indexDigest"] != plan.IndexDigest {
		t.Fatal("projected file index changed the complete game identity")
	}
	if len(run.Indexes) != 1 {
		t.Fatal("verified projection did not publish exactly one index")
	}
}

func TestMappedTreeDigestMismatchPublishesNoIndex(t *testing.T) {
	t.Parallel()
	service := &Service{}
	for _, expected := range []string{"invalid", strings.Repeat("f", 64)} {
		run := &Context{Run: model.Run{ID: "run-id"}, Indexes: make(map[string][]Blob)}
		err := service.treeResource(run, make(map[string]any), []Blob{{LogicalPath: "engine.exe", SHA256: strings.Repeat("a", 64), SizeBytes: 10}},
			runtimeclient.Resource{Kind: "FILE_TREE", IndexDigest: expected}, runtimeclient.Prepared{})
		if !errors.Is(err, model.ErrInvalid) || len(run.Indexes) != 0 {
			t.Fatal("changed projection was exposed")
		}
	}
}

func TestUnrequestedIndexDigestKeepsReleasedResourceShape(t *testing.T) {
	t.Parallel()
	service := &Service{}
	run := &Context{Run: model.Run{ID: "run-id"}, Indexes: make(map[string][]Blob)}
	resource := make(map[string]any)
	if err := service.treeResource(run, resource, []Blob{{LogicalPath: "engine.exe"}}, runtimeclient.Resource{Kind: "FILE_TREE"},
		runtimeclient.Prepared{ROMHash: "released-identity"}); err != nil {
		t.Fatal(err)
	}
	if _, exists := resource["indexDigest"]; exists || resource["contentDigest"] != "released-identity" {
		t.Fatal("unrequested projection digest changed an existing Provider input")
	}
}
