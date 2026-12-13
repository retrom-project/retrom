package main

import (
	"errors"
	"testing"

	"retrom/internal/model"
)

func TestParseBackupOptions(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name string
		args []string
		want backupOptions
	}{
		{
			name: "snapshot pin",
			args: []string{"snapshot", "--phase", "pin", "--output", "/tmp/snap"},
			want: backupOptions{command: "snapshot", phase: "pin", output: "/tmp/snap"},
		},
		{
			name: "snapshot finalize",
			args: []string{"snapshot", "--phase=finalize", "--output=/tmp/snap"},
			want: backupOptions{command: "snapshot", phase: "finalize", output: "/tmp/snap"},
		},
		{
			name: "verify default",
			args: []string{"verify"},
			want: backupOptions{command: "verify"},
		},
		{
			name: "verify sha256 custom dir",
			args: []string{"verify", "--verify-sha256", "--durable-dir", "/tmp/snap/durable"},
			want: backupOptions{command: "verify", verifySHA256: true, durableDir: "/tmp/snap/durable"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			got, err := parseBackupOptions(tc.args)
			if err != nil || got != tc.want {
				t.Fatalf("got=%+v want=%+v err=%v", got, tc.want, err)
			}
		})
	}

	for _, bad := range [][]string{
		nil,
		{"unknown"},
		{"snapshot"},
		{"snapshot", "--phase", "pin"},
		{"snapshot", "--output", "/tmp/snap"},
		{"snapshot", "--phase", "invalid", "--output", "/tmp/snap"},
		{"snapshot", "--phase", "pin", "--output", "/tmp/snap", "extra"},
		{"verify", "extra"},
	} {
		if _, err := parseBackupOptions(bad); !errors.Is(err, model.ErrInvalid) {
			t.Fatalf("invalid args %v accepted: err=%v", bad, err)
		}
	}
}
