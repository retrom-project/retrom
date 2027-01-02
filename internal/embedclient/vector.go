package embedclient

import (
	"encoding/binary"
	"math"
	"unicode/utf8"
)

const (
	// DefaultMaxBatchItems is the maximum number of inputs per embedding request (Cloudflare bge-m3 cap).
	DefaultMaxBatchItems = 100
	// DefaultMaxBatchRunes is the soft total rune budget per embedding request.
	DefaultMaxBatchRunes = 24000
)

// BatchItem represents one text unit to be packed into bounded embedding API batches.
type BatchItem struct {
	ID         string
	Text       string
	SourceHash string
	Runes      int
}

// NormalizeL2 returns a unit-length L2-normalized copy of vec, rejecting empty, non-finite,
// or zero-norm vectors.
func NormalizeL2(vec []float32) ([]float32, error) {
	if len(vec) == 0 {
		return nil, ErrDimensionMismatch
	}
	var sumSq float64
	for _, v := range vec {
		f := float64(v)
		if math.IsNaN(f) || math.IsInf(f, 0) {
			return nil, ErrNonFiniteVector
		}
		sumSq += f * f
	}
	if sumSq == 0 || math.IsNaN(sumSq) || math.IsInf(sumSq, 0) {
		return nil, ErrZeroNormVector
	}
	invNorm := 1.0 / math.Sqrt(sumSq)
	out := make([]float32, len(vec))
	for i, v := range vec {
		scaled := float32(float64(v) * invNorm)
		if math.IsNaN(float64(scaled)) || math.IsInf(float64(scaled), 0) {
			return nil, ErrNonFiniteVector
		}
		out[i] = scaled
	}
	return out, nil
}

// DotProduct computes the dot product of two equal-length float32 vectors.
func DotProduct(a, b []float32) float32 {
	if len(a) == 0 || len(a) != len(b) {
		return 0
	}
	var sum float32
	for i := range a {
		sum += a[i] * b[i]
	}
	return sum
}

// EncodeFloat16LE encodes a float32 slice as IEEE-754 binary16 little-endian bytes.
func EncodeFloat16LE(vec []float32) []byte {
	out := make([]byte, len(vec)*2)
	for i, v := range vec {
		binary.LittleEndian.PutUint16(out[i*2:], float32ToFloat16(v))
	}
	return out
}

// DecodeFloat16LE decodes IEEE-754 binary16 little-endian bytes into float32 values,
// rejecting odd byte lengths and non-finite (NaN/Inf) entries.
func DecodeFloat16LE(data []byte) ([]float32, error) {
	if len(data)%2 != 0 {
		return nil, ErrInvalidFloat16Length
	}
	n := len(data) / 2
	out := make([]float32, n)
	for i := range n {
		v := float16ToFloat32(binary.LittleEndian.Uint16(data[i*2:]))
		if math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) {
			return nil, ErrNonFiniteVector
		}
		out[i] = v
	}
	return out, nil
}

// SplitBatches partitions items sequentially into batches respecting both maxItems (capped at
// DefaultMaxBatchItems=100) and maxRunes (defaulting to DefaultMaxBatchRunes=24,000).
// A single item whose rune count exceeds maxRunes is placed alone in its own batch.
func SplitBatches(items []BatchItem, maxItems, maxRunes int) [][]BatchItem {
	if len(items) == 0 {
		return nil
	}
	if maxItems <= 0 || maxItems > DefaultMaxBatchItems {
		maxItems = DefaultMaxBatchItems
	}
	if maxRunes <= 0 {
		maxRunes = DefaultMaxBatchRunes
	}

	var batches [][]BatchItem
	cur := make([]BatchItem, 0, min(maxItems, len(items)))
	curRunes := 0
	for _, item := range items {
		itemRunes := item.Runes
		if itemRunes <= 0 {
			itemRunes = utf8.RuneCountInString(item.Text)
		}
		if len(cur) > 0 && (len(cur) >= maxItems || curRunes+itemRunes > maxRunes) {
			batches = append(batches, cur)
			cur = make([]BatchItem, 0, min(maxItems, len(items)))
			curRunes = 0
		}
		item.Runes = itemRunes
		cur = append(cur, item)
		curRunes += itemRunes
	}
	if len(cur) > 0 {
		batches = append(batches, cur)
	}
	return batches
}

func float32ToFloat16(f float32) uint16 {
	bits := math.Float32bits(f)
	sign := uint16((bits >> 16) & 0x8000)
	exp := int((bits >> 23) & 0xFF)
	frac := bits & 0x007FFFFF

	if exp == 0xFF {
		if frac != 0 {
			return sign | 0x7E00 | uint16(frac>>13)
		}
		return sign | 0x7C00
	}

	unbiased := exp - 127
	if unbiased > 15 {
		return sign | 0x7C00
	}
	if unbiased >= -14 {
		return encodeNormalFloat16(sign, unbiased, frac)
	}
	if unbiased >= -24 {
		return encodeSubnormalFloat16(sign, unbiased, frac)
	}
	return sign
}

func encodeNormalFloat16(sign uint16, unbiased int, frac uint32) uint16 {
	hExp := uint16(unbiased + 15)
	mant := frac >> 13
	rem := frac & 0x1FFF
	if rem > 0x1000 || (rem == 0x1000 && (mant&1) != 0) {
		mant++
		if mant == 0x0400 {
			mant = 0
			hExp++
		}
		if hExp >= 31 {
			return sign | 0x7C00
		}
	}
	return sign | (hExp << 10) | uint16(mant)
}

func encodeSubnormalFloat16(sign uint16, unbiased int, frac uint32) uint16 {
	sig := frac | 0x00800000
	shift := uint(-1 - unbiased)
	mant := sig >> shift
	half := uint32(1) << (shift - 1)
	mask := (uint32(1) << shift) - 1
	rem := sig & mask
	if rem > half || (rem == half && (mant&1) != 0) {
		mant++
	}
	return sign | uint16(mant)
}

func float16ToFloat32(h uint16) float32 {
	sign := uint32(h&0x8000) << 16
	exp := uint32((h >> 10) & 0x1F)
	frac := uint32(h & 0x03FF)

	switch exp {
	case 0:
		if frac == 0 {
			return math.Float32frombits(sign)
		}
		e := int32(-14)
		for (frac & 0x0400) == 0 {
			frac <<= 1
			e--
		}
		fExp := uint32(e + 127)
		fFrac := (frac & 0x03FF) << 13
		return math.Float32frombits(sign | (fExp << 23) | fFrac)
	case 31:
		if frac == 0 {
			return math.Float32frombits(sign | 0x7F800000)
		}
		return math.Float32frombits(sign | 0x7FC00000 | (frac << 13))
	default:
		fExp := exp - 15 + 127
		fFrac := frac << 13
		return math.Float32frombits(sign | (fExp << 23) | fFrac)
	}
}
