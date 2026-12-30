package backup

import "time"

const (
	throughputBucketMs    int64 = 500
	throughputBucketCount       = 10 // 5.0-second sliding window
	throughputMinSlots    int64 = 2  // >= 1.0s denominator to avoid first-read spikes
)

// throughputMeter computes smoothed real-time bytes/sec over a fixed sliding window.
// Callers must hold synchronization (e.g. Manager.mu) around its methods.
type throughputMeter struct {
	buckets     [throughputBucketCount]int64
	lastSlot    int64
	startedSlot int64
	started     bool
}

func (m *throughputMeter) reset() {
	m.buckets = [throughputBucketCount]int64{}
	m.lastSlot = 0
	m.startedSlot = 0
	m.started = false
}

func (m *throughputMeter) advance(slot int64) {
	if !m.started {
		m.started = true
		m.startedSlot = slot
		m.lastSlot = slot
		return
	}
	if slot <= m.lastSlot {
		return
	}
	diff := slot - m.lastSlot
	if diff >= throughputBucketCount {
		m.buckets = [throughputBucketCount]int64{}
	} else {
		for s := m.lastSlot + 1; s <= slot; s++ {
			m.buckets[slotIndex(s)] = 0
		}
	}
	m.lastSlot = slot
}

func (m *throughputMeter) add(now time.Time, delta int64) {
	if delta <= 0 {
		return
	}
	slot := now.UnixMilli() / throughputBucketMs
	m.advance(slot)
	m.buckets[slotIndex(slot)] += delta
}

func (m *throughputMeter) bytesPerSecond(now time.Time) int64 {
	if !m.started {
		return 0
	}
	slot := now.UnixMilli() / throughputBucketMs
	m.advance(slot)
	var total int64
	for _, b := range m.buckets {
		total += b
	}
	if total <= 0 {
		return 0
	}
	spanSlots := min(int64(throughputBucketCount), max(throughputMinSlots, slot-m.startedSlot+1))
	return (total * 1000) / (spanSlots * throughputBucketMs)
}

func slotIndex(slot int64) int {
	idx := int(slot % throughputBucketCount)
	if idx < 0 {
		idx += throughputBucketCount
	}
	return idx
}
