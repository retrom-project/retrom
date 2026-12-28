package backupcrypto

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"io"
	"testing"
)

func testMasterKey(t *testing.T) []byte {
	t.Helper()
	key, err := ParseMasterKey("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func TestParseMasterKeyAndKeyID(t *testing.T) {
	raw := make([]byte, MasterKeyBytes)
	for i := range raw {
		raw[i] = byte(i + 1)
	}
	hexKey, err := ParseMasterKey(hex.EncodeToString(raw))
	if err != nil || !bytes.Equal(hexKey, raw) {
		t.Fatalf("hex parse failed: err=%v", err)
	}
	b64Key, err := ParseMasterKey("base64:" + base64.StdEncoding.EncodeToString(raw))
	if err != nil || !bytes.Equal(b64Key, raw) {
		t.Fatalf("base64 parse failed: err=%v", err)
	}
	if KeyID(hexKey) != KeyID(b64Key) || len(KeyID(hexKey)) != 16 {
		t.Fatalf("unexpected key id: %q", KeyID(hexKey))
	}
	for _, bad := range []string{"", "1234", "not-hex", "base64:short"} {
		if _, err = ParseMasterKey(bad); !errors.Is(err, ErrInvalidKey) {
			t.Fatalf("expected ErrInvalidKey for %q, got %v", bad, err)
		}
	}
}

func TestWrapAndUnwrapDEK(t *testing.T) {
	master := testMasterKey(t)
	dek, wrapped, err := GenerateDEK(master)
	if err != nil || len(wrapped) != WrappedDEKBytes {
		t.Fatalf("generate DEK: len=%d err=%v", len(wrapped), err)
	}
	unwrapped, err := UnwrapDEK(master, wrapped)
	if err != nil || !bytes.Equal(dek, unwrapped) {
		t.Fatalf("unwrap DEK failed: err=%v", err)
	}
	otherMaster := append([]byte(nil), master...)
	otherMaster[0] ^= 0xff
	if _, err = UnwrapDEK(otherMaster, wrapped); !errors.Is(err, ErrAuthFailed) {
		t.Fatalf("expected ErrAuthFailed with wrong master key, got %v", err)
	}
}

func TestEncryptDecryptChunkSizesAndIntegrity(t *testing.T) {
	master := testMasterKey(t)
	dek, _, err := GenerateDEK(master)
	if err != nil {
		t.Fatal(err)
	}
	sizes := []int{0, 1, 17, FrameSize - 1, FrameSize, FrameSize + 1, FrameSize*3 + 123}
	for _, size := range sizes {
		plain := make([]byte, size)
		for i := range plain {
			plain[i] = byte((i*31 + 7) & 0xff)
		}
		expectedSize, err := EncryptedBlobSize(int64(size))
		if err != nil {
			t.Fatal(err)
		}
		var cipherBuf bytes.Buffer
		plainSHA, writtenCipher, cipherSHA, err := EncryptChunk(&cipherBuf, bytes.NewReader(plain), dek, 4, int64(size))
		if err != nil {
			t.Fatalf("size=%d encrypt: %v", size, err)
		}
		if writtenCipher != expectedSize || int64(cipherBuf.Len()) != expectedSize {
			t.Fatalf("size=%d expected cipher len %d got %d", size, expectedSize, writtenCipher)
		}
		wantPlain := sha256.Sum256(plain)
		wantCipher := sha256.Sum256(cipherBuf.Bytes())
		if plainSHA != hex.EncodeToString(wantPlain[:]) || cipherSHA != hex.EncodeToString(wantCipher[:]) {
			t.Fatalf("size=%d digest mismatch", size)
		}
		var decrypted bytes.Buffer
		plainOut, decSHA, err := DecryptChunk(&decrypted, bytes.NewReader(cipherBuf.Bytes()), dek, 4)
		if err != nil || plainOut != int64(size) || decSHA != plainSHA || !bytes.Equal(decrypted.Bytes(), plain) {
			t.Fatalf("size=%d decrypt failed: len=%d err=%v", size, plainOut, err)
		}
		// Streaming reader path
		reader, err := NewDecryptReader(bytes.NewReader(cipherBuf.Bytes()), dek, 4)
		if err != nil {
			t.Fatalf("size=%d new decrypt reader: %v", size, err)
		}
		readAll, err := io.ReadAll(reader)
		if err != nil || !bytes.Equal(readAll, plain) {
			t.Fatalf("size=%d stream reader mismatch: err=%v", size, err)
		}
	}
}

func TestDecryptChunkRejectsTamperingSwapAndTruncation(t *testing.T) {
	master := testMasterKey(t)
	dek, _, err := GenerateDEK(master)
	if err != nil {
		t.Fatal(err)
	}
	plain := bytes.Repeat([]byte("retrom-backup-data-"), 8000)
	var cipherBuf bytes.Buffer
	if _, _, _, err = EncryptChunk(&cipherBuf, bytes.NewReader(plain), dek, 2, int64(len(plain))); err != nil {
		t.Fatal(err)
	}
	valid := cipherBuf.Bytes()

	// Wrong chunk index must fail AAD check.
	if _, _, err = DecryptChunk(io.Discard, bytes.NewReader(valid), dek, 3); !errors.Is(err, ErrAuthFailed) {
		t.Fatalf("expected ErrAuthFailed on wrong chunk index, got %v", err)
	}
	// Bit flip in body must fail authentication.
	tampered := append([]byte(nil), valid...)
	tampered[len(tampered)-10] ^= 0x01
	if _, _, err = DecryptChunk(io.Discard, bytes.NewReader(tampered), dek, 2); !errors.Is(err, ErrAuthFailed) {
		t.Fatalf("expected ErrAuthFailed on tampered byte, got %v", err)
	}
	// Truncation must fail.
	truncated := valid[:len(valid)-5]
	if _, _, err = DecryptChunk(io.Discard, bytes.NewReader(truncated), dek, 2); !errors.Is(err, ErrTruncatedInput) {
		t.Fatalf("expected ErrTruncatedInput on truncation, got %v", err)
	}
	// Trailing garbage must fail.
	trailing := append(append([]byte(nil), valid...), 0xaa)
	if _, _, err = DecryptChunk(io.Discard, bytes.NewReader(trailing), dek, 2); !errors.Is(err, ErrTrailingBytes) {
		t.Fatalf("expected ErrTrailingBytes on trailing byte, got %v", err)
	}
}

func TestSnapshotHeaderAndStreamRoundTrip(t *testing.T) {
	master := testMasterKey(t)
	dek, wrapped, err := GenerateDEK(master)
	if err != nil {
		t.Fatal(err)
	}
	keyID := KeyID(master)
	payload := bytes.Repeat([]byte("{\"type\":\"game\"}\n"), 5000)
	var wire bytes.Buffer
	if err = WriteSnapshotHeader(&wire, keyID, wrapped); err != nil {
		t.Fatal(err)
	}
	if _, _, err = EncryptStream(&wire, bytes.NewReader(payload), dek, 0); err != nil {
		t.Fatal(err)
	}
	reader := bytes.NewReader(wire.Bytes())
	gotKeyID, gotWrapped, err := ReadSnapshotHeader(reader)
	if err != nil || gotKeyID != keyID || !bytes.Equal(gotWrapped, wrapped) {
		t.Fatalf("snapshot header mismatch: keyID=%q err=%v", gotKeyID, err)
	}
	gotDEK, err := UnwrapDEK(master, gotWrapped)
	if err != nil {
		t.Fatal(err)
	}
	decReader, err := NewDecryptReader(reader, gotDEK, 0)
	if err != nil {
		t.Fatal(err)
	}
	gotPayload, err := io.ReadAll(decReader)
	if err != nil || !bytes.Equal(gotPayload, payload) {
		t.Fatalf("snapshot stream round-trip failed: err=%v", err)
	}
}
