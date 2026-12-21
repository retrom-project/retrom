package main

import "testing"

func TestDisableRateLimitForMode(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name string
		mode string
		want bool
	}{
		{name: "empty defaults to release enabled", mode: "", want: false},
		{name: "whitespace defaults to release enabled", mode: "   ", want: false},
		{name: "release enables rate limit", mode: "release", want: false},
		{name: "trimmed release enables rate limit", mode: " release ", want: false},
		{name: "test disables rate limit", mode: "test", want: true},
		{name: "dev disables rate limit", mode: "dev", want: true},
		{name: "trimmed non-release disables rate limit", mode: " development ", want: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			if got := disableRateLimitForMode(tc.mode); got != tc.want {
				t.Fatalf("disableRateLimitForMode(%q) = %v, want %v", tc.mode, got, tc.want)
			}
		})
	}
}
