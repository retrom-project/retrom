package model

import (
	"errors"
	"strings"
	"testing"
)

func TestTranslationCacheKeyBuildAndParse(t *testing.T) {
	t.Parallel()
	digest := strings.Repeat("a1", 32)
	cases := []struct {
		variant string
		ext     string
		skipOK  bool
	}{
		{TranslationTextHookVariant, ".rthk", false},
		{TranslationTextHookBrVariant, ".br", true},
		{TranslationTextHookGzVariant, ".gz", true},
		{TranslationJSONBrVariant, ".br", true},
		{TranslationJSONGzVariant, ".gz", true},
	}
	for _, tc := range cases {
		if !ValidTranslationCacheVariant(tc.variant) {
			t.Fatalf("ValidTranslationCacheVariant(%q) = false", tc.variant)
		}
		key, err := TranslationCacheKey(tc.variant, digest)
		if err != nil {
			t.Fatalf("TranslationCacheKey(%q): %v", tc.variant, err)
		}
		want := "translations/" + tc.variant + "/" + digest[:2] + "/" + digest + tc.ext
		if key != want {
			t.Fatalf("TranslationCacheKey(%q) = %q, want %q", tc.variant, key, want)
		}
		gotVariant, gotDigest, ok := ParseTranslationCacheKey(key)
		if !ok || gotVariant != tc.variant || gotDigest != digest {
			t.Fatalf("ParseTranslationCacheKey(%q) = (%q, %q, %t)", key, gotVariant, gotDigest, ok)
		}
		skipVariant, skipDigest, skipOK := ParseTranslationCacheKey(key + ".skip")
		if skipOK != tc.skipOK || (tc.skipOK && (skipVariant != tc.variant || skipDigest != digest)) {
			t.Fatalf("ParseTranslationCacheKey(%q) = (%q, %q, %t), want ok=%t",
				key+".skip", skipVariant, skipDigest, skipOK, tc.skipOK)
		}
	}
}

func TestTranslationCacheKeyRejectsInvalidInputs(t *testing.T) {
	t.Parallel()
	digest := strings.Repeat("a1", 32)
	if ValidTranslationCacheVariant("invalid") {
		t.Fatal("accepted invalid variant")
	}
	if _, err := TranslationCacheKey("invalid", digest); !errors.Is(err, ErrInvalid) {
		t.Fatalf("invalid variant err=%v", err)
	}
	if _, err := TranslationCacheKey(TranslationTextHookVariant, "not-a-hash"); !errors.Is(err, ErrInvalid) {
		t.Fatalf("invalid digest err=%v", err)
	}
	for _, bad := range []string{
		"translations/.tmp/abc.rthk",
		"translations/texthook/ff/" + digest + ".rthk",
		"translations/texthook/" + digest[:2] + "/" + digest + ".br",
		"translations/json-br/" + digest[:2] + "/" + digest + ".br.skip.skip",
		"translations/json-br/" + digest[:2] + "/" + digest + ".skip",
		"thumbnails/cover-sm/" + digest[:2] + "/" + digest + ".webp",
	} {
		if _, _, ok := ParseTranslationCacheKey(bad); ok {
			t.Fatalf("ParseTranslationCacheKey(%q) unexpectedly succeeded", bad)
		}
	}
}
