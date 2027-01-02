package httpapi

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"retrom/internal/httpapi/generated"
	"retrom/internal/model"
)

func TestClientIPTrustsInternalProxiesByDefault(t *testing.T) {
	t.Parallel()
	s := &Server{}
	cases := []struct{ name, remote, forwarded, want string }{
		{"public peer", "192.0.2.2:9000", "198.51.100.1", "192.0.2.2"},
		{"docker proxy", "172.16.16.18:9000", "198.51.100.1", "198.51.100.1"},
		{"private 10 proxy", "10.0.0.2:9000", "198.51.100.1", "198.51.100.1"},
		{"private 192 proxy", "192.168.1.2:9000", "198.51.100.1", "198.51.100.1"},
		{"loopback proxy", "127.0.0.1:9000", "198.51.100.1", "198.51.100.1"},
		{"IPv6 loopback", "[::1]:9000", "2001:db8::1", "2001:db8::1"},
		{"IPv6 private proxy", "[fd12::2]:9000", "2001:db8::1", "2001:db8::1"},
		{"IPv6 public peer", "[2001:db8::2]:9000", "198.51.100.1", "2001:db8::2"},
		{"mapped private proxy", "[::ffff:172.16.16.18]:9000", "198.51.100.1", "198.51.100.1"},
		{"internal chain", "172.29.240.2:9000", "198.51.100.1, 172.29.240.3", "198.51.100.1"},
		{"untrusted hop", "172.29.240.2:9000", "203.0.113.1, 192.0.2.5", "192.0.2.5"},
		{"LAN client", "172.16.16.18:9000", "192.168.1.50, 10.0.0.2", "192.168.1.50"},
		{"malformed hop", "172.29.240.2:9000", "198.51.100.1, garbage", "172.29.240.2"},
		{"missing header", "172.29.240.2:9000", "", "172.29.240.2"},
		{"too many hops", "172.29.240.2:9000", strings.Repeat("10.0.0.1,", 16) + "198.51.100.1", "172.29.240.2"},
		{"malformed peer", "invalid", "198.51.100.1", "unknown"},
	}
	for _, item := range cases {
		t.Run(item.name, func(t *testing.T) {
			t.Parallel()
			r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/", http.NoBody)
			r.RemoteAddr = item.remote
			r.Header.Set("X-Forwarded-For", item.forwarded)
			if value := s.clientIP(r); value != item.want {
				t.Fatalf("IP=%s want=%s", value, item.want)
			}
		})
	}
}

func TestClientIPRejectsMultipleForwardedHeaders(t *testing.T) {
	t.Parallel()
	s := &Server{}
	r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/", http.NoBody)
	r.RemoteAddr = "172.16.16.18:9000"
	r.Header.Add("X-Forwarded-For", "198.51.100.1")
	r.Header.Add("X-Forwarded-For", "203.0.113.1")
	if value := s.clientIP(r); value != "172.16.16.18" {
		t.Fatalf("multiple forwarded headers accepted: %s", value)
	}
}

func TestOriginProtectionRequiresExactSingleOrigin(t *testing.T) {
	t.Parallel()
	s := &Server{Origin: "https://retrom.example"}
	r := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/", http.NoBody)
	for _, origin := range []string{"", "https://retrom.example.evil", "null", "https://retrom.example:443"} {
		r.Header.Set("Origin", origin)
		if s.originValid(r) {
			t.Fatalf("accepted %q", origin)
		}
	}
	r.Header.Set("Origin", s.Origin)
	if !s.originValid(r) {
		t.Fatal("exact origin rejected")
	}
	r.Header.Add("Origin", s.Origin)
	if s.originValid(r) {
		t.Fatal("multiple origin headers accepted")
	}
}

func TestStrictJSONRejectsDuplicateAndTrailingInput(t *testing.T) {
	t.Parallel()
	for _, value := range []string{`{"name":"a","name":"b"}`, `{"name":"a"} {}`, `{"name":"a","other":1}`} {
		var output struct {
			Name string `json:"name"`
		}
		if err := strictJSON(strings.NewReader(value), &output); !errors.Is(err, model.ErrInvalid) {
			t.Fatalf("accepted %s: %v", value, err)
		}
	}
}

func TestContractValidatesEncodedBiosRequirementSegment(t *testing.T) {
	t.Parallel()
	validate, err := contractValidator()
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequestWithContext(t.Context(), http.MethodPut, "http://retrom.example/api/v1/admin/bios/firmware%2Fgba_bios.bin", strings.NewReader(""))
	r.Header.Set("Content-Type", "multipart/form-data; boundary=example")
	if err = validate(r); err != nil {
		t.Fatalf("encoded requirement key rejected: %v", err)
	}
	bad := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "http://retrom.example/api/v1/games/not-a-uuid", http.NoBody)
	if err = validate(bad); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("bad UUID accepted: %v", err)
	}
}

func TestHEADUsesTheExistingReadContract(t *testing.T) {
	t.Parallel()
	validate, err := contractValidator()
	if err != nil {
		t.Fatal(err)
	}
	const save = "/api/v1/saves/6dd5d52a-2702-4fa9-a56d-0573f16a68ea/payload"
	r := httptest.NewRequestWithContext(t.Context(), http.MethodHead, save, http.NoBody)
	if err = validate(r); err != nil {
		t.Fatalf("standard HEAD rejected GET contract: %v", err)
	}
	for _, path := range []string{"/api/v1/saves/not-a-uuid/payload", "/api/v1/auth/login"} {
		invalid := httptest.NewRequestWithContext(t.Context(), http.MethodHead, path, http.NoBody)
		if err = validate(invalid); err == nil {
			t.Fatalf("HEAD bypassed read contract for %s", path)
		}
	}
}

func TestResourceContractAcceptsSafeNamesAndRejectsEscapedUnsafeNames(t *testing.T) {
	t.Parallel()
	validate, err := contractValidator()
	if err != nil {
		t.Fatal(err)
	}
	const prefix = "http://retrom.example/api/v1/runs/82df08fc-a299-4831-90a3-e998553f1d18/resources/12415b92-1fda-4754-bd31-e61cf73d185d/"
	cases := []struct {
		name  string
		valid bool
	}{
		{"nes-smoke.nes", true},
		{"1941.zip", true},
		{"音乐 #1.nes", true},
		{".hidden", true},
		{"...", true},
		{".", false},
		{"..", false},
		{"nested/game.nes", false},
		{`nested\game.nes`, false},
		{"game\x00.nes", false},
	}
	for _, item := range cases {
		t.Run(item.name, func(t *testing.T) {
			t.Parallel()
			for _, rangeHeader := range []string{"", "bytes=0-63"} {
				r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, prefix+url.PathEscape(item.name), http.NoBody)
				r.Header.Set("Range", rangeHeader)
				validateErr := validate(r)
				if item.valid && validateErr != nil {
					t.Fatalf("safe resource name rejected: %v", validateErr)
				}
				if !item.valid && !errors.Is(validateErr, model.ErrInvalid) {
					t.Fatalf("unsafe resource name accepted: %v", validateErr)
				}
			}
		})
	}
}

func TestContractLeavesUploadChunksToTheirHandlerAndBoundsUploadDeclarations(t *testing.T) {
	t.Parallel()
	validate, err := contractValidator()
	if err != nil {
		t.Fatal(err)
	}
	id := "4f0a7d1e-62b4-4a43-9a58-8e5f21b5c7a1"
	chunk := httptest.NewRequestWithContext(t.Context(), http.MethodPut,
		"/api/v1/admin/uploads/"+id+"/files/3?offset=0", strings.NewReader(strings.Repeat("x", 2*1024*1024)))
	chunk.Header.Set("Content-Type", "application/octet-stream")
	if err = validate(chunk); err != nil {
		t.Fatalf("chunk above the JSON bound error=%v", err)
	}
	if body, readErr := io.ReadAll(chunk.Body); readErr != nil || len(body) != 2*1024*1024 {
		t.Fatalf("the handler must still read the whole chunk: %d %v", len(body), readErr)
	}
	missingOffset := httptest.NewRequestWithContext(t.Context(), http.MethodPut,
		"/api/v1/admin/uploads/"+id+"/files/3", strings.NewReader("x"))
	missingOffset.Header.Set("Content-Type", "application/octet-stream")
	if err = validate(missingOffset); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("missing offset error=%v", err)
	}
	files := make([]string, 0, 20000)
	for index := range 20000 {
		files = append(files, fmt.Sprintf(`{"path":"Collection/games/game-%05d.zip","sizeBytes":1024}`, index))
	}
	declaration := `{"format":"files","files":[` + strings.Join(files, ",") + `]}`
	create := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/admin/uploads",
		strings.NewReader(declaration))
	create.Header.Set("Content-Type", "application/json")
	if err = validate(create); err != nil || len(declaration) <= 1024*1024 {
		t.Fatalf("a large declaration (%d bytes) error=%v", len(declaration), err)
	}
	maxDisc := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/admin/uploads",
		strings.NewReader(fmt.Sprintf(`{"format":"files","files":[{"path":"dvd9.iso","sizeBytes":%d}]}`, model.UploadMaximumFileBytes)))
	maxDisc.Header.Set("Content-Type", "application/json")
	if err = validate(maxDisc); err != nil {
		t.Fatalf("8 GiB upload declaration error=%v", err)
	}
	oversized := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/admin/uploads",
		strings.NewReader(fmt.Sprintf(`{"format":"files","files":[{"path":"dvd9.iso","sizeBytes":%d}]}`, model.UploadMaximumFileBytes+1)))
	oversized.Header.Set("Content-Type", "application/json")
	if err = validate(oversized); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("oversized upload declaration error=%v", err)
	}
	inspect := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/admin/game-scans/inspect",
		strings.NewReader(`{"uploadId":"`+id+`","format":"files"}`))
	inspect.Header.Set("Content-Type", "application/json")
	if err = validate(inspect); err != nil {
		t.Fatalf("inspect an upload error=%v", err)
	}
}

func TestContractAcceptsTheRecordedRPGMakerRTPInSavedContent(t *testing.T) {
	t.Parallel()
	spec, err := generated.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	schema := spec.Components.Schemas["RuntimeContent"].Value
	content := map[string]any{"kind": "RPG_MAKER_PROJECT", "entryFile": "Game.ini", "engine": "RPGXP", "rtp": "Standard"}
	if err = schema.VisitJSON(content); err != nil {
		t.Fatalf("saved content with its recorded RTP was rejected: %v", err)
	}
	content["unknown"] = true
	if err = schema.VisitJSON(content); err == nil {
		t.Fatal("RuntimeContent accepted an undeclared field")
	}
}

func TestContractAcceptsBGIConfigurationForReviewEdits(t *testing.T) {
	t.Parallel()
	spec, err := generated.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	if err = spec.Components.Schemas["RuntimeContent"].Value.VisitJSON(map[string]any{
		"kind": "BGI_PROJECT", "entryFile": "system.arc",
	}); err != nil {
		t.Fatalf("BGI content rejected before reaching runtime: %v", err)
	}
}

func TestContractAcceptsYurisConfigurationForReviewEdits(t *testing.T) {
	t.Parallel()
	spec, err := generated.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	if err = spec.Components.Schemas["RuntimeContent"].Value.VisitJSON(map[string]any{
		"kind": "YURIS_PROJECT",
	}); err != nil {
		t.Fatalf("YU-RIS content rejected before reaching runtime: %v", err)
	}
}

func TestContractAcceptsRenpyConfigurationForReviewEdits(t *testing.T) {
	t.Parallel()
	spec, err := generated.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	if err = spec.Components.Schemas["RuntimeContent"].Value.VisitJSON(map[string]any{
		"kind": "RENPY_PROJECT",
	}); err != nil {
		t.Fatalf("Ren'Py content rejected before reaching runtime: %v", err)
	}
}

func TestContractAcceptsCmvsConfigurationForReviewEdits(t *testing.T) {
	t.Parallel()
	spec, err := generated.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	if err = spec.Components.Schemas["RuntimeContent"].Value.VisitJSON(map[string]any{
		"kind": "CMVS_PROJECT",
	}); err != nil {
		t.Fatalf("CMVS content rejected before reaching runtime: %v", err)
	}
}

func TestContractAcceptsSystemNnnConfigurationForReviewEdits(t *testing.T) {
	t.Parallel()
	spec, err := generated.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	if err = spec.Components.Schemas["RuntimeContent"].Value.VisitJSON(map[string]any{
		"kind": "SYSTEMNNN_PROJECT",
	}); err != nil {
		t.Fatalf("SystemNNN content rejected before reaching runtime: %v", err)
	}
}

func TestContractAcceptsRealLiveAndAvg32ConfigurationForReviewEdits(t *testing.T) {
	t.Parallel()
	spec, err := generated.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{"REALLIVE_PROJECT", "AVG32_PROJECT"} {
		if err = spec.Components.Schemas["RuntimeContent"].Value.VisitJSON(map[string]any{
			"kind": kind,
		}); err != nil {
			t.Fatalf("%s content rejected before reaching runtime: %v", kind, err)
		}
	}
}

func TestOpenAPIAllowsAliceSoftProjectContents(t *testing.T) {
	t.Parallel()
	spec, err := generated.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{"XSYSTEM4_PROJECT", "XSYSTEM35_PROJECT", "SYSTEM3_PROJECT"} {
		if err = spec.Components.Schemas["RuntimeContent"].Value.VisitJSON(map[string]any{
			"kind": kind,
		}); err != nil {
			t.Fatalf("%s content rejected before reaching runtime: %v", kind, err)
		}
	}
}

func TestContractAcceptsFvpConfigurationForReviewEdits(t *testing.T) {
	t.Parallel()
	spec, err := generated.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	if err = spec.Components.Schemas["RuntimeContent"].Value.VisitJSON(map[string]any{
		"kind": "FVP_PROJECT",
	}); err != nil {
		t.Fatalf("FVP content rejected before reaching runtime: %v", err)
	}
}

func TestContractAcceptsAi5winConfigurationForReviewEdits(t *testing.T) {
	t.Parallel()
	spec, err := generated.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	if err = spec.Components.Schemas["RuntimeContent"].Value.VisitJSON(map[string]any{
		"kind": "AI5WIN_PROJECT",
	}); err != nil {
		t.Fatalf("AI5WIN content rejected before reaching runtime: %v", err)
	}
}

func TestContractAcceptsLoveConfigurationForReviewEdits(t *testing.T) {
	t.Parallel()
	spec, err := generated.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	if err = spec.Components.Schemas["RuntimeContent"].Value.VisitJSON(map[string]any{
		"kind": "LOVE_PROJECT",
	}); err != nil {
		t.Fatalf("LOVE content rejected before reaching runtime: %v", err)
	}
	for _, version := range []string{"auto", "love11", "love12"} {
		if err = spec.Components.Schemas["RuntimeConfig"].Value.VisitJSON(map[string]any{
			"content": map[string]any{"kind": "LOVE_PROJECT"},
			"cores": map[string]any{
				"love": map[string]any{
					"options": map[string]any{"engineVersion": version},
				},
			},
		}); err != nil {
			t.Fatalf("LOVE engineVersion=%s config rejected before reaching runtime: %v", version, err)
		}
	}
}

func TestContractAcceptsJ2meScreenSizeConfigurationForReviewEdits(t *testing.T) {
	t.Parallel()
	spec, err := generated.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	for _, size := range []string{"128x128", "176x208", "240x320", "320x240", "360x640", "640x360"} {
		if err = spec.Components.Schemas["RuntimeConfig"].Value.VisitJSON(map[string]any{
			"content": map[string]any{"kind": "SINGLE_FILE", "entryFile": "tower.jar"},
			"cores": map[string]any{
				"j2me": map[string]any{
					"options": map[string]any{"screenSize": size},
				},
			},
		}); err != nil {
			t.Fatalf("J2ME screenSize=%s config rejected before reaching runtime: %v", size, err)
		}
	}
}

func TestContractAcceptsShiinaConfigurationForReviewEdits(t *testing.T) {
	t.Parallel()
	spec, err := generated.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	if err = spec.Components.Schemas["RuntimeContent"].Value.VisitJSON(map[string]any{
		"kind": "SHIINA_PROJECT",
	}); err != nil {
		t.Fatalf("ShiinaRio content rejected before reaching runtime: %v", err)
	}
}

func TestContractAcceptsWolfConfigurationForReviewEdits(t *testing.T) {
	t.Parallel()
	spec, err := generated.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	if err = spec.Components.Schemas["RuntimeContent"].Value.VisitJSON(map[string]any{
		"kind": "WOLF_PROJECT",
	}); err != nil {
		t.Fatalf("WOLF RPG Editor content rejected before reaching runtime: %v", err)
	}
	for _, encoding := range []string{"auto", "shift-jis", "gbk", "utf-8"} {
		if err = spec.Components.Schemas["RuntimeConfig"].Value.VisitJSON(map[string]any{
			"content": map[string]any{"kind": "WOLF_PROJECT"},
			"cores": map[string]any{
				"wolf_web": map[string]any{
					"options": map[string]any{"textEncoding": encoding},
				},
			},
		}); err != nil {
			t.Fatalf("WOLF textEncoding=%s config rejected before reaching runtime: %v", encoding, err)
		}
	}
}

func TestContractAcceptsLivemakerConfigurationForReviewEdits(t *testing.T) {
	t.Parallel()
	spec, err := generated.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	if err = spec.Components.Schemas["RuntimeContent"].Value.VisitJSON(map[string]any{
		"kind": "LIVEMAKER_PROJECT",
	}); err != nil {
		t.Fatalf("LiveMaker content rejected before reaching runtime: %v", err)
	}
	for _, encoding := range []string{"auto", "sjis", "gbk", "utf8"} {
		if err = spec.Components.Schemas["RuntimeConfig"].Value.VisitJSON(map[string]any{
			"content": map[string]any{"kind": "LIVEMAKER_PROJECT"},
			"cores": map[string]any{
				"livenyan": map[string]any{
					"options": map[string]any{"textEncoding": encoding},
				},
			},
		}); err != nil {
			t.Fatalf("LiveMaker textEncoding=%s config rejected before reaching runtime: %v", encoding, err)
		}
	}
}

func TestContractAcceptsQlieConfigurationForReviewEdits(t *testing.T) {
	t.Parallel()
	spec, err := generated.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	if err = spec.Components.Schemas["RuntimeContent"].Value.VisitJSON(map[string]any{
		"kind": "QLIE_PROJECT",
	}); err != nil {
		t.Fatalf("QLIE content rejected before reaching runtime: %v", err)
	}
	for _, encoding := range []string{"auto", "sjis", "gbk", "utf8"} {
		if err = spec.Components.Schemas["RuntimeConfig"].Value.VisitJSON(map[string]any{
			"content": map[string]any{"kind": "QLIE_PROJECT"},
			"cores": map[string]any{
				"qlie": map[string]any{
					"options": map[string]any{
						"textEncoding": encoding,
						"gbkWrappers":  true,
						"relaxedRuby":  true,
					},
				},
			},
		}); err != nil {
			t.Fatalf("QLIE textEncoding=%s config rejected before reaching runtime: %v", encoding, err)
		}
	}
}

func TestContractAcceptsN2SystemConfigurationForReviewEdits(t *testing.T) {
	t.Parallel()
	spec, err := generated.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	if err = spec.Components.Schemas["RuntimeContent"].Value.VisitJSON(map[string]any{
		"kind": "N2SYSTEM_PROJECT",
	}); err != nil {
		t.Fatalf("N2System content rejected before reaching runtime: %v", err)
	}
	for _, encoding := range []string{"auto", "sjis", "gbk", "utf8"} {
		if err = spec.Components.Schemas["RuntimeConfig"].Value.VisitJSON(map[string]any{
			"content": map[string]any{"kind": "N2SYSTEM_PROJECT"},
			"cores": map[string]any{
				"n2system": map[string]any{
					"options": map[string]any{
						"textEncoding":    encoding,
						"overlayRoot":     ".retrom/patches/chs",
						"overlayFontPath": ".retrom/patches/chs/font.ttf",
					},
				},
			},
		}); err != nil {
			t.Fatalf("N2System textEncoding=%s config rejected before reaching runtime: %v", encoding, err)
		}
	}
}

func TestContractAcceptsMajiroConfigurationForReviewEdits(t *testing.T) {
	t.Parallel()
	spec, err := generated.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	if err = spec.Components.Schemas["RuntimeContent"].Value.VisitJSON(map[string]any{
		"kind": "MAJIRO_PROJECT",
	}); err != nil {
		t.Fatalf("Majiro content rejected before reaching runtime: %v", err)
	}
	for _, encoding := range []string{"auto", "cp932", "gbk", "utf-8"} {
		if err = spec.Components.Schemas["RuntimeConfig"].Value.VisitJSON(map[string]any{
			"content": map[string]any{"kind": "MAJIRO_PROJECT"},
			"cores": map[string]any{
				"majiro": map[string]any{
					"options": map[string]any{
						"textEncoding":    encoding,
						"overlayRoot":     ".retrom/patches/chs",
						"overlayFontPath": ".retrom/patches/chs/font.ttf",
					},
				},
			},
		}); err != nil {
			t.Fatalf("Majiro textEncoding=%s config rejected before reaching runtime: %v", encoding, err)
		}
	}
}

func TestContractAcceptsNexasConfigurationForReviewEdits(t *testing.T) {
	t.Parallel()
	spec, err := generated.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	if err = spec.Components.Schemas["RuntimeContent"].Value.VisitJSON(map[string]any{
		"kind": "NEXAS_PROJECT",
	}); err != nil {
		t.Fatalf("NeXAS content rejected before reaching runtime: %v", err)
	}
	for _, encoding := range []string{"auto", "big5", "cp932", "gbk", "utf8"} {
		if err = spec.Components.Schemas["RuntimeConfig"].Value.VisitJSON(map[string]any{
			"content": map[string]any{"kind": "NEXAS_PROJECT"},
			"cores": map[string]any{
				"opennexas": map[string]any{
					"options": map[string]any{
						"textEncoding":    encoding,
						"overlayRoot":     ".retrom/patches/chs",
						"overlayFontPath": ".retrom/patches/chs/font.ttf",
					},
				},
			},
		}); err != nil {
			t.Fatalf("NeXAS textEncoding=%s config rejected before reaching runtime: %v", encoding, err)
		}
	}
}

func TestContractAcceptsAdvHDConfigurationForReviewEdits(t *testing.T) {
	t.Parallel()
	spec, err := generated.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	if err = spec.Components.Schemas["RuntimeContent"].Value.VisitJSON(map[string]any{
		"kind": "ADVHD_PROJECT",
	}); err != nil {
		t.Fatalf("AdvHD content rejected before reaching runtime: %v", err)
	}
	for _, encoding := range []string{"auto", "sjis", "gbk", "utf8"} {
		if err = spec.Components.Schemas["RuntimeConfig"].Value.VisitJSON(map[string]any{
			"content": map[string]any{"kind": "ADVHD_PROJECT"},
			"cores": map[string]any{
				"advhd": map[string]any{
					"options": map[string]any{
						"textEncoding":    encoding,
						"overlayRoot":     ".retrom/patches/chs",
						"overlayFontPath": ".retrom/patches/chs/font.ttf",
					},
				},
			},
		}); err != nil {
			t.Fatalf("AdvHD textEncoding=%s config rejected before reaching runtime: %v", encoding, err)
		}
	}
}
