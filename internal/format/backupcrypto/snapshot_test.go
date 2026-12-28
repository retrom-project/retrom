package backupcrypto

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"testing"

	"github.com/google/uuid"

	"retrom/internal/model"
)

func TestSnapshotObjectKeyFormatAndParse(t *testing.T) {
	id := uuid.NewString()
	key := FormatSnapshotObjectKey("/retrom/", 1798464000000, id)
	ts, gotID, ok := ParseSnapshotObjectKey(key)
	if !ok || ts != 1798464000000 || gotID != id {
		t.Fatalf("unexpected parse result: key=%q ts=%d id=%q ok=%v", key, ts, gotID, ok)
	}
	if SnapshotsPrefix("/retrom/") != "retrom/snapshots/" {
		t.Fatalf("unexpected prefix: %q", SnapshotsPrefix("/retrom/"))
	}
	if _, _, ok = ParseSnapshotObjectKey("retrom/snapshots/not-valid.retrom-snap"); ok {
		t.Fatal("expected invalid snapshot key to fail parse")
	}
}

func TestSnapshotWriterReaderRoundTripAndKeyMismatch(t *testing.T) {
	master := testMasterKey(t)
	header, wire := buildSampleSnapshot(t, master)

	wrongKey := append([]byte(nil), master...)
	wrongKey[0] ^= 0x01
	if _, err := OpenSnapshotReader(bytes.NewReader(wire), wrongKey); !errors.Is(err, ErrKeyMismatch) {
		t.Fatalf("expected ErrKeyMismatch, got %v", err)
	}
	verifySampleSnapshot(t, master, header, wire)
}

func buildSampleSnapshot(t *testing.T, master []byte) (model.SnapshotHeader, []byte) {
	t.Helper()
	var buf bytes.Buffer
	writer, err := NewSnapshotWriter(&buf, master)
	if err != nil {
		t.Fatal(err)
	}
	header := model.SnapshotHeader{
		Type:               "header",
		FormatVersion:      model.BackupSnapshotFormatV1,
		SnapshotID:         uuid.NewString(),
		CreatedAtMs:        1798464000000,
		KeyID:              KeyID(master),
		LibraryFingerprint: "abc123",
		Counts:             model.SnapshotCounts{Directories: 1, Tags: 1},
	}
	if err = writer.WriteRecord(header, false); err != nil {
		t.Fatal(err)
	}
	if err = writer.WriteRecord(model.SnapshotDirectoryRecord{
		Type: "directory",
		Directory: model.SnapshotDirectory{
			ID: uuid.NewString(), PlatformID: "nes", Name: "NES", Slug: "nes",
			DefaultCoreID: "fceumm", Enabled: true, Version: 1, Cores: []string{"fceumm"},
		},
	}, true); err != nil {
		t.Fatal(err)
	}
	if err = writer.WriteRecord(model.SnapshotTagRecord{
		Type: "tag",
		Tag:  model.SnapshotTag{ID: uuid.NewString(), Name: "Action", NameKey: "action", Version: 1},
	}, true); err != nil {
		t.Fatal(err)
	}
	size, _, err := writer.Close()
	if err != nil || size != int64(buf.Len()) {
		t.Fatalf("close snapshot writer: size=%d buf=%d err=%v", size, buf.Len(), err)
	}
	return header, buf.Bytes()
}

func verifySampleSnapshot(t *testing.T, master []byte, header model.SnapshotHeader, wire []byte) {
	t.Helper()
	reader, err := OpenSnapshotReader(bytes.NewReader(wire), master)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = reader.Close() }()
	if reader.Header.SnapshotID != header.SnapshotID || reader.Header.LibraryFingerprint != "abc123" {
		t.Fatalf("unexpected header: %+v", reader.Header)
	}
	var types []string
	for {
		kind, raw, nextErr := reader.Next()
		if errors.Is(nextErr, io.EOF) {
			break
		}
		if nextErr != nil {
			t.Fatal(nextErr)
		}
		types = append(types, kind)
		if kind == "tag" {
			var rec model.SnapshotTagRecord
			if err = json.Unmarshal(raw, &rec); err != nil || rec.Tag.Name != "Action" {
				t.Fatalf("decode tag record: %+v err=%v", rec, err)
			}
		}
	}
	if len(types) != 2 || types[0] != "directory" || types[1] != "tag" {
		t.Fatalf("unexpected record types: %v", types)
	}
}
