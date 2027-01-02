package scans

import (
	"encoding/json"
	"testing"

	"retrom/internal/model"
)

func replacementFiles(keys ...string) []model.ContentFile {
	files := make([]model.ContentFile, 0, len(keys))
	for _, key := range keys {
		files = append(files, model.ContentFile{LogicalKey: key})
	}
	return files
}

func decodeConfig(t *testing.T, raw json.RawMessage) (map[string]string, map[string]map[string]map[string]any) {
	t.Helper()
	var config struct {
		Content map[string]string
		Cores   map[string]struct{ Options map[string]any }
	}
	if err := json.Unmarshal(raw, &config); err != nil {
		t.Fatal(err)
	}
	cores := map[string]map[string]map[string]any{}
	for id, core := range config.Cores {
		cores[id] = map[string]map[string]any{"options": core.Options}
	}
	return config.Content, cores
}

func TestReplacementRetainsSelectedEntryAndCoreOptions(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"kirikiri2":{"options":{"engineMode":"KIRIKIRI_Z"}}},` +
		`"content":{"kind":"KIRIKIRI_PROJECT","entryFile":"data/startup.tjs"}}`)
	next := json.RawMessage(`{"content":{"kind":"KIRIKIRI_PROJECT","entryFile":"data.xp3"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("data.xp3", "data/startup.tjs"))
	if err != nil {
		t.Fatal(err)
	}
	content, cores := decodeConfig(t, result)
	if content["entryFile"] != "data/startup.tjs" || cores["kirikiri2"]["options"]["engineMode"] != "KIRIKIRI_Z" {
		t.Fatalf("reviewer selection lost: %s", result)
	}
}

func TestReplacementUsesNewEntryWhenSelectionIsGone(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"content":{"kind":"KIRIKIRI_PROJECT","entryFile":"dtcn.xp3"}}`)
	next := json.RawMessage(`{"content":{"kind":"KIRIKIRI_PROJECT","entryFile":"data.xp3"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("data.xp3"))
	if err != nil || string(result) != string(next) {
		t.Fatalf("missing entry retained: %s %v", result, err)
	}
	kindChanged := json.RawMessage(`{"content":{"kind":"ONS_PROJECT","entryFile":"0.txt"}}`)
	result, err = retainReviewerSelections(previous, kindChanged, replacementFiles("dtcn.xp3", "0.txt"))
	if err != nil || string(result) != string(kindChanged) {
		t.Fatalf("selection crossed content kinds: %s %v", result, err)
	}
}

func TestReplacementRetainsBGIRootAndEncoding(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"ethornell":{"options":{"textEncoding":"gbk"}}},` +
		`"content":{"kind":"BGI_PROJECT","entryFile":"game/system.arc"}}`)
	next := json.RawMessage(`{"cores":{"ethornell":{"options":{"textEncoding":"cp932"}}},` +
		`"content":{"kind":"BGI_PROJECT","entryFile":"system.arc"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("system.arc", "game/system.arc"))
	if err != nil {
		t.Fatal(err)
	}
	content, cores := decodeConfig(t, result)
	if content["entryFile"] != "game/system.arc" || cores["ethornell"]["options"]["textEncoding"] != "gbk" {
		t.Fatalf("BGI reviewer selection lost: %s", result)
	}
}

func TestReplacementRetainsYurisEncoding(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"yuris":{"options":{"textEncoding":"gbk"}}},` +
		`"content":{"kind":"YURIS_PROJECT"}}`)
	next := json.RawMessage(`{"cores":{"yuris":{"options":{"textEncoding":"auto"}}},` +
		`"content":{"kind":"YURIS_PROJECT"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("pac/bn.ypf", "pac/sc.ypf"))
	if err != nil {
		t.Fatal(err)
	}
	_, cores := decodeConfig(t, result)
	if cores["yuris"]["options"]["textEncoding"] != "gbk" {
		t.Fatalf("YU-RIS reviewer encoding selection lost: %s", result)
	}
}

func TestReplacementRetainsFvpEncoding(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"rfvp":{"options":{"textEncoding":"gbk"}}},` +
		`"content":{"kind":"FVP_PROJECT"}}`)
	next := json.RawMessage(`{"cores":{"rfvp":{"options":{"textEncoding":"auto"}}},` +
		`"content":{"kind":"FVP_PROJECT"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("game.hcb", "graph.bin"))
	if err != nil {
		t.Fatal(err)
	}
	_, cores := decodeConfig(t, result)
	if cores["rfvp"]["options"]["textEncoding"] != "gbk" {
		t.Fatalf("FVP reviewer encoding selection lost: %s", result)
	}
}

func TestReplacementRetainsRenpyEngineVersion(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"renpy_web":{"options":{"engineVersion":"renpy7"}}},` +
		`"content":{"kind":"RENPY_PROJECT"}}`)
	next := json.RawMessage(`{"cores":{"renpy_web":{"options":{"engineVersion":"auto"}}},` +
		`"content":{"kind":"RENPY_PROJECT"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("game/data.rpa", "game/script.rpyc"))
	if err != nil {
		t.Fatal(err)
	}
	_, cores := decodeConfig(t, result)
	if cores["renpy_web"]["options"]["engineVersion"] != "renpy7" {
		t.Fatalf("Ren'Py reviewer engineVersion selection lost: %s", result)
	}
}

func TestReplacementRetainsCmvsOptions(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"cmvs":{"options":{"textEncoding":"utf-8","engineProfile":"cmvs-20160201"}}},` +
		`"content":{"kind":"CMVS_PROJECT"}}`)
	next := json.RawMessage(`{"cores":{"cmvs":{"options":{"textEncoding":"auto","engineProfile":"auto"}}},` +
		`"content":{"kind":"CMVS_PROJECT"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("data/pack/start.ps3", "data/pack/script.cpz"))
	if err != nil {
		t.Fatal(err)
	}
	_, cores := decodeConfig(t, result)
	if cores["cmvs"]["options"]["textEncoding"] != "utf-8" || cores["cmvs"]["options"]["engineProfile"] != "cmvs-20160201" {
		t.Fatalf("CMVS reviewer option selection lost: %s", result)
	}
}

func TestReplacementRetainsSystemNnnEncoding(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"systemnnn":{"options":{"textEncoding":"gbk"}}},` +
		`"content":{"kind":"SYSTEMNNN_PROJECT"}}`)
	next := json.RawMessage(`{"cores":{"systemnnn":{"options":{"textEncoding":"auto"}}},` +
		`"content":{"kind":"SYSTEMNNN_PROJECT"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("spt/sys.spt", "init/game.xtx"))
	if err != nil {
		t.Fatal(err)
	}
	_, cores := decodeConfig(t, result)
	if cores["systemnnn"]["options"]["textEncoding"] != "gbk" {
		t.Fatalf("SystemNNN reviewer encoding selection lost: %s", result)
	}
}

func TestReplacementRetainsRealLiveAndAvg32Nls(t *testing.T) {
	t.Parallel()
	for _, kind := range []string{"REALLIVE_PROJECT", "AVG32_PROJECT"} {
		previous := json.RawMessage(`{"cores":{"siglus":{"options":{"nls":"gbk"}}},"content":{"kind":"` + kind + `"}}`)
		next := json.RawMessage(`{"cores":{"siglus":{"options":{"nls":"auto"}}},"content":{"kind":"` + kind + `"}}`)
		result, err := retainReviewerSelections(previous, next, replacementFiles("Gameexe.ini", "SEEN.TXT"))
		if err != nil {
			t.Fatal(err)
		}
		_, cores := decodeConfig(t, result)
		if cores["siglus"]["options"]["nls"] != "gbk" {
			t.Fatalf("%s reviewer nls selection lost: %s", kind, result)
		}
	}
}

func TestReplacementRetainsXsystem4Encoding(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"xsystem4":{"options":{"textEncoding":"gbk"}}},` +
		`"content":{"kind":"XSYSTEM4_PROJECT"}}`)
	next := json.RawMessage(`{"cores":{"xsystem4":{"options":{"textEncoding":"auto"}}},` +
		`"content":{"kind":"XSYSTEM4_PROJECT"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("System40.ini", "Game.ain"))
	if err != nil {
		t.Fatal(err)
	}
	_, cores := decodeConfig(t, result)
	if cores["xsystem4"]["options"]["textEncoding"] != "gbk" {
		t.Fatalf("AliceSoft System 4 reviewer encoding selection lost: %s", result)
	}
}

func TestReplacementRetainsXsystem35Encoding(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"xsystem35":{"options":{"textEncoding":"gbk"}}},` +
		`"content":{"kind":"XSYSTEM35_PROJECT"}}`)
	next := json.RawMessage(`{"cores":{"xsystem35":{"options":{"textEncoding":"auto"}}},` +
		`"content":{"kind":"XSYSTEM35_PROJECT"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("System39.ini", "GameSA.ALD"))
	if err != nil {
		t.Fatal(err)
	}
	_, cores := decodeConfig(t, result)
	if cores["xsystem35"]["options"]["textEncoding"] != "gbk" {
		t.Fatalf("AliceSoft System 3.x reviewer encoding selection lost: %s", result)
	}
}

func TestReplacementRetainsAi5Encoding(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"ai5":{"options":{"textEncoding":"gbk"}}},` +
		`"content":{"kind":"AI5WIN_PROJECT"}}`)
	next := json.RawMessage(`{"cores":{"ai5":{"options":{"textEncoding":"auto"}}},` +
		`"content":{"kind":"AI5WIN_PROJECT"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("AI5WIN.INI", "MES.ARC"))
	if err != nil {
		t.Fatal(err)
	}
	_, cores := decodeConfig(t, result)
	if cores["ai5"]["options"]["textEncoding"] != "gbk" {
		t.Fatalf("AI5WIN reviewer encoding selection lost: %s", result)
	}
}

func TestReplacementRetainsLoveOptionsWithoutEntryFile(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"love":{"options":{"custom":"kept"}}},` +
		`"content":{"kind":"LOVE_PROJECT"}}`)
	next := json.RawMessage(`{"cores":{"love":{"options":{"custom":"default"}}},` +
		`"content":{"kind":"LOVE_PROJECT"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("main.lua", "conf.lua"))
	if err != nil {
		t.Fatal(err)
	}
	content, cores := decodeConfig(t, result)
	if content["kind"] != "LOVE_PROJECT" || content["entryFile"] != "" || cores["love"]["options"]["custom"] != "kept" {
		t.Fatalf("LOVE replacement selection unexpected: %s", result)
	}
}

func TestReplacementRetainsLoveEngineVersion(t *testing.T) {
	t.Parallel()
	for _, selected := range []string{"love11", "love12"} {
		previous := json.RawMessage(`{"cores":{"love":{"options":{"engineVersion":"` + selected + `"}}},` +
			`"content":{"kind":"LOVE_PROJECT"}}`)
		next := json.RawMessage(`{"cores":{"love":{"options":{"engineVersion":"auto"}}},` +
			`"content":{"kind":"LOVE_PROJECT"}}`)
		result, err := retainReviewerSelections(previous, next, replacementFiles("main.lua", "conf.lua"))
		if err != nil {
			t.Fatal(err)
		}
		content, cores := decodeConfig(t, result)
		if content["kind"] != "LOVE_PROJECT" || content["entryFile"] != "" || cores["love"]["options"]["engineVersion"] != selected {
			t.Fatalf("LÖVE reviewer engineVersion selection %s lost: %s", selected, result)
		}
	}
}

func TestReplacementRetainsJ2meScreenSize(t *testing.T) {
	t.Parallel()
	for _, selected := range []string{"128x128", "176x208", "320x240"} {
		previous := json.RawMessage(`{"cores":{"j2me":{"options":{"screenSize":"` + selected + `"}}},` +
			`"content":{"kind":"SINGLE_FILE","entryFile":"tower.jar"}}`)
		next := json.RawMessage(`{"content":{"kind":"SINGLE_FILE","entryFile":"tower.jar"}}`)
		result, err := retainReviewerSelections(previous, next, replacementFiles("tower.jar"))
		if err != nil {
			t.Fatal(err)
		}
		content, cores := decodeConfig(t, result)
		if content["kind"] != "SINGLE_FILE" || content["entryFile"] != "tower.jar" || cores["j2me"]["options"]["screenSize"] != selected {
			t.Fatalf("J2ME reviewer screenSize selection %s lost: %s", selected, result)
		}
	}
}

func TestReplacementRetainsOpenshiinaEncoding(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"openshiina":{"options":{"textEncoding":"big5"}}},` +
		`"content":{"kind":"SHIINA_PROJECT"}}`)
	next := json.RawMessage(`{"cores":{"openshiina":{"options":{"textEncoding":"auto"}}},` +
		`"content":{"kind":"SHIINA_PROJECT"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("RIO.INI", "GAME_S.WAR"))
	if err != nil {
		t.Fatal(err)
	}
	_, cores := decodeConfig(t, result)
	if cores["openshiina"]["options"]["textEncoding"] != "big5" {
		t.Fatalf("ShiinaRio reviewer encoding selection lost: %s", result)
	}
}

func TestReplacementRetainsWolfOptionsWithoutEntryFile(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"wolf_web":{"options":{"textEncoding":"gbk"}}},` +
		`"content":{"kind":"WOLF_PROJECT"}}`)
	next := json.RawMessage(`{"cores":{"wolf_web":{"options":{"textEncoding":"auto"}}},` +
		`"content":{"kind":"WOLF_PROJECT"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("Data.wolf", "GamePro.exe"))
	if err != nil {
		t.Fatal(err)
	}
	content, cores := decodeConfig(t, result)
	if content["kind"] != "WOLF_PROJECT" || content["entryFile"] != "" || cores["wolf_web"]["options"]["textEncoding"] != "gbk" {
		t.Fatalf("WOLF RPG Editor reviewer encoding selection lost: %s", result)
	}
}

func TestReplacementRetainsLivemakerOptionsWithoutEntryFile(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"livenyan":{"options":{"textEncoding":"gbk"}}},` +
		`"content":{"kind":"LIVEMAKER_PROJECT"}}`)
	next := json.RawMessage(`{"cores":{"livenyan":{"options":{"textEncoding":"auto"}}},` +
		`"content":{"kind":"LIVEMAKER_PROJECT"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("Diana.exe", "live.dll"))
	if err != nil {
		t.Fatal(err)
	}
	content, cores := decodeConfig(t, result)
	if content["kind"] != "LIVEMAKER_PROJECT" || content["entryFile"] != "" || cores["livenyan"]["options"]["textEncoding"] != "gbk" {
		t.Fatalf("LiveMaker reviewer encoding selection lost: %s", result)
	}
}

func TestReplacementRetainsQlieOptionsWithoutEntryFile(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"qlie":{"options":{"textEncoding":"gbk","gbkWrappers":true,"relaxedRuby":true}}},` +
		`"content":{"kind":"QLIE_PROJECT"}}`)
	next := json.RawMessage(`{"cores":{"qlie":{"options":{"textEncoding":"auto"}}},` +
		`"content":{"kind":"QLIE_PROJECT"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("GameData/data0.pack", "GameData/data1.pack"))
	if err != nil {
		t.Fatal(err)
	}
	content, cores := decodeConfig(t, result)
	options := cores["qlie"]["options"]
	if content["kind"] != "QLIE_PROJECT" || content["entryFile"] != "" ||
		options["textEncoding"] != "gbk" || options["gbkWrappers"] != true || options["relaxedRuby"] != true {
		t.Fatalf("QLIE reviewer options lost: %s", result)
	}
}

func TestReplacementRetainsN2SystemOptionsWithoutEntryFile(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"n2system":{"options":{"textEncoding":"gbk"}}},` +
		`"content":{"kind":"N2SYSTEM_PROJECT"}}`)
	next := json.RawMessage(`{"cores":{"n2system":{"options":{"textEncoding":"auto"}}},` +
		`"content":{"kind":"N2SYSTEM_PROJECT"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("nss.npa", "system.npa", "cg.npa"))
	if err != nil {
		t.Fatal(err)
	}
	content, cores := decodeConfig(t, result)
	options := cores["n2system"]["options"]
	if content["kind"] != "N2SYSTEM_PROJECT" || content["entryFile"] != "" || options["textEncoding"] != "gbk" {
		t.Fatalf("N2System reviewer options lost: %s", result)
	}
}

func TestReplacementRetainsMajiroOptionsWithoutEntryFile(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"majiro":{"options":{"textEncoding":"gbk"}}},` +
		`"content":{"kind":"MAJIRO_PROJECT"}}`)
	next := json.RawMessage(`{"cores":{"majiro":{"options":{"textEncoding":"auto"}}},` +
		`"content":{"kind":"MAJIRO_PROJECT"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("scenario.arc", "data.arc", "majiro.env"))
	if err != nil {
		t.Fatal(err)
	}
	content, cores := decodeConfig(t, result)
	options := cores["majiro"]["options"]
	if content["kind"] != "MAJIRO_PROJECT" || content["entryFile"] != "" || options["textEncoding"] != "gbk" {
		t.Fatalf("Majiro reviewer options lost: %s", result)
	}
}

func TestReplacementRetainsNexasOptionsWithoutEntryFile(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"opennexas":{"options":{"textEncoding":"gbk"}}},` +
		`"content":{"kind":"NEXAS_PROJECT"}}`)
	next := json.RawMessage(`{"cores":{"opennexas":{"options":{"textEncoding":"auto"}}},` +
		`"content":{"kind":"NEXAS_PROJECT"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("Script.pac", "Config.pac", "System.dat"))
	if err != nil {
		t.Fatal(err)
	}
	content, cores := decodeConfig(t, result)
	options := cores["opennexas"]["options"]
	if content["kind"] != "NEXAS_PROJECT" || content["entryFile"] != "" || options["textEncoding"] != "gbk" {
		t.Fatalf("NeXAS reviewer options lost: %s", result)
	}
}

func TestReplacementRetainsAdvHDOptionsWithoutEntryFile(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"advhd":{"options":{"textEncoding":"gbk"}}},` +
		`"content":{"kind":"ADVHD_PROJECT"}}`)
	next := json.RawMessage(`{"cores":{"advhd":{"options":{"textEncoding":"auto"}}},` +
		`"content":{"kind":"ADVHD_PROJECT"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("Rio.arc", "Script.arc", "Chip.arc"))
	if err != nil {
		t.Fatal(err)
	}
	content, cores := decodeConfig(t, result)
	options := cores["advhd"]["options"]
	if content["kind"] != "ADVHD_PROJECT" || content["entryFile"] != "" || options["textEncoding"] != "gbk" {
		t.Fatalf("AdvHD reviewer options lost: %s", result)
	}
}

func TestReplacementMergesOptionsWithoutCopyingFileReferences(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"fbneo":{"parentFiles":["old.zip"],"options":{"region":"jp"}}},` +
		`"content":{"kind":"ARCADE","entryFile":"game.zip"}}`)
	next := json.RawMessage(`{"cores":{"fbneo":{"parentFiles":["new.zip"],"options":{"region":"us","dips":"a"}}},` +
		`"content":{"kind":"ARCADE","entryFile":"other.zip"}}`)
	result, err := retainReviewerSelections(previous, next, replacementFiles("game.zip", "other.zip", "new.zip"))
	if err != nil {
		t.Fatal(err)
	}
	content, cores := decodeConfig(t, result)
	options := cores["fbneo"]["options"]
	if content["entryFile"] != "other.zip" || options["region"] != "jp" || options["dips"] != "a" {
		t.Fatalf("arcade replacement merged incorrectly: %s", result)
	}
	var raw struct {
		Cores map[string]struct{ ParentFiles []string }
	}
	if err = json.Unmarshal(result, &raw); err != nil || len(raw.Cores["fbneo"].ParentFiles) != 1 || raw.Cores["fbneo"].ParentFiles[0] != "new.zip" {
		t.Fatalf("parent files copied from previous content: %s %v", result, err)
	}
}

func TestReplacementRejectsMalformedSavedConfiguration(t *testing.T) {
	t.Parallel()
	next := json.RawMessage(`{"content":{"kind":"KIRIKIRI_PROJECT","entryFile":"data.xp3"}}`)
	if _, err := retainReviewerSelections(json.RawMessage(`{"content":`), next, nil); err == nil {
		t.Fatal("malformed saved configuration accepted")
	}
	if _, err := retainReviewerSelections(json.RawMessage(`{"content":{"kind":"KIRIKIRI_PROJECT","entryFile":"a"},"cores":[]}`), next, nil); err == nil {
		t.Fatal("malformed saved cores accepted")
	}
}

func TestReplacementPreservesNewPatchOverlayManagedOptions(t *testing.T) {
	t.Parallel()
	previous := json.RawMessage(`{"cores":{"softpal":{"options":{"language":"jp","textEncoding":"sjis"}}},` +
		`"content":{"kind":"SOFTPAL_PROJECT"}}`)
	patched := json.RawMessage(`{"cores":{"softpal":{"options":{"language":"jp","textEncoding":"utf8",` +
		`"overlayRoot":".retrom/patches/cn","overlayFontPath":".retrom/patches/cn/Font.ttf"}}},` +
		`"content":{"kind":"SOFTPAL_PROJECT"}}`)
	noFont := json.RawMessage(`{"cores":{"softpal":{"options":{"language":"jp","textEncoding":"utf8",` +
		`"overlayRoot":".retrom/patches/cn"}}},"content":{"kind":"SOFTPAL_PROJECT"}}`)

	t.Run("unpatched to patched keeps new managed overlay", func(t *testing.T) {
		options := retainedCoreOptions(t, previous, patched, "softpal", "data.pac")
		assertOptionEquals(t, options, "textEncoding", "utf8")
		assertOptionEquals(t, options, "overlayRoot", ".retrom/patches/cn")
		assertOptionEquals(t, options, "overlayFontPath", ".retrom/patches/cn/Font.ttf")
		assertOptionEquals(t, options, "language", "jp")
	})

	t.Run("patched to unpatched clears managed overlay options", func(t *testing.T) {
		options := retainedCoreOptions(t, patched, previous, "softpal", "data.pac")
		assertOptionEquals(t, options, "textEncoding", "sjis")
		assertOptionEquals(t, options, "overlayRoot", nil)
		assertOptionEquals(t, options, "overlayFontPath", nil)
		assertOptionEquals(t, options, "language", "jp")
	})

	t.Run("same managed overlay drops removed font", func(t *testing.T) {
		options := retainedCoreOptions(t, patched, noFont, "softpal", "data.pac")
		assertOptionEquals(t, options, "overlayFontPath", nil)
		assertOptionEquals(t, options, "overlayRoot", ".retrom/patches/cn")
	})

	t.Run("manual non-managed overlay stays preserved", func(t *testing.T) {
		manualPrev := json.RawMessage(`{"cores":{"kirikiri2":{"options":{"overlayRoot":"localization",` +
			`"engineMode":"KIRIKIRI_Z"}}},"content":{"kind":"KIRIKIRI_PROJECT","entryFile":"data.xp3"}}`)
		manualNext := json.RawMessage(`{"content":{"kind":"KIRIKIRI_PROJECT","entryFile":"data.xp3"}}`)
		options := retainedCoreOptions(t, manualPrev, manualNext, "kirikiri2", "data.xp3", "localization/patch.xp3")
		assertOptionEquals(t, options, "overlayRoot", "localization")
		assertOptionEquals(t, options, "engineMode", "KIRIKIRI_Z")
	})

	t.Run("qlie managed overlay change does not leak gbkWrappers across schemes", func(t *testing.T) {
		qliePatched := json.RawMessage(`{"cores":{"qlie":{"options":{"textEncoding":"auto",` +
			`"gbkWrappers":true,"relaxedRuby":true,"overlayRoot":"game/.retrom/patches/cn"}}},` +
			`"content":{"kind":"QLIE_PROJECT"}}`)
		qlieUnpatched := json.RawMessage(`{"cores":{"qlie":{"options":{"textEncoding":"auto"}}},` +
			`"content":{"kind":"QLIE_PROJECT"}}`)
		options := retainedCoreOptions(t, qliePatched, qlieUnpatched, "qlie", "game/GameData/data0.pack")
		assertOptionEquals(t, options, "overlayRoot", nil)
		assertOptionEquals(t, options, "gbkWrappers", nil)
		assertOptionEquals(t, options, "relaxedRuby", true)
	})

	t.Run("n2system managed overlay change drops stale overlay options across schemes", func(t *testing.T) {
		n2Patched := json.RawMessage(`{"cores":{"n2system":{"options":{"textEncoding":"gbk",` +
			`"overlayRoot":"game/.retrom/patches/cn","overlayFontPath":"game/.retrom/patches/cn/font.ttf"}}},` +
			`"content":{"kind":"N2SYSTEM_PROJECT"}}`)
		n2Unpatched := json.RawMessage(`{"cores":{"n2system":{"options":{"textEncoding":"auto"}}},` +
			`"content":{"kind":"N2SYSTEM_PROJECT"}}`)
		options := retainedCoreOptions(t, n2Patched, n2Unpatched, "n2system", "game/nss.npa")
		assertOptionEquals(t, options, "textEncoding", "auto")
		assertOptionEquals(t, options, "overlayRoot", nil)
		assertOptionEquals(t, options, "overlayFontPath", nil)
	})

	t.Run("majiro managed overlay change drops stale overlay options across schemes", func(t *testing.T) {
		majiroPatched := json.RawMessage(`{"cores":{"majiro":{"options":{"textEncoding":"gbk",` +
			`"overlayRoot":"game/.retrom/patches/cn","overlayFontPath":"game/.retrom/patches/cn/font.ttf"}}},` +
			`"content":{"kind":"MAJIRO_PROJECT"}}`)
		majiroUnpatched := json.RawMessage(`{"cores":{"majiro":{"options":{"textEncoding":"auto"}}},` +
			`"content":{"kind":"MAJIRO_PROJECT"}}`)
		options := retainedCoreOptions(t, majiroPatched, majiroUnpatched, "majiro", "game/scenario.arc")
		assertOptionEquals(t, options, "textEncoding", "auto")
		assertOptionEquals(t, options, "overlayRoot", nil)
		assertOptionEquals(t, options, "overlayFontPath", nil)
	})

	t.Run("nexas managed overlay change drops stale overlay options across schemes", func(t *testing.T) {
		nexasPatched := json.RawMessage(`{"cores":{"opennexas":{"options":{"textEncoding":"gbk",` +
			`"overlayRoot":"game/.retrom/patches/cn","overlayFontPath":"game/.retrom/patches/cn/font.ttf"}}},` +
			`"content":{"kind":"NEXAS_PROJECT"}}`)
		nexasUnpatched := json.RawMessage(`{"cores":{"opennexas":{"options":{"textEncoding":"auto"}}},` +
			`"content":{"kind":"NEXAS_PROJECT"}}`)
		options := retainedCoreOptions(t, nexasPatched, nexasUnpatched, "opennexas", "game/Script.pac")
		assertOptionEquals(t, options, "textEncoding", "auto")
		assertOptionEquals(t, options, "overlayRoot", nil)
		assertOptionEquals(t, options, "overlayFontPath", nil)
	})

	t.Run("advhd managed overlay change drops stale overlay options across schemes", func(t *testing.T) {
		advhdPatched := json.RawMessage(`{"cores":{"advhd":{"options":{"textEncoding":"gbk",` +
			`"overlayRoot":"game/.retrom/patches/cn","overlayFontPath":"game/.retrom/patches/cn/font.ttf"}}},` +
			`"content":{"kind":"ADVHD_PROJECT"}}`)
		advhdUnpatched := json.RawMessage(`{"cores":{"advhd":{"options":{"textEncoding":"auto"}}},` +
			`"content":{"kind":"ADVHD_PROJECT"}}`)
		options := retainedCoreOptions(t, advhdPatched, advhdUnpatched, "advhd", "game/Rio.arc", "game/Script.arc")
		assertOptionEquals(t, options, "textEncoding", "auto")
		assertOptionEquals(t, options, "overlayRoot", nil)
		assertOptionEquals(t, options, "overlayFontPath", nil)
	})
}

func retainedCoreOptions(
	t *testing.T,
	previous, next json.RawMessage,
	coreID string,
	files ...string,
) map[string]any {
	t.Helper()
	result, err := retainReviewerSelections(previous, next, replacementFiles(files...))
	if err != nil {
		t.Fatal(err)
	}
	_, cores := decodeConfig(t, result)
	return cores[coreID]["options"]
}

func assertOptionEquals(t *testing.T, options map[string]any, key string, want any) {
	t.Helper()
	if options[key] != want {
		t.Fatalf("option %q = %v, want %v (all=%v)", key, options[key], want, options)
	}
}
