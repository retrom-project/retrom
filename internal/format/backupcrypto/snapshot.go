package backupcrypto

import (
	"bufio"
	"compress/gzip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"

	"retrom/internal/model"
)

const (
	snapshotFileSuffix  = ".retrom-snap"
	maxSnapshotLineSize = 16 * 1024 * 1024 // 16 MiB per NDJSON line
)

var (
	ErrMissingTrailer   = errors.New("snapshot missing trailer record")
	ErrSnapshotMismatch = errors.New("snapshot record count mismatch")
)

// FormatSnapshotObjectKey builds a lexicographically time-ordered S3 object key for a snapshot.
func FormatSnapshotObjectKey(prefix string, createdAtMs int64, snapshotID string) string {
	cleanPrefix := strings.Trim(strings.TrimSpace(prefix), "/")
	name := fmt.Sprintf("%016d-%s%s", createdAtMs, snapshotID, snapshotFileSuffix)
	if cleanPrefix == "" {
		return "snapshots/" + name
	}
	return cleanPrefix + "/snapshots/" + name
}

// SnapshotsPrefix returns the S3 listing prefix for snapshot objects.
func SnapshotsPrefix(prefix string) string {
	cleanPrefix := strings.Trim(strings.TrimSpace(prefix), "/")
	if cleanPrefix == "" {
		return "snapshots/"
	}
	return cleanPrefix + "/snapshots/"
}

// ParseSnapshotObjectKey extracts (createdAtMs, snapshotID) from a snapshot object key.
func ParseSnapshotObjectKey(key string) (int64, string, bool) {
	idx := strings.LastIndex(key, "/")
	base := key
	if idx >= 0 {
		base = key[idx+1:]
	}
	body, ok := strings.CutSuffix(base, snapshotFileSuffix)
	if !ok {
		return 0, "", false
	}
	tsPart, idPart, ok := strings.Cut(body, "-")
	if !ok || len(tsPart) < 1 || !model.UUID(idPart) {
		return 0, "", false
	}
	ts, err := strconv.ParseInt(tsPart, 10, 64)
	if err != nil || ts < 0 {
		return 0, "", false
	}
	return ts, idPart, true
}

// SnapshotWriter writes an encrypted, gzip-compressed NDJSON snapshot stream (RTMSNP01 + RTMENC01).
type SnapshotWriter struct {
	pw          *io.PipeWriter
	gz          *gzip.Writer
	done        chan error
	recordCount int64
	cipherBytes int64
	cipherSHA   string
	closed      bool
}

// NewSnapshotWriter starts streaming an encrypted snapshot into dst using masterKey.
func NewSnapshotWriter(dst io.Writer, masterKey []byte) (*SnapshotWriter, error) {
	if len(masterKey) != MasterKeyBytes {
		return nil, ErrInvalidKey
	}
	dek, wrapped, err := GenerateDEK(masterKey)
	if err != nil {
		return nil, err
	}
	keyID := KeyID(masterKey)
	if err = WriteSnapshotHeader(dst, keyID, wrapped); err != nil {
		return nil, err
	}
	pr, pw := io.Pipe()
	gz := gzip.NewWriter(pw)
	w := &SnapshotWriter{
		pw:   pw,
		gz:   gz,
		done: make(chan error, 1),
	}
	go func() {
		n, sha, encErr := EncryptStream(dst, pr, dek, 0)
		w.cipherBytes = SnapshotHeaderBytes + n
		w.cipherSHA = sha
		_ = pr.CloseWithError(encErr)
		w.done <- encErr
	}()
	return w, nil
}

// WriteRecord encodes one NDJSON line. Header and trailer records are excluded from recordCount.
func (w *SnapshotWriter) WriteRecord(record any, countAsRecord bool) error {
	raw, err := json.Marshal(record)
	if err != nil {
		return fmt.Errorf("encode snapshot record: %w", err)
	}
	raw = append(raw, '\n')
	if _, err = w.gz.Write(raw); err != nil {
		return fmt.Errorf("write snapshot record: %w", err)
	}
	if countAsRecord {
		w.recordCount++
	}
	return nil
}

// Close writes the trailer record, flushes gzip, finishes encryption, and returns total encrypted bytes.
func (w *SnapshotWriter) Close() (int64, string, error) {
	if w.closed {
		return w.cipherBytes, w.cipherSHA, nil
	}
	w.closed = true
	trailerErr := w.WriteRecord(model.SnapshotTrailer{
		Type:        "trailer",
		RecordCount: w.recordCount,
	}, false)
	gzErr := w.gz.Close()
	pwErr := w.pw.CloseWithError(errors.Join(trailerErr, gzErr))
	encErr := <-w.done
	if err := errors.Join(trailerErr, gzErr, pwErr, encErr); err != nil {
		return 0, "", fmt.Errorf("finalize snapshot stream: %w", err)
	}
	return w.cipherBytes, w.cipherSHA, nil
}

// Abort closes the snapshot writer early after an error without writing a trailer.
func (w *SnapshotWriter) Abort(cause error) {
	if w.closed {
		return
	}
	w.closed = true
	if cause == nil {
		cause = io.ErrClosedPipe
	}
	_ = w.gz.Close()
	_ = w.pw.CloseWithError(cause)
	<-w.done
}

// InspectSnapshotEnvelope reads only the unencrypted 77-byte RTMSNP01 envelope header.
func InspectSnapshotEnvelope(src io.Reader) (string, []byte, error) {
	return ReadSnapshotHeader(src)
}

// SnapshotReader streams and verifies records from an encrypted RTMSNP01 snapshot.
type SnapshotReader struct {
	KeyID       string
	Header      model.SnapshotHeader
	gz          *gzip.Reader
	scanner     *bufio.Scanner
	recordCount int64
	sawTrailer  bool
}

// OpenSnapshotReader validates keyID, unwraps DEK, opens the encrypted gzip NDJSON stream,
// and reads the first header line.
func OpenSnapshotReader(src io.Reader, masterKey []byte) (*SnapshotReader, error) {
	if len(masterKey) != MasterKeyBytes {
		return nil, ErrInvalidKey
	}
	keyID, wrapped, err := ReadSnapshotHeader(src)
	if err != nil {
		return nil, err
	}
	if keyID != KeyID(masterKey) {
		return nil, fmt.Errorf("snapshot key %s != configured %s: %w", keyID, KeyID(masterKey), ErrKeyMismatch)
	}
	dek, err := UnwrapDEK(masterKey, wrapped)
	if err != nil {
		return nil, err
	}
	return OpenSnapshotReaderAfterHeader(src, keyID, dek)
}

// OpenSnapshotReaderAfterHeader opens the encrypted gzip NDJSON body after ReadSnapshotHeader
// has already consumed the 77-byte envelope header and unwrapped dek.
func OpenSnapshotReaderAfterHeader(src io.Reader, keyID string, dek []byte) (*SnapshotReader, error) {
	decReader, err := NewDecryptReader(src, dek, 0)
	if err != nil {
		return nil, err
	}
	gz, err := gzip.NewReader(decReader)
	if err != nil {
		return nil, fmt.Errorf("open snapshot gzip stream: %w", errors.Join(ErrInvalidFormat, err))
	}
	scanner := bufio.NewScanner(gz)
	scanner.Buffer(make([]byte, 64*1024), maxSnapshotLineSize)
	if !scanner.Scan() {
		_ = gz.Close()
		if scanErr := scanner.Err(); scanErr != nil {
			return nil, fmt.Errorf("read snapshot header line: %w", scanErr)
		}
		return nil, fmt.Errorf("empty snapshot stream: %w", ErrInvalidFormat)
	}
	var header model.SnapshotHeader
	if err = json.Unmarshal(scanner.Bytes(), &header); err != nil {
		_ = gz.Close()
		return nil, fmt.Errorf("decode snapshot header line: %w", errors.Join(ErrInvalidFormat, err))
	}
	if header.Type != "header" || header.FormatVersion != model.BackupSnapshotFormatV1 {
		_ = gz.Close()
		return nil, fmt.Errorf("unsupported snapshot header type=%q version=%d: %w",
			header.Type, header.FormatVersion, ErrInvalidFormat)
	}
	return &SnapshotReader{
		KeyID:   keyID,
		Header:  header,
		gz:      gz,
		scanner: scanner,
	}, nil
}

// Next returns the next record type and its raw JSON bytes. Returns ("", nil, io.EOF) after trailer verification.
func (r *SnapshotReader) Next() (string, []byte, error) {
	if r.sawTrailer {
		return "", nil, io.EOF
	}
	if !r.scanner.Scan() {
		if err := r.scanner.Err(); err != nil {
			return "", nil, fmt.Errorf("scan snapshot record: %w", err)
		}
		return "", nil, ErrMissingTrailer
	}
	raw := append([]byte(nil), r.scanner.Bytes()...)
	var envelope struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil || envelope.Type == "" {
		return "", nil, fmt.Errorf("decode snapshot record envelope: %w", ErrInvalidFormat)
	}
	if envelope.Type == "trailer" {
		if err := r.consumeTrailer(raw); err != nil {
			return "", nil, err
		}
		return "", nil, io.EOF
	}
	r.recordCount++
	return envelope.Type, raw, nil
}

func (r *SnapshotReader) consumeTrailer(raw []byte) error {
	var trailer model.SnapshotTrailer
	if err := json.Unmarshal(raw, &trailer); err != nil {
		return fmt.Errorf("decode snapshot trailer: %w", ErrInvalidFormat)
	}
	if trailer.RecordCount != r.recordCount {
		return fmt.Errorf("trailer count %d != read %d: %w",
			trailer.RecordCount, r.recordCount, ErrSnapshotMismatch)
	}
	if r.scanner.Scan() {
		return ErrTrailingBytes
	}
	if err := r.scanner.Err(); err != nil {
		return fmt.Errorf("verify snapshot stream end: %w", err)
	}
	r.sawTrailer = true
	return nil
}

// Close closes the underlying gzip reader.
func (r *SnapshotReader) Close() error {
	if r.gz == nil {
		return nil
	}
	if err := r.gz.Close(); err != nil {
		return fmt.Errorf("close snapshot gzip reader: %w", err)
	}
	return nil
}
