package embedclient

import (
	"errors"
	"math"
	"strings"
	"testing"
)

func TestNormalizeL2(t *testing.T) {
	t.Parallel()
	norm, err := NormalizeL2([]float32{3, 4})
	if err != nil {
		t.Fatalf("NormalizeL2: %v", err)
	}
	if math.Abs(float64(norm[0])-0.6) > 1e-6 || math.Abs(float64(norm[1])-0.8) > 1e-6 {
		t.Fatalf("norm = %v, want [0.6 0.8]", norm)
	}
	if math.Abs(float64(DotProduct(norm, norm))-1.0) > 1e-5 {
		t.Fatalf("unit dot product = %v", DotProduct(norm, norm))
	}

	if _, err := NormalizeL2(nil); !errors.Is(err, ErrDimensionMismatch) {
		t.Fatalf("empty err = %v", err)
	}
	if _, err := NormalizeL2([]float32{0, 0}); !errors.Is(err, ErrZeroNormVector) {
		t.Fatalf("zero err = %v", err)
	}
	if _, err := NormalizeL2([]float32{float32(math.NaN()), 1}); !errors.Is(err, ErrNonFiniteVector) {
		t.Fatalf("NaN err = %v", err)
	}
	if _, err := NormalizeL2([]float32{float32(math.Inf(1)), 1}); !errors.Is(err, ErrNonFiniteVector) {
		t.Fatalf("Inf err = %v", err)
	}
}

func TestFloat16LERoundTripAndDotProductPreservation(t *testing.T) {
	t.Parallel()
	// Exact IEEE-754 binary16 values.
	exact := []float32{0, -0, 1, -1, 0.5, -0.25, 2, 65504, float32(math.Ldexp(1, -14)), float32(math.Ldexp(1, -24))}
	encoded := EncodeFloat16LE(exact)
	if len(encoded) != len(exact)*2 {
		t.Fatalf("encoded len = %d, want %d", len(encoded), len(exact)*2)
	}
	decoded, err := DecodeFloat16LE(encoded)
	if err != nil {
		t.Fatalf("DecodeFloat16LE: %v", err)
	}
	for i := range exact {
		if decoded[i] != exact[i] {
			t.Fatalf("exact[%d]: got %g, want %g", i, decoded[i], exact[i])
		}
	}

	// 1024-dim unit vectors preserve cosine similarity accurately across f16 quantization.
	const dim = 1024
	rawA := make([]float32, dim)
	rawB := make([]float32, dim)
	for i := range dim {
		rawA[i] = float32(math.Sin(float64(i)*0.17 + 0.3))
		rawB[i] = float32(math.Cos(float64(i)*0.13 - 0.5))
	}
	vecA, err := NormalizeL2(rawA)
	if err != nil {
		t.Fatalf("NormalizeL2 A: %v", err)
	}
	vecB, err := NormalizeL2(rawB)
	if err != nil {
		t.Fatalf("NormalizeL2 B: %v", err)
	}

	decA, err := DecodeFloat16LE(EncodeFloat16LE(vecA))
	if err != nil {
		t.Fatalf("DecodeFloat16LE A: %v", err)
	}
	decB, err := DecodeFloat16LE(EncodeFloat16LE(vecB))
	if err != nil {
		t.Fatalf("DecodeFloat16LE B: %v", err)
	}

	origDot := DotProduct(vecA, vecB)
	quantDot := DotProduct(decA, decB)
	if diff := math.Abs(float64(origDot - quantDot)); diff > 1e-3 {
		t.Fatalf("dot product drift too large: orig=%g quant=%g diff=%g", origDot, quantDot, diff)
	}
	selfDot := DotProduct(decA, decA)
	if math.Abs(float64(selfDot)-1.0) > 1e-3 {
		t.Fatalf("self dot product drift: %g", selfDot)
	}

	// Reject odd length and encoded NaN/Inf.
	if _, err := DecodeFloat16LE([]byte{0x00}); !errors.Is(err, ErrInvalidFloat16Length) {
		t.Fatalf("odd length err = %v", err)
	}
	if _, err := DecodeFloat16LE([]byte{0x00, 0x7C}); !errors.Is(err, ErrNonFiniteVector) {
		t.Fatalf("inf f16 err = %v", err)
	}
	if _, err := DecodeFloat16LE([]byte{0x01, 0x7E}); !errors.Is(err, ErrNonFiniteVector) {
		t.Fatalf("nan f16 err = %v", err)
	}
}

func TestSplitBatchesRespectsItemAndRuneCaps(t *testing.T) {
	t.Parallel()
	if got := SplitBatches(nil, 32, 24000); got != nil {
		t.Fatalf("empty batches = %v", got)
	}

	// Respect maxItems cap (including clamping >100 down to 100).
	many := make([]BatchItem, 105)
	for i := range many {
		many[i] = BatchItem{ID: "id", Text: "short"}
	}
	clamped := SplitBatches(many, 250, 24000)
	if len(clamped) != 2 || len(clamped[0]) != 100 || len(clamped[1]) != 5 {
		t.Fatalf("expected 100+5 batches, got lens %d/%d", len(clamped[0]), len(clamped[1]))
	}

	// Respect maxRunes budget and isolate oversized single item without dropping it.
	items := []BatchItem{
		{ID: "1", Text: strings.Repeat("字", 10000)},
		{ID: "2", Text: strings.Repeat("字", 10000)},
		{ID: "3", Text: strings.Repeat("字", 10000)},
		{ID: "4", Text: strings.Repeat("超", 30000)},
		{ID: "5", Text: "small"},
	}
	batches := SplitBatches(items, 32, 24000)
	if len(batches) != 4 {
		t.Fatalf("expected 4 batches ([1,2], [3], [4], [5]), got %d", len(batches))
	}
	if len(batches[0]) != 2 || len(batches[1]) != 1 || len(batches[2]) != 1 || len(batches[3]) != 1 {
		t.Fatalf("unexpected batch sizes: %d, %d, %d, %d",
			len(batches[0]), len(batches[1]), len(batches[2]), len(batches[3]))
	}
	if batches[2][0].ID != "4" || batches[2][0].Runes != 30000 {
		t.Fatalf("oversized item mishandled: %+v", batches[2][0])
	}
}
