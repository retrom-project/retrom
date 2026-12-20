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

func TestTreeIndexAndBlobIDsAreDeterministicAndInvalidateOnFileChange(t *testing.T) {
	t.Parallel()
	service := &Service{}
	baseFiles := func() []Blob {
		return []Blob{
			{LogicalPath: "www/index.html", Filename: "index.html", SHA256: strings.Repeat("a", 64), SizeBytes: 100, MediaType: "text/html"},
			{LogicalPath: "www/data/System.json", Filename: "System.json", SHA256: strings.Repeat("b", 64), SizeBytes: 250, MediaType: "application/json"},
		}
	}
	plan := runtimeclient.Resource{Kind: "FILE_TREE", Role: "game", Ordinal: 0}

	runOne := &Context{Run: model.Run{ID: "run-1"}, Indexes: make(map[string][]Blob)}
	resOne := make(map[string]any)
	if err := service.treeResource(runOne, resOne, baseFiles(), plan, runtimeclient.Prepared{ROMHash: "h1"}); err != nil {
		t.Fatal(err)
	}
	runTwo := &Context{Run: model.Run{ID: "run-2"}, Indexes: make(map[string][]Blob)}
	resTwo := make(map[string]any)
	if err := service.treeResource(runTwo, resTwo, baseFiles(), plan, runtimeclient.Prepared{ROMHash: "h1"}); err != nil {
		t.Fatal(err)
	}

	urlOne, _ := resOne["indexUrl"].(string)
	urlTwo, _ := resTwo["indexUrl"].(string)
	idOne := strings.TrimPrefix(urlOne, "/api/v1/runs/run-1/resources/index/")
	idTwo := strings.TrimPrefix(urlTwo, "/api/v1/runs/run-2/resources/index/")
	if len(idOne) != 64 || idOne != idTwo {
		t.Fatalf("expected identical 64-hex indexId across runs, got %q vs %q", idOne, idTwo)
	}
	if runOne.Indexes[idOne][0].ID != runTwo.Indexes[idTwo][0].ID {
		t.Fatalf("expected deterministic blob ID across runs, got %q vs %q", runOne.Indexes[idOne][0].ID, runTwo.Indexes[idTwo][0].ID)
	}

	// Modifying a file's SHA256 must change the indexId and that file's blob ID.
	edited := baseFiles()
	edited[1].SHA256 = strings.Repeat("c", 64)
	runEdited := &Context{Run: model.Run{ID: "run-3"}, Indexes: make(map[string][]Blob)}
	resEdited := make(map[string]any)
	if err := service.treeResource(runEdited, resEdited, edited, plan, runtimeclient.Prepared{ROMHash: "h2"}); err != nil {
		t.Fatal(err)
	}
	idEdited := strings.TrimPrefix(resEdited["indexUrl"].(string), "/api/v1/runs/run-3/resources/index/")
	if idEdited == idOne {
		t.Fatal("editing a file did not change indexId")
	}

	// Deleting a file must change the indexId.
	deleted := baseFiles()[:1]
	runDeleted := &Context{Run: model.Run{ID: "run-4"}, Indexes: make(map[string][]Blob)}
	resDeleted := make(map[string]any)
	if err := service.treeResource(runDeleted, resDeleted, deleted, plan, runtimeclient.Prepared{ROMHash: "h3"}); err != nil {
		t.Fatal(err)
	}
	idDeleted := strings.TrimPrefix(resDeleted["indexUrl"].(string), "/api/v1/runs/run-4/resources/index/")
	if idDeleted == idOne || idDeleted == idEdited {
		t.Fatal("deleting a file did not change indexId")
	}

	// Different resource roles with identical paths never collide in blob IDs.
	rtpPlan := runtimeclient.Resource{Kind: "FILE_TREE", Role: "rtp", Ordinal: 0}
	runRTP := &Context{Run: model.Run{ID: "run-5"}, Indexes: make(map[string][]Blob)}
	resRTP := make(map[string]any)
	if err := service.treeResource(runRTP, resRTP, baseFiles(), rtpPlan, runtimeclient.Prepared{ROMHash: "h1"}); err != nil {
		t.Fatal(err)
	}
	idRTP := strings.TrimPrefix(resRTP["indexUrl"].(string), "/api/v1/runs/run-5/resources/index/")
	if idRTP == idOne || runRTP.Indexes[idRTP][0].ID == runOne.Indexes[idOne][0].ID {
		t.Fatal("different resource roles collided in indexId or blob ID")
	}
}
