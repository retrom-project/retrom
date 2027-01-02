package scans

import (
	"archive/zip"
	"encoding/binary"
	"hash/crc32"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/encoding"
	"golang.org/x/text/encoding/japanese"
	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/encoding/traditionalchinese"

	"retrom/internal/model"
)

type legacyZIPEncoding int

const (
	legacyGB18030 legacyZIPEncoding = iota
	legacyCP932
	legacyBig5
)

type zipEntryScore struct {
	errors            int
	hasMojibake       bool
	sjisKana          int
	sjisHalfwidthKana int
	gbkHanzi          int
	gbkRare           int
	big5Common        int
}

func (s zipEntryScore) clean() bool {
	return s.errors == 0 && !s.hasMojibake
}

type zipEncodingScore struct {
	cleanEntries      int
	errors            int
	sjisKana          int
	sjisHalfwidthKana int
	gbkHanzi          int
	gbkRare           int
	big5Common        int
}

// Pure-rare GBK/3 characters produced when CP932 punctuation (0x8140..0x817E),
// Hiragana (0x829F..0x82F1), or Katakana (0x8340..0x8396) are decoded as GBK.
// Mirrors retrom-runtime/src/provider/text-encoding.ts.
var cp932AsGbkRareRunes = buildRuneSet(
	"丂丄丅丆丏丒丗丠丣丩丮丯丱丳丵丷丼乀乁乂乄乆乊乑乕乚乛乢乣乤乥乧乨" +
		"乪乫乬乭乮乯乲乴乵乶乷乸乹乺乻乼乽乿亁亃亄亅亇亊" +
		"偀偁偂偄偅偆偊偋偍偐偑偒偓偔偖偗偘偙偛偝偞偟偠偡偢偣偤偦偧偨偩偪偫" +
		"偭偮偯偰偱偳偸偹偺偼" +
		"傁傂傃傄傆傇傉傊傋傌傎傏傐傒傓傔傕傖傗傚傛傜傝傞傟傠傡傤傦傪傫傽傿" +
		"僀僁僂僃僄僆僇僈僉僊僋僌僎僐僒僓僔僗僘僙僛僜僝僟僠僡僢僣僤僥僨僩僪" +
		"僫僯僰僲僴僶僷僸僺僼僽僾僿" +
		"儁儃儅儈儊儌儍儎儏儐儑儓儔儕儖儗儙儚儛儜儝儞儠儢",
)

func buildRuneSet(chars string) map[rune]struct{} {
	set := make(map[rune]struct{}, utf8.RuneCountInString(chars))
	for _, r := range chars {
		set[r] = struct{}{}
	}
	return set
}

// resolveZIPMemberNames decodes non-directory ZIP member paths. Explicit UTF-8
// metadata takes precedence; remaining unmarked non-ASCII paths are decoded as
// UTF-8 only when every unmarked entry is valid UTF-8, otherwise disambiguated
// across the entire archive (CP932 vs GB18030 vs Big5) before decoding.
func resolveZIPMemberNames(members []*zip.File) ([]string, error) {
	names := make([]string, len(members))
	unmarkedIdx := make([]int, 0)
	unmarkedRaw := make([][]byte, 0)
	for i, member := range members {
		if member.FileInfo().IsDir() {
			continue
		}
		name, ok, err := explicitZIPMemberName(member)
		if err != nil {
			return nil, err
		}
		if ok {
			names[i] = name
			continue
		}
		unmarkedIdx = append(unmarkedIdx, i)
		unmarkedRaw = append(unmarkedRaw, []byte(member.Name))
	}
	if len(unmarkedIdx) == 0 {
		return names, nil
	}
	return resolveUnmarkedZIPNames(names, unmarkedIdx, unmarkedRaw)
}

func resolveUnmarkedZIPNames(names []string, unmarkedIdx []int, unmarkedRaw [][]byte) ([]string, error) {
	nonASCIIIdx := make([]int, 0, len(unmarkedIdx))
	nonASCIIRaw := make([][]byte, 0, len(unmarkedRaw))
	allValidUTF8 := true
	for pos, raw := range unmarkedRaw {
		memberIndex := unmarkedIdx[pos]
		if !hasNonASCIIBytes(raw) {
			names[memberIndex] = string(raw)
			continue
		}
		if !utf8.Valid(raw) {
			allValidUTF8 = false
		}
		nonASCIIIdx = append(nonASCIIIdx, memberIndex)
		nonASCIIRaw = append(nonASCIIRaw, raw)
	}
	if len(nonASCIIIdx) == 0 || allValidUTF8 {
		for pos, memberIndex := range nonASCIIIdx {
			names[memberIndex] = string(nonASCIIRaw[pos])
		}
		return names, nil
	}
	archiveEncoding := detectZIPLegacyEncoding(nonASCIIRaw)
	for pos, memberIndex := range nonASCIIIdx {
		decoded, err := decodeZIPLegacyName(nonASCIIRaw[pos], archiveEncoding)
		if err != nil {
			return nil, err
		}
		names[memberIndex] = decoded
	}
	return names, nil
}

func hasNonASCIIBytes(raw []byte) bool {
	for _, b := range raw {
		if b >= utf8.RuneSelf {
			return true
		}
	}
	return false
}

// Explicit ZIP encoding metadata takes precedence over archive-level guessing.
func explicitZIPMemberName(member *zip.File) (string, bool, error) {
	if member.Flags&0x800 != 0 {
		if !utf8.ValidString(member.Name) {
			return "", false, model.ErrInvalid
		}
		return member.Name, true, nil
	}
	name, err := zipUnicodePath(member.Name, member.Extra)
	if err != nil || name != "" {
		return name, name != "", err
	}
	return "", false, nil
}

func zipUnicodePath(raw string, extra []byte) (string, error) {
	for len(extra) > 0 {
		if len(extra) < 4 {
			return "", model.ErrInvalid
		}
		tag := binary.LittleEndian.Uint16(extra)
		size := int(binary.LittleEndian.Uint16(extra[2:]))
		extra = extra[4:]
		if size > len(extra) {
			return "", model.ErrInvalid
		}
		field := extra[:size]
		extra = extra[size:]
		if tag != 0x7075 || len(field) < 5 || field[0] != 1 {
			continue
		}
		if binary.LittleEndian.Uint32(field[1:]) != crc32.ChecksumIEEE([]byte(raw)) {
			continue
		}
		if len(field) == 5 || !utf8.Valid(field[5:]) {
			return "", model.ErrInvalid
		}
		return string(field[5:]), nil
	}
	return "", nil
}

func legacyEncoder(enc legacyZIPEncoding) encoding.Encoding {
	switch enc {
	case legacyCP932:
		return japanese.ShiftJIS
	case legacyBig5:
		return traditionalchinese.Big5
	case legacyGB18030:
		return simplifiedchinese.GB18030
	}
	return simplifiedchinese.GB18030
}

func decodeLegacyBytes(raw []byte, enc legacyZIPEncoding) (string, bool) {
	decoded, err := legacyEncoder(enc).NewDecoder().Bytes(raw)
	if err != nil {
		return "", false
	}
	text := string(decoded)
	if strings.ContainsRune(text, utf8.RuneError) {
		return text, false
	}
	return text, true
}

func decodeZIPLegacyName(raw []byte, primary legacyZIPEncoding) (string, error) {
	if text, ok := decodeLegacyBytes(raw, primary); ok && !hasZIPNameMojibake(text) {
		return text, nil
	}
	single := detectZIPLegacyEncoding([][]byte{raw})
	order := []legacyZIPEncoding{single, legacyGB18030, legacyCP932, legacyBig5}
	if text, ok := decodeFirstLegacyCandidate(raw, primary, order, true); ok {
		return text, nil
	}
	if text, ok := decodeLegacyBytes(raw, primary); ok {
		return text, nil
	}
	if text, ok := decodeFirstLegacyCandidate(raw, primary, order, false); ok {
		return text, nil
	}
	decoded, err := legacyEncoder(primary).NewDecoder().Bytes(raw)
	if err != nil {
		return "", model.ErrInvalid
	}
	return string(decoded), nil
}

func decodeFirstLegacyCandidate(
	raw []byte, primary legacyZIPEncoding, order []legacyZIPEncoding, rejectMojibake bool,
) (string, bool) {
	for _, candidate := range order {
		if candidate == primary {
			continue
		}
		text, ok := decodeLegacyBytes(raw, candidate)
		if !ok {
			continue
		}
		if rejectMojibake && hasZIPNameMojibake(text) {
			continue
		}
		return text, true
	}
	return "", false
}

func detectZIPLegacyEncoding(samples [][]byte) legacyZIPEncoding {
	cp932, gb, big5 := scoreZIPLegacyArchive(samples)
	if winner, ok := pickDominantZIPEncoding(cp932, gb, big5); ok {
		return winner
	}
	if winner, ok := pickCleanZIPEncoding(cp932, gb, big5); ok {
		return winner
	}
	return pickLowestZIPError(cp932, gb, big5)
}

func scoreZIPLegacyArchive(samples [][]byte) (zipEncodingScore, zipEncodingScore, zipEncodingScore) {
	var cp932, gb, big5 zipEncodingScore
	for _, sample := range samples {
		c := scoreSingleZIPCP932(sample)
		g := scoreSingleZIPGB18030(sample)
		b := scoreSingleZIPBig5(sample)
		cp932.errors += c.errors
		gb.errors += g.errors
		big5.errors += b.errors
		if c.clean() {
			cp932.cleanEntries++
			cp932.sjisKana += c.sjisKana
			gb.gbkRare += g.gbkRare
			if (!g.clean() || g.gbkRare > 0) && (!b.clean() || b.big5Common == 0) {
				cp932.sjisHalfwidthKana += c.sjisHalfwidthKana
			}
		}
		if g.clean() {
			gb.cleanEntries++
			gb.gbkHanzi += g.gbkHanzi
		}
		if b.clean() {
			big5.cleanEntries++
			big5.big5Common += b.big5Common
		}
	}
	return cp932, gb, big5
}

func pickDominantZIPEncoding(cp932, gb, big5 zipEncodingScore) (legacyZIPEncoding, bool) {
	if isCP932ArchiveDominant(cp932, gb, big5) {
		return legacyCP932, true
	}
	if big5.cleanEntries > 0 && big5.big5Common > gb.gbkHanzi &&
		big5.cleanEntries >= gb.cleanEntries && big5.errors <= gb.errors {
		return legacyBig5, true
	}
	if gb.cleanEntries > 0 && gb.gbkHanzi > 0 &&
		(cp932.cleanEntries == 0 || gb.gbkHanzi > cp932.sjisKana) &&
		gb.cleanEntries >= big5.cleanEntries {
		return legacyGB18030, true
	}
	if cp932.cleanEntries > 0 && (cp932.sjisKana > 0 || gb.gbkRare > gb.gbkHanzi) &&
		cp932.cleanEntries >= gb.cleanEntries {
		return legacyCP932, true
	}
	return legacyGB18030, false
}

func isCP932ArchiveDominant(cp932, gb, big5 zipEncodingScore) bool {
	if cp932.cleanEntries == 0 {
		return false
	}
	if cp932.sjisKana >= 2 && cp932.sjisKana >= gb.gbkHanzi && cp932.cleanEntries >= gb.cleanEntries {
		return true
	}
	return cp932.sjisHalfwidthKana >= 4 &&
		cp932.cleanEntries >= gb.cleanEntries && cp932.cleanEntries >= big5.cleanEntries
}

func pickCleanZIPEncoding(cp932, gb, big5 zipEncodingScore) (legacyZIPEncoding, bool) {
	if gb.cleanEntries > 0 && gb.cleanEntries >= cp932.cleanEntries && gb.cleanEntries >= big5.cleanEntries {
		return legacyGB18030, true
	}
	if cp932.cleanEntries > 0 && cp932.cleanEntries >= big5.cleanEntries {
		return legacyCP932, true
	}
	if big5.cleanEntries > 0 {
		return legacyBig5, true
	}
	return legacyGB18030, false
}

func pickLowestZIPError(cp932, gb, big5 zipEncodingScore) legacyZIPEncoding {
	if cp932.errors < gb.errors && cp932.errors <= big5.errors {
		return legacyCP932
	}
	if big5.errors < gb.errors && big5.errors < cp932.errors {
		return legacyBig5
	}
	return legacyGB18030
}

func scoreSingleZIPCP932(sample []byte) zipEntryScore {
	score := zipEntryScore{}
	structuralErrors := 0
	for i := 0; i < len(sample); i++ {
		b := sample[i]
		if b < 0x80 {
			continue
		}
		if b >= 0xa1 && b <= 0xdf {
			score.sjisHalfwidthKana++
			continue
		}
		if isSJISLeadByte(b) && i+1 < len(sample) && isSJISTrailByte(sample[i+1]) {
			if isSJISKanaPair(b, sample[i+1]) {
				score.sjisKana++
			}
			i++
			continue
		}
		structuralErrors++
	}
	decodedErrors, hasMojibake := inspectDecodedZIPSample(sample, legacyCP932)
	score.errors = max(structuralErrors, decodedErrors)
	score.hasMojibake = hasMojibake
	return score
}

func scoreSingleZIPGB18030(sample []byte) zipEntryScore {
	score := zipEntryScore{}
	structuralErrors := 0
	for i := 0; i < len(sample); i++ {
		b := sample[i]
		if b < 0x80 {
			continue
		}
		step, hanzi, rare := classifyGB18030At(sample, i)
		if step == 0 {
			structuralErrors++
			continue
		}
		score.gbkHanzi += hanzi
		score.gbkRare += rare
		i += step - 1
	}
	decodedErrors, hasMojibake := inspectDecodedZIPSample(sample, legacyGB18030)
	score.errors = max(structuralErrors, decodedErrors)
	score.hasMojibake = hasMojibake
	return score
}

func classifyGB18030At(sample []byte, pos int) (int, int, int) {
	b := sample[pos]
	if b < 0x81 || b > 0xfe || pos+1 >= len(sample) {
		return 0, 0, 0
	}
	t := sample[pos+1]
	if t >= 0x40 && t <= 0xfe && t != 0x7f {
		if b >= 0xb0 && b <= 0xf7 && t >= 0xa1 && t <= 0xfe {
			return 2, 1, 0
		}
		if b <= 0xa0 {
			return 2, 0, 1
		}
		return 2, 0, 0
	}
	if isGB18030FourByte(sample, pos) {
		return 4, 0, 0
	}
	return 0, 0, 0
}

func scoreSingleZIPBig5(sample []byte) zipEntryScore {
	score := zipEntryScore{}
	structuralErrors := 0
	for i := 0; i < len(sample); i++ {
		b := sample[i]
		if b < 0x80 {
			continue
		}
		if b >= 0xa1 && b <= 0xfe && i+1 < len(sample) && isBig5TrailByte(sample[i+1]) {
			score.big5Common += big5CommonWeight(b, sample[i+1])
			i++
			continue
		}
		structuralErrors++
	}
	decodedErrors, hasMojibake := inspectDecodedZIPSample(sample, legacyBig5)
	score.errors = max(structuralErrors, decodedErrors)
	score.hasMojibake = hasMojibake
	return score
}

func big5CommonWeight(lead, trail byte) int {
	if (lead >= 0xa4 && lead <= 0xc5) || (lead == 0xc6 && trail <= 0x7e) {
		if trail <= 0x7e {
			return 2
		}
		return 1
	}
	return 0
}

func inspectDecodedZIPSample(sample []byte, enc legacyZIPEncoding) (int, bool) {
	decoded, err := legacyEncoder(enc).NewDecoder().Bytes(sample)
	if err != nil {
		return 1, false
	}
	text := string(decoded)
	errorsCount := 0
	for _, r := range text {
		if r == utf8.RuneError {
			errorsCount++
		}
	}
	return errorsCount, hasZIPNameMojibake(text)
}

type mojibakeSignals struct {
	replacement   int
	pua           int
	cjk           int
	kana          int
	halfwidthKana int
	transitions   int
	rare          int
	prevKind      int // 0=other, 1=hwk, 2=cjk
}

func (s *mojibakeSignals) record(r rune) {
	if r == utf8.RuneError {
		s.replacement++
		s.prevKind = 0
		return
	}
	if r >= 0xe000 && r <= 0xf8ff {
		s.pua++
		s.prevKind = 0
		return
	}
	if r >= 0xff61 && r <= 0xff9f {
		s.halfwidthKana++
		if s.prevKind == 2 {
			s.transitions++
		}
		s.prevKind = 1
		return
	}
	if isKanaRune(r) {
		s.kana++
		s.prevKind = 0
		return
	}
	if r >= 0x4e00 && r <= 0x9fff {
		s.cjk++
		if s.prevKind == 1 {
			s.transitions++
		}
		if _, ok := cp932AsGbkRareRunes[r]; ok {
			s.rare++
		}
		s.prevKind = 2
		return
	}
	s.prevKind = 0
}

func isKanaRune(r rune) bool {
	return (r >= 0x3040 && r <= 0x309f) || (r >= 0x30a0 && r <= 0x30ff)
}

func hasZIPNameMojibake(text string) bool {
	if text == "" {
		return false
	}
	if strings.Contains(text, "锟斤拷") {
		return true
	}
	var signals mojibakeSignals
	for _, r := range text {
		signals.record(r)
	}
	return evaluateMojibakeCounts(
		signals.replacement, signals.pua, signals.cjk, signals.kana,
		signals.halfwidthKana, signals.transitions, signals.rare,
	)
}

func evaluateMojibakeCounts(replacement, pua, cjk, kana, halfwidthKana, transitions, rare int) bool {
	if replacement > 0 {
		return true
	}
	if pua > 0 && (cjk+halfwidthKana >= 2 || pua >= 2) {
		return true
	}
	if kana == 0 && cjk > 0 {
		if rare >= 3 && rare*4 >= cjk {
			return true
		}
		if rare >= 2 && cjk <= 6 && rare*5 >= cjk*2 {
			return true
		}
	}
	return halfwidthKana >= 4 && cjk >= 2 && transitions >= 3
}

func isSJISLeadByte(b byte) bool {
	return (b >= 0x81 && b <= 0x9f) || (b >= 0xe0 && b <= 0xfc)
}

func isSJISTrailByte(b byte) bool {
	return b >= 0x40 && b <= 0xfc && b != 0x7f
}

func isSJISKanaPair(lead, trail byte) bool {
	return (lead == 0x82 && trail >= 0x9f && trail <= 0xf1) ||
		(lead == 0x83 && trail >= 0x40 && trail <= 0x96)
}

func isBig5TrailByte(b byte) bool {
	return (b >= 0x40 && b <= 0x7e) || (b >= 0xa1 && b <= 0xfe)
}

func isGB18030FourByte(sample []byte, pos int) bool {
	return pos+3 < len(sample) &&
		sample[pos+1] >= 0x30 && sample[pos+1] <= 0x39 &&
		sample[pos+2] >= 0x81 && sample[pos+2] <= 0xfe &&
		sample[pos+3] >= 0x30 && sample[pos+3] <= 0x39
}
