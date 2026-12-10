package main

import (
	"errors"
	"testing"

	"retrom/internal/model"

	"github.com/google/uuid"
)

func TestParseContentOptions(t *testing.T) {
	t.Parallel()
	gameID := uuid.NewString()
	for _, tc := range []struct {
		name string
		args []string
		want contentOptions
	}{
		{
			name: "pack-existing dry-run default",
			args: []string{"pack-existing", "--all"},
			want: contentOptions{command: "pack-existing", all: true, limit: 20},
		},
		{
			name: "prune-origins dry-run explicit",
			args: []string{"prune-origins", "--dry-run", "--all", "--limit", "50"},
			want: contentOptions{command: "prune-origins", all: true, limit: 50},
		},
		{
			name: "prune-origins apply single game",
			args: []string{"prune-origins", "--apply", "--game-id", gameID},
			want: contentOptions{command: "prune-origins", apply: true, id: gameID, limit: 20},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			got, err := parseContentOptions(tc.args)
			if err != nil || got != tc.want {
				t.Fatalf("got=%+v want=%+v err=%v", got, tc.want, err)
			}
		})
	}

	for _, bad := range [][]string{
		nil,
		{"unknown", "--all"},
		{"prune-origins"},
		{"prune-origins", "--all", "--game-id", gameID},
		{"prune-origins", "--dry-run", "--apply", "--all"},
		{"prune-origins", "--game-id", "not-a-uuid"},
		{"prune-origins", "--all", "--limit", "0"},
		{"prune-origins", "--all", "--limit", "1001"},
		{"prune-origins", "--all", "extra"},
	} {
		if _, err := parseContentOptions(bad); !errors.Is(err, model.ErrInvalid) {
			t.Fatalf("invalid args %v accepted: err=%v", bad, err)
		}
	}
}
