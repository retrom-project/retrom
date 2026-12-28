package backupcrypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"strings"

	"retrom/internal/model"
)

const (
	MasterKeyBytes      = 32
	DEKBytes            = 32
	GCMNonceBytes       = 12
	GCMTagBytes         = 16
	WrappedDEKBytes     = GCMNonceBytes + DEKBytes + GCMTagBytes // 60
	KeyIDBytes          = 8                                      // 16 hex chars
	FrameSize           = 64 * 1024                              // 64 KiB
	BlobHeaderBytes     = 8 + 1 + 4 + 8                          // 21
	FrameHeaderBytes    = 4 + 1                                  // 5
	SnapshotHeaderBytes = 8 + 1 + KeyIDBytes + WrappedDEKBytes   // 77
	streamVersionV1     = 1
	snapshotVersionV1   = 1
	frameFlagNormal     = 0
	frameFlagFinal      = 1
	keyIDLabel          = "retrom-backup-key-id-v1"
	wrapAAD             = "retrom-backup-dek-v1"
)

var (
	blobMagic     = [8]byte{'R', 'T', 'M', 'E', 'N', 'C', '0', '1'}
	snapshotMagic = [8]byte{'R', 'T', 'M', 'S', 'N', 'P', '0', '1'}

	ErrInvalidKey     = errors.New("invalid backup encryption key")
	ErrKeyMismatch    = errors.New("backup encryption key mismatch")
	ErrInvalidFormat  = errors.New("invalid backup encrypted stream format")
	ErrAuthFailed     = errors.New("backup stream authentication failed")
	ErrTrailingBytes  = errors.New("unexpected trailing bytes after final encrypted frame")
	ErrTruncatedInput = errors.New("truncated encrypted backup stream")
)

// ParseMasterKey decodes a 32-byte master key encoded as 64-char hex or "base64:<std-base64>".
func ParseMasterKey(raw string) ([]byte, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, fmt.Errorf("empty master key: %w", ErrInvalidKey)
	}
	var decoded []byte
	var err error
	if encoded, ok := strings.CutPrefix(trimmed, "base64:"); ok {
		decoded, err = base64.StdEncoding.DecodeString(strings.TrimSpace(encoded))
	} else {
		decoded, err = hex.DecodeString(trimmed)
	}
	if err != nil {
		return nil, fmt.Errorf("decode master key: %w", errors.Join(ErrInvalidKey, err))
	}
	if len(decoded) != MasterKeyBytes {
		return nil, fmt.Errorf("master key must be %d bytes, got %d: %w", MasterKeyBytes, len(decoded), ErrInvalidKey)
	}
	return decoded, nil
}

// KeyID derives a stable 16-char lowercase hex identifier for masterKey.
func KeyID(masterKey []byte) string {
	mac := hmac.New(sha256.New, masterKey)
	_, _ = mac.Write([]byte(keyIDLabel))
	return hex.EncodeToString(mac.Sum(nil)[:KeyIDBytes])
}

// GenerateDEK creates a fresh 32-byte random data encryption key and wraps it under masterKey.
func GenerateDEK(masterKey []byte) ([]byte, []byte, error) {
	dek := make([]byte, DEKBytes)
	if _, err := io.ReadFull(rand.Reader, dek); err != nil {
		return nil, nil, fmt.Errorf("generate DEK: %w", err)
	}
	wrapped, err := WrapDEK(masterKey, dek)
	if err != nil {
		return nil, nil, err
	}
	return dek, wrapped, nil
}

// WrapDEK encrypts a 32-byte DEK using AES-256-GCM under masterKey.
func WrapDEK(masterKey, dek []byte) ([]byte, error) {
	if len(masterKey) != MasterKeyBytes || len(dek) != DEKBytes {
		return nil, ErrInvalidKey
	}
	gcm, err := newGCM(masterKey)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, GCMNonceBytes)
	if _, err = io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, fmt.Errorf("generate DEK wrap nonce: %w", err)
	}
	sealed := gcm.Seal(nonce, nonce, dek, []byte(wrapAAD))
	return sealed, nil
}

// UnwrapDEK decrypts a 60-byte wrapped DEK using masterKey.
func UnwrapDEK(masterKey, wrapped []byte) ([]byte, error) {
	if len(masterKey) != MasterKeyBytes {
		return nil, ErrInvalidKey
	}
	if len(wrapped) != WrappedDEKBytes {
		return nil, fmt.Errorf("wrapped DEK length %d: %w", len(wrapped), ErrInvalidFormat)
	}
	gcm, err := newGCM(masterKey)
	if err != nil {
		return nil, err
	}
	dek, err := gcm.Open(nil, wrapped[:GCMNonceBytes], wrapped[GCMNonceBytes:], []byte(wrapAAD))
	if err != nil {
		return nil, fmt.Errorf("unwrap DEK: %w", errors.Join(ErrAuthFailed, err))
	}
	return dek, nil
}

// EncryptedBlobSize returns the exact byte length produced by EncryptChunk for plainLen bytes.
func EncryptedBlobSize(plainLen int64) (int64, error) {
	if plainLen < 0 {
		return 0, model.ErrInvalid
	}
	if plainLen == 0 {
		return BlobHeaderBytes + FrameHeaderBytes + GCMTagBytes, nil
	}
	frames := (plainLen + FrameSize - 1) / FrameSize
	return BlobHeaderBytes + plainLen + frames*(FrameHeaderBytes+GCMTagBytes), nil
}

// EncryptChunk streams plainLen bytes from src into dst using RTMENC01 framing.
// It returns the hex SHA-256 of the plaintext, exact ciphertext bytes written, and hex SHA-256 of the ciphertext.
func EncryptChunk(dst io.Writer, src io.Reader, dek []byte, chunkIndex uint64, plainLen int64,
) (string, int64, string, error) {
	if len(dek) != DEKBytes || plainLen < 0 {
		return "", 0, "", model.ErrInvalid
	}
	gcm, err := newGCM(dek)
	if err != nil {
		return "", 0, "", err
	}
	var noncePrefix [8]byte
	if _, err = io.ReadFull(rand.Reader, noncePrefix[:]); err != nil {
		return "", 0, "", fmt.Errorf("generate stream nonce prefix: %w", err)
	}
	cipherHash := sha256.New()
	plainHash := sha256.New()
	counting := &countingWriter{w: io.MultiWriter(dst, cipherHash)}
	if err = writeBlobHeader(counting, noncePrefix); err != nil {
		return "", 0, "", err
	}
	if err = writeEncryptedFrames(counting, src, gcm, noncePrefix, chunkIndex, plainLen, plainHash); err != nil {
		return "", 0, "", err
	}
	return hex.EncodeToString(plainHash.Sum(nil)), counting.n, hex.EncodeToString(cipherHash.Sum(nil)), nil
}

// EncryptStream encrypts an arbitrary-length plaintext stream from src to dst until EOF.
func EncryptStream(dst io.Writer, src io.Reader, dek []byte, chunkIndex uint64) (int64, string, error) {
	if len(dek) != DEKBytes {
		return 0, "", model.ErrInvalid
	}
	gcm, err := newGCM(dek)
	if err != nil {
		return 0, "", err
	}
	var noncePrefix [8]byte
	if _, err = io.ReadFull(rand.Reader, noncePrefix[:]); err != nil {
		return 0, "", fmt.Errorf("generate stream nonce prefix: %w", err)
	}
	cipherHash := sha256.New()
	counting := &countingWriter{w: io.MultiWriter(dst, cipherHash)}
	if err = writeBlobHeader(counting, noncePrefix); err != nil {
		return 0, "", err
	}
	if err = streamEncryptUntilEOF(counting, src, gcm, noncePrefix, chunkIndex); err != nil {
		return 0, "", err
	}
	return counting.n, hex.EncodeToString(cipherHash.Sum(nil)), nil
}

// DecryptChunk streams an RTMENC01 ciphertext from src, verifies every frame tag and AAD,
// writes plaintext to dst, and returns plaintext byte length and hex SHA-256.
func DecryptChunk(dst io.Writer, src io.Reader, dek []byte, chunkIndex uint64) (int64, string, error) {
	if len(dek) != DEKBytes {
		return 0, "", model.ErrInvalid
	}
	gcm, err := newGCM(dek)
	if err != nil {
		return 0, "", err
	}
	frameSize, noncePrefix, err := readBlobHeader(src)
	if err != nil {
		return 0, "", err
	}
	plainHash := sha256.New()
	plainOut := io.MultiWriter(dst, plainHash)
	written, err := readDecryptedFrames(plainOut, src, gcm, frameSize, noncePrefix, chunkIndex)
	if err != nil {
		return 0, "", err
	}
	return written, hex.EncodeToString(plainHash.Sum(nil)), nil
}

// WriteSnapshotHeader writes the 77-byte RTMSNP01 envelope header before an RTMENC01 stream.
func WriteSnapshotHeader(dst io.Writer, keyID string, wrappedDEK []byte) error {
	keyBytes, err := hex.DecodeString(keyID)
	if err != nil || len(keyBytes) != KeyIDBytes || len(wrappedDEK) != WrappedDEKBytes {
		return model.ErrInvalid
	}
	var header [SnapshotHeaderBytes]byte
	copy(header[0:8], snapshotMagic[:])
	header[8] = snapshotVersionV1
	copy(header[9:17], keyBytes)
	copy(header[17:77], wrappedDEK)
	if _, err = dst.Write(header[:]); err != nil {
		return fmt.Errorf("write snapshot header: %w", err)
	}
	return nil
}

// ReadSnapshotHeader reads and validates the 77-byte RTMSNP01 header and returns hex keyID and wrappedDEK.
func ReadSnapshotHeader(src io.Reader) (string, []byte, error) {
	var header [SnapshotHeaderBytes]byte
	if _, err := io.ReadFull(src, header[:]); err != nil {
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			return "", nil, fmt.Errorf("read snapshot header: %w", errors.Join(ErrTruncatedInput, err))
		}
		return "", nil, fmt.Errorf("read snapshot header: %w", err)
	}
	if [8]byte(header[0:8]) != snapshotMagic || header[8] != snapshotVersionV1 {
		return "", nil, fmt.Errorf("snapshot magic/version: %w", ErrInvalidFormat)
	}
	keyID := hex.EncodeToString(header[9:17])
	wrapped := make([]byte, WrappedDEKBytes)
	copy(wrapped, header[17:77])
	return keyID, wrapped, nil
}

// NewDecryptReader returns a streaming io.Reader decrypting an RTMENC01 stream with verified frame tags.
func NewDecryptReader(src io.Reader, dek []byte, chunkIndex uint64) (io.Reader, error) {
	if len(dek) != DEKBytes {
		return nil, model.ErrInvalid
	}
	gcm, err := newGCM(dek)
	if err != nil {
		return nil, err
	}
	frameSize, noncePrefix, err := readBlobHeader(src)
	if err != nil {
		return nil, err
	}
	return &decryptReader{
		src:         src,
		gcm:         gcm,
		frameSize:   frameSize,
		noncePrefix: noncePrefix,
		chunkIndex:  chunkIndex,
		cipherBuf:   make([]byte, frameSize+GCMTagBytes),
	}, nil
}

type decryptReader struct {
	src         io.Reader
	gcm         cipher.AEAD
	frameSize   uint32
	noncePrefix [8]byte
	chunkIndex  uint64
	frameIndex  uint32
	cipherBuf   []byte
	plainBuf    []byte
	pending     []byte
	done        bool
}

func (r *decryptReader) Read(p []byte) (int, error) {
	for len(r.pending) == 0 {
		if r.done {
			return 0, io.EOF
		}
		if err := r.nextFrame(); err != nil {
			return 0, err
		}
	}
	n := copy(p, r.pending)
	r.pending = r.pending[n:]
	return n, nil
}

func (r *decryptReader) nextFrame() error {
	plainLen, flags, err := readFrameHeader(r.src, r.frameSize)
	if err != nil {
		return err
	}
	cipherSlice := r.cipherBuf[:plainLen+GCMTagBytes]
	if _, err = io.ReadFull(r.src, cipherSlice); err != nil {
		return fmt.Errorf("read frame body: %w", errors.Join(ErrTruncatedInput, err))
	}
	nonce := frameNonce(r.noncePrefix, r.frameIndex)
	aad := frameAAD(r.chunkIndex, r.frameIndex, flags)
	plain, err := r.gcm.Open(r.plainBuf[:0], nonce[:], cipherSlice, aad[:])
	if err != nil {
		return fmt.Errorf("decrypt frame %d: %w", r.frameIndex, errors.Join(ErrAuthFailed, err))
	}
	r.plainBuf = plain
	r.pending = plain
	r.frameIndex++
	if flags == frameFlagFinal {
		r.done = true
		return verifyNoTrailing(r.src)
	}
	return nil
}

func newGCM(key []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("init AES cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("init AES-GCM: %w", err)
	}
	return gcm, nil
}

func writeBlobHeader(dst io.Writer, noncePrefix [8]byte) error {
	var header [BlobHeaderBytes]byte
	copy(header[0:8], blobMagic[:])
	header[8] = streamVersionV1
	binary.BigEndian.PutUint32(header[9:13], FrameSize)
	copy(header[13:21], noncePrefix[:])
	if _, err := dst.Write(header[:]); err != nil {
		return fmt.Errorf("write stream header: %w", err)
	}
	return nil
}

func readBlobHeader(src io.Reader) (uint32, [8]byte, error) {
	var header [BlobHeaderBytes]byte
	var prefix [8]byte
	if _, err := io.ReadFull(src, header[:]); err != nil {
		return 0, prefix, fmt.Errorf("read stream header: %w", errors.Join(ErrTruncatedInput, err))
	}
	if [8]byte(header[0:8]) != blobMagic || header[8] != streamVersionV1 {
		return 0, prefix, fmt.Errorf("stream magic/version: %w", ErrInvalidFormat)
	}
	frameSize := binary.BigEndian.Uint32(header[9:13])
	if frameSize == 0 || frameSize > 1024*1024 {
		return 0, prefix, fmt.Errorf("stream frame size %d: %w", frameSize, ErrInvalidFormat)
	}
	copy(prefix[:], header[13:21])
	return frameSize, prefix, nil
}

func writeEncryptedFrames(dst io.Writer, src io.Reader, gcm cipher.AEAD, noncePrefix [8]byte,
	chunkIndex uint64, plainLen int64, plainHash io.Writer,
) error {
	if plainLen == 0 {
		return sealAndWriteFrame(dst, gcm, noncePrefix, chunkIndex, 0, frameFlagFinal, nil, nil)
	}
	plainBuf := make([]byte, FrameSize)
	cipherBuf := make([]byte, 0, FrameSize+GCMTagBytes)
	remaining := plainLen
	var frameIdx uint32
	for remaining > 0 {
		want := int64(FrameSize)
		if remaining < want {
			want = remaining
		}
		slice := plainBuf[:want]
		if _, err := io.ReadFull(src, slice); err != nil {
			return fmt.Errorf("read plaintext chunk frame: %w", err)
		}
		_, _ = plainHash.Write(slice)
		remaining -= want
		flags := byte(frameFlagNormal)
		if remaining == 0 {
			flags = frameFlagFinal
		}
		if err := sealAndWriteFrame(dst, gcm, noncePrefix, chunkIndex, frameIdx, flags, slice, cipherBuf); err != nil {
			return err
		}
		frameIdx++
	}
	return nil
}

func streamEncryptUntilEOF(dst io.Writer, src io.Reader, gcm cipher.AEAD, noncePrefix [8]byte,
	chunkIndex uint64,
) error {
	buf := make([]byte, FrameSize)
	nextBuf := make([]byte, FrameSize)
	cipherBuf := make([]byte, 0, FrameSize+GCMTagBytes)
	n, err := readFullOrEOF(src, buf)
	if err != nil {
		return err
	}
	if n == 0 {
		return sealAndWriteFrame(dst, gcm, noncePrefix, chunkIndex, 0, frameFlagFinal, nil, cipherBuf)
	}
	var frameIdx uint32
	for {
		nextN, nextErr := readFullOrEOF(src, nextBuf)
		if nextErr != nil {
			return nextErr
		}
		flags := byte(frameFlagNormal)
		if nextN == 0 {
			flags = frameFlagFinal
		}
		if err = sealAndWriteFrame(dst, gcm, noncePrefix, chunkIndex, frameIdx, flags, buf[:n], cipherBuf); err != nil {
			return err
		}
		if nextN == 0 {
			return nil
		}
		buf, nextBuf = nextBuf, buf
		n = nextN
		frameIdx++
	}
}

func readFullOrEOF(src io.Reader, buf []byte) (int, error) {
	n, err := io.ReadFull(src, buf)
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		return n, nil
	}
	if err != nil {
		return 0, fmt.Errorf("read plaintext stream: %w", err)
	}
	return n, nil
}

func sealAndWriteFrame(dst io.Writer, gcm cipher.AEAD, noncePrefix [8]byte, chunkIndex uint64,
	frameIdx uint32, flags byte, plain, cipherBuf []byte,
) error {
	var fh [FrameHeaderBytes]byte
	binary.BigEndian.PutUint32(fh[0:4], uint32(len(plain)))
	fh[4] = flags
	if _, err := dst.Write(fh[:]); err != nil {
		return fmt.Errorf("write frame header: %w", err)
	}
	nonce := frameNonce(noncePrefix, frameIdx)
	aad := frameAAD(chunkIndex, frameIdx, flags)
	sealed := gcm.Seal(cipherBuf[:0], nonce[:], plain, aad[:])
	if _, err := dst.Write(sealed); err != nil {
		return fmt.Errorf("write frame body: %w", err)
	}
	return nil
}

func readDecryptedFrames(dst io.Writer, src io.Reader, gcm cipher.AEAD, frameSize uint32,
	noncePrefix [8]byte, chunkIndex uint64,
) (int64, error) {
	cipherBuf := make([]byte, frameSize+GCMTagBytes)
	plainBuf := make([]byte, 0, frameSize)
	var total int64
	var frameIdx uint32
	for {
		plainLen, flags, err := readFrameHeader(src, frameSize)
		if err != nil {
			return total, err
		}
		cipherSlice := cipherBuf[:plainLen+GCMTagBytes]
		if _, err = io.ReadFull(src, cipherSlice); err != nil {
			return total, fmt.Errorf("read frame body: %w", errors.Join(ErrTruncatedInput, err))
		}
		nonce := frameNonce(noncePrefix, frameIdx)
		aad := frameAAD(chunkIndex, frameIdx, flags)
		plain, err := gcm.Open(plainBuf[:0], nonce[:], cipherSlice, aad[:])
		if err != nil {
			return total, fmt.Errorf("decrypt frame %d: %w", frameIdx, errors.Join(ErrAuthFailed, err))
		}
		if len(plain) > 0 {
			if _, err = dst.Write(plain); err != nil {
				return total, fmt.Errorf("write decrypted plaintext: %w", err)
			}
			total += int64(len(plain))
		}
		frameIdx++
		if flags == frameFlagFinal {
			return total, verifyNoTrailing(src)
		}
	}
}

func readFrameHeader(src io.Reader, maxFrame uint32) (uint32, byte, error) {
	var fh [FrameHeaderBytes]byte
	if _, err := io.ReadFull(src, fh[:]); err != nil {
		return 0, 0, fmt.Errorf("read frame header: %w", errors.Join(ErrTruncatedInput, err))
	}
	plainLen := binary.BigEndian.Uint32(fh[0:4])
	flags := fh[4]
	if plainLen > maxFrame || (flags != frameFlagNormal && flags != frameFlagFinal) {
		return 0, 0, fmt.Errorf("frame length=%d flags=%d: %w", plainLen, flags, ErrInvalidFormat)
	}
	return plainLen, flags, nil
}

func verifyNoTrailing(src io.Reader) error {
	var probe [1]byte
	n, err := src.Read(probe[:])
	if n > 0 {
		return ErrTrailingBytes
	}
	if err != nil && !errors.Is(err, io.EOF) {
		return fmt.Errorf("check stream EOF: %w", err)
	}
	return nil
}

func frameNonce(prefix [8]byte, frameIdx uint32) [GCMNonceBytes]byte {
	var nonce [GCMNonceBytes]byte
	copy(nonce[0:8], prefix[:])
	binary.BigEndian.PutUint32(nonce[8:12], frameIdx)
	return nonce
}

func frameAAD(chunkIndex uint64, frameIdx uint32, flags byte) [13]byte {
	var aad [13]byte
	binary.BigEndian.PutUint64(aad[0:8], chunkIndex)
	binary.BigEndian.PutUint32(aad[8:12], frameIdx)
	aad[12] = flags
	return aad
}

type countingWriter struct {
	w io.Writer
	n int64
}

func (c *countingWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.n += int64(n)
	if err != nil {
		return n, fmt.Errorf("write stream: %w", err)
	}
	return n, nil
}
