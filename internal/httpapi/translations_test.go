package httpapi

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"retrom/internal/model"
)

func TestTranslationsContractValidatesAllAdminEndpoints(t *testing.T) {
	t.Parallel()
	validate, err := contractValidator()
	if err != nil {
		t.Fatal(err)
	}
	const gameID = "6dd5d52a-2702-4fa9-a56d-0573f16a68ea"
	const translationID = "82df08fc-a299-4831-90a3-e998553f1d18"
	const base = "/api/v1/admin/games/" + gameID + "/translations"
	for _, item := range []struct {
		method, path, body, contentType string
		valid                           bool
	}{
		{http.MethodGet, base, "", "", true},
		{http.MethodGet, base + "?coreId=softpal", "", "", true},
		{http.MethodPost, base + "/extract", `{}`, "application/json", true},
		{http.MethodPost, base + "/extract", `{"coreId":"softpal","force":true}`, "application/json", true},
		{http.MethodPost, base + "/extract", `{"unknown":1}`, "application/json", false},
		{http.MethodGet, base + "/source", "", "", true},
		{http.MethodGet, base + "/source?coreId=tyranoscript", "", "", true},
		{http.MethodPost, base, "--boundary--\r\n", "multipart/form-data; boundary=boundary", true},
		{http.MethodPost, base + "/active", `{"translationId":"` + translationID + `"}`, "application/json", true},
		{http.MethodPost, base + "/active", `{"translationId":null}`, "application/json", true},
		{http.MethodPost, base + "/active", `{"translationId":"bad-uuid"}`, "application/json", false},
		{http.MethodGet, base + "/" + translationID + "/download", "", "", true},
		{http.MethodGet, base + "/not-a-uuid/download", "", "", false},
		{http.MethodDelete, base + "/" + translationID, "", "", true},
		{http.MethodDelete, base + "/not-a-uuid", "", "", false},
	} {
		r := httptest.NewRequestWithContext(t.Context(), item.method, item.path, strings.NewReader(item.body))
		if item.contentType != "" {
			r.Header.Set("Content-Type", item.contentType)
		}
		err = validate(r)
		if item.valid && err != nil || !item.valid && !errors.Is(err, model.ErrInvalid) {
			t.Errorf("%s %s valid=%t err=%v", item.method, item.path, item.valid, err)
		}
	}
}

func TestSafeDownloadStemSanitizesSpecialCharacters(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		input, fallback, want string
	}{
		{"命运石之门 / 中文版", "softpal", "命运石之门 _ 中文版"},
		{"  ..bad:name*?.  ", "tyranoscript", "bad_name"},
		{"   ///   ", "softpal", "softpal"},
		{"...", "softpal", "softpal"},
	} {
		if got := safeDownloadStem(tc.input, tc.fallback); got != tc.want {
			t.Errorf("safeDownloadStem(%q, %q) = %q, want %q", tc.input, tc.fallback, got, tc.want)
		}
	}
}
