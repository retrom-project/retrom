package saves

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"testing"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/storage"
)

func makeVP8WebP(width, height uint16) []byte {
	payload := make([]byte, 10)
	payload[0] = 0x10 // keyframe bit 0
	payload[3], payload[4], payload[5] = 0x9d, 0x01, 0x2a
	binary.LittleEndian.PutUint16(payload[6:8], width&0x3fff)
	binary.LittleEndian.PutUint16(payload[8:10], height&0x3fff)
	var out bytes.Buffer
	out.WriteString("RIFF")
	_ = binary.Write(&out, binary.LittleEndian, uint32(4+8+len(payload)))
	out.WriteString("WEBP")
	out.WriteString("VP8 ")
	_ = binary.Write(&out, binary.LittleEndian, uint32(len(payload)))
	out.Write(payload)
	return out.Bytes()
}

func makeVP8LWebP(width, height uint32) []byte {
	payload := make([]byte, 5)
	payload[0] = 0x2f
	bits := ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)
	binary.LittleEndian.PutUint32(payload[1:5], bits)
	var out bytes.Buffer
	out.WriteString("RIFF")
	_ = binary.Write(&out, binary.LittleEndian, uint32(4+8+len(payload)+1))
	out.WriteString("WEBP")
	out.WriteString("VP8L")
	_ = binary.Write(&out, binary.LittleEndian, uint32(len(payload)))
	out.Write(payload)
	out.WriteByte(0) // RIFF odd-size padding
	return out.Bytes()
}

func makeVP8XWebP(width, height uint32) []byte {
	vp8x := make([]byte, 10)
	w := width - 1
	h := height - 1
	vp8x[4], vp8x[5], vp8x[6] = byte(w), byte(w>>8), byte(w>>16)
	vp8x[7], vp8x[8], vp8x[9] = byte(h), byte(h>>8), byte(h>>16)
	vp8 := make([]byte, 10)
	vp8[3], vp8[4], vp8[5] = 0x9d, 0x01, 0x2a
	binary.LittleEndian.PutUint16(vp8[6:8], uint16(width)&0x3fff)
	binary.LittleEndian.PutUint16(vp8[8:10], uint16(height)&0x3fff)
	var out bytes.Buffer
	out.WriteString("RIFF")
	_ = binary.Write(&out, binary.LittleEndian, uint32(4+8+len(vp8x)+8+len(vp8)))
	out.WriteString("WEBP")
	out.WriteString("VP8X")
	_ = binary.Write(&out, binary.LittleEndian, uint32(len(vp8x)))
	out.Write(vp8x)
	out.WriteString("VP8 ")
	_ = binary.Write(&out, binary.LittleEndian, uint32(len(vp8)))
	out.Write(vp8)
	return out.Bytes()
}

func TestScreenshotAcceptsActualPNGJPEGAndWebPBytes(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if closeErr := store.Close(); closeErr != nil {
			t.Error(closeErr)
		}
	})
	s := &Service{Storage: store}
	picture := image.NewRGBA(image.Rect(0, 0, 2, 2))
	var pngBuf, jpegBuf bytes.Buffer
	if err = png.Encode(&pngBuf, picture); err != nil {
		t.Fatal(err)
	}
	if err = jpeg.Encode(&jpegBuf, picture, nil); err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name        string
		bytes       []byte
		contentType string
	}{
		{name: "png", bytes: pngBuf.Bytes(), contentType: "image/png"},
		{name: "jpeg", bytes: jpegBuf.Bytes(), contentType: "image/jpeg"},
		{name: "webp-vp8", bytes: makeVP8WebP(960, 540), contentType: "image/webp"},
		{name: "webp-vp8l", bytes: makeVP8LWebP(720, 540), contentType: "image/webp"},
		{name: "webp-vp8x", bytes: makeVP8XWebP(864, 540), contentType: "image/webp"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			key, writeErr := s.screenshot(t.Context(), uuid.NewString(), bytes.NewReader(tc.bytes))
			if writeErr != nil {
				t.Fatal(writeErr)
			}
			stored, readErr := store.Read(key)
			if readErr != nil {
				t.Fatal(readErr)
			}
			raw, readErr := io.ReadAll(stored)
			closeErr := stored.Close()
			if readErr != nil || closeErr != nil || !bytes.Equal(raw, tc.bytes) {
				t.Fatalf("screenshot bytes changed: read=%v close=%v", readErr, closeErr)
			}
			if detected := http.DetectContentType(raw); detected != tc.contentType {
				t.Fatalf("content-type=%q want %q", detected, tc.contentType)
			}
		})
	}
}

func TestScreenshotRejectsUnrecognizedOrInvalidImages(t *testing.T) {
	t.Parallel()
	s := &Service{}
	vp8xNoBitstream := make([]byte, 30)
	copy(vp8xNoBitstream[0:4], "RIFF")
	binary.LittleEndian.PutUint32(vp8xNoBitstream[4:8], 22)
	copy(vp8xNoBitstream[8:12], "WEBP")
	copy(vp8xNoBitstream[12:16], "VP8X")
	binary.LittleEndian.PutUint32(vp8xNoBitstream[16:20], 10)

	// Simple VP8 with an extra trailing chunk inside RIFF.
	vp8TrailingChunk := append([]byte(nil), makeVP8WebP(16, 16)...)
	vp8TrailingChunk = append(vp8TrailingChunk, []byte("JUNK\x00\x00\x00\x00")...)
	binary.LittleEndian.PutUint32(vp8TrailingChunk[4:8], uint32(len(vp8TrailingChunk)-8))

	// VP8X carrying an empty malformed VP8 chunk.
	vp8xEmptyVP8 := append([]byte(nil), vp8xNoBitstream...)
	vp8xEmptyVP8 = append(vp8xEmptyVP8, []byte("VP8 \x00\x00\x00\x00")...)
	binary.LittleEndian.PutUint32(vp8xEmptyVP8[4:8], uint32(len(vp8xEmptyVP8)-8))

	invalid := [][]byte{
		nil,
		[]byte("not an image"),
		[]byte("GIF89a\x02\x00\x02\x00"),
		{0xff, 0xd8, 0xff},
		[]byte("RIFF\x0c\x00\x00\x00WEBPVP8 "), // truncated VP8
		makeVP8WebP(9000, 540),                 // exceeds 8192px cap
		makeVP8WebP(0, 540),                    // zero width
		vp8xNoBitstream,                        // VP8X missing bitstream chunk
		vp8TrailingChunk,                       // simple VP8 with trailing chunk
		vp8xEmptyVP8,                           // VP8X with empty VP8 chunk
		append(makeVP8WebP(16, 16), 0x00),      // trailing byte breaks RIFF size
	}
	for _, raw := range invalid {
		if _, err := s.screenshot(t.Context(), uuid.NewString(), bytes.NewReader(raw)); !errors.Is(err, model.ErrInvalid) {
			t.Fatalf("invalid screenshot accepted: %v", err)
		}
	}
}
