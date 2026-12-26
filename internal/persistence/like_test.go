package persistence

import "testing"

func TestEscapeLikeEscapesWildcardsAndBackslash(t *testing.T) {
	t.Parallel()
	cases := []struct {
		input string
		want  string
	}{
		{"plain", "plain"},
		{"100%_done", `100\%\_done`},
		{`a\b%c_d`, `a\\b\%c\_d`},
		{"", ""},
	}
	for _, tc := range cases {
		if got := escapeLike(tc.input); got != tc.want {
			t.Fatalf("escapeLike(%q) = %q, want %q", tc.input, got, tc.want)
		}
	}
}
