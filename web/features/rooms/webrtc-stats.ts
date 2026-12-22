export type AudioTrackHealth = "active" | "muted" | "no_track" | "blocked";

export type RoomStreamStats = {
  id: string;
  direction: "inbound" | "outbound";
  label: string;
  videoWidth: number | null;
  videoHeight: number | null;
  fps: number | null;
  videoBitrateKbps: number | null;
  videoCodec: string | null;
  encoderImpl: string | null;
  avgEncodeMs: number | null;
  nativeEmuFps: number | null;
  framesDropped: number | null;
  videoPacketsLost: number | null;
  qualityLimitation: string | null;
  audioState: AudioTrackHealth;
  audioBitrateKbps: number | null;
  audioCodec: string | null;
  audioChannels: number | null;
  audioSampleRate: number | null;
  audioLevel: number | null;
  audioPacketsLost: number | null;
  rttMs: number | null;
  jitterMs: number | null;
  jitterBufferMs: number | null;
  decodeMs: number | null;
  hostEncodeMs: number | null;
  streamLatencyMs: number | null;
  candidatePair: string | null;
};

export type StatsSampleSnapshot = {
  timestampMs: number;
  videoBytes: number;
  audioBytes: number;
  framesEncoded: number;
  totalEncodeTimeSec: number;
  framesDecoded: number;
  totalDecodeTimeSec: number;
  jitterBufferDelaySec: number;
  jitterBufferEmittedCount: number;
  totalProcessingDelaySec: number;
};

type RawStatsReport = Record<string, unknown> & {
  id?: string;
  type?: string;
  kind?: string;
  mediaType?: string;
  timestamp?: number;
};

/**
 * Tunes WebRTC SDP so Chromium starts streaming at high bitrate immediately
 * instead of ramping up slowly from ~300 kbps (which downscales retro pixel art),
 * and configures Opus audio for crisp stereo game sound.
 */
export type VideoCodecPreference = "auto" | "vp9" | "h265" | "av1" | "h264" | "vp8";

export type ExplicitVideoCodec = Exclude<VideoCodecPreference, "auto">;

/**
 * Returns the set of video codecs advertised by the local browser's WebRTC
 * sender, or `null` when the browser does not expose codec capabilities.
 */
export function getSupportedVideoCodecs(): Set<ExplicitVideoCodec> | null {
  if (typeof RTCRtpSender === "undefined" || typeof RTCRtpSender.getCapabilities !== "function") {
    return null;
  }
  const caps = RTCRtpSender.getCapabilities("video");
  if (!caps?.codecs?.length) {
    return null;
  }
  const supported = new Set<ExplicitVideoCodec>();
  for (const codec of caps.codecs) {
    const upper = codec.mimeType.toUpperCase();
    if (upper === "VIDEO/VP9") { supported.add("vp9"); }
    else if (upper === "VIDEO/H265" || upper === "VIDEO/HEVC") { supported.add("h265"); }
    else if (upper === "VIDEO/AV1") { supported.add("av1"); }
    else if (upper === "VIDEO/H264") { supported.add("h264"); }
    else if (upper === "VIDEO/VP8") { supported.add("vp8"); }
  }
  return supported;
}

export function preferSharpVideoCodecs(pc: RTCPeerConnection, preference: VideoCodecPreference = "auto"): void {
  if (typeof RTCRtpSender === "undefined" || typeof RTCRtpSender.getCapabilities !== "function") {
    return;
  }
  const caps = RTCRtpSender.getCapabilities("video");
  if (!caps?.codecs?.length) {
    return;
  }
  const rank = (codec: { mimeType: string; sdpFmtpLine?: string }) => rankVideoCodec(codec, preference);
  const sorted = [...caps.codecs].sort((a, b) => rank(a) - rank(b));
  for (const transceiver of pc.getTransceivers()) {
    if (transceiver.sender.track?.kind === "video" && typeof transceiver.setCodecPreferences === "function") {
      try { transceiver.setCodecPreferences(sorted); } catch { /* Optional browser codec preference. */ }
    }
  }
}

const CODEC_ORDER_BY_PREF: Record<VideoCodecPreference, readonly string[]> = {
  auto: ["VP9", "H264_CB", "VP8", "H265", "H264_BASE", "H264", "AV1"],
  vp9: ["VP9", "VP8", "H264_CB", "H265", "H264_BASE", "H264", "AV1"],
  h265: ["H265", "VP9", "H264_CB", "VP8", "H264_BASE", "H264", "AV1"],
  av1: ["AV1", "VP9", "H265", "H264_CB", "VP8", "H264_BASE", "H264"],
  h264: ["H264_CB", "H264_BASE", "H264", "VP9", "VP8", "H265", "AV1"],
  vp8: ["VP8", "VP9", "H264_CB", "H264_BASE", "H264", "H265", "AV1"],
};

function classifyVideoCodec(codec: { mimeType: string; sdpFmtpLine?: string }): string {
  const upper = codec.mimeType.toUpperCase();
  if (upper === "VIDEO/H264") {
    const fmtp = (codec.sdpFmtpLine ?? "").toLowerCase();
    if (fmtp.includes("42e01f")) { return "H264_CB"; }
    if (fmtp.includes("42001f") || fmtp.includes("42e0")) { return "H264_BASE"; }
    return "H264";
  }
  if (upper === "VIDEO/H265" || upper === "VIDEO/HEVC") { return "H265"; }
  if (upper === "VIDEO/VP9") { return "VP9"; }
  if (upper === "VIDEO/VP8") { return "VP8"; }
  if (upper === "VIDEO/AV1") { return "AV1"; }
  return "OTHER";
}

function rankVideoCodec(codec: { mimeType: string; sdpFmtpLine?: string }, preference: VideoCodecPreference): number {
  const order = CODEC_ORDER_BY_PREF[preference];
  const index = order.indexOf(classifyVideoCodec(codec));
  return index >= 0 ? index : order.length;
}

export function tuneSessionSdp(
  sdp: string,
  targetVideoBitrateKbps: number,
  maxVideoBitrateKbps = targetVideoBitrateKbps,
): string {
  const ceilingKbps = Math.max(targetVideoBitrateKbps, maxVideoBitrateKbps);
  const startKbps = Math.max(2000, Math.min(ceilingKbps, Math.round(targetVideoBitrateKbps * 0.6)));
  const minKbps = Math.max(600, Math.min(startKbps, 1000));
  const lines = sdp.split("\r\n");
  const { videoPayloads, opusPayloads } = indexSdpPayloads(lines);
  const videoFmtp = {
    "x-google-min-bitrate": String(minKbps),
    "x-google-start-bitrate": String(startKbps),
    "x-google-max-bitrate": String(ceilingKbps),
  };
  const opusFmtp = { stereo: "1", "sprop-stereo": "1", maxaveragebitrate: "128000" };
  return rewriteSdpLines(lines, videoPayloads, opusPayloads, videoFmtp, opusFmtp).join("\r\n");
}

function nextSdpSection(line: string, current: "none" | "video" | "audio" | "other") {
  if (!line.startsWith("m=")) { return current; }
  if (line.startsWith("m=video")) { return "video"; }
  if (line.startsWith("m=audio")) { return "audio"; }
  return "other";
}

function indexSdpPayloads(lines: string[]) {
  const videoPayloads = new Set<string>();
  const opusPayloads = new Set<string>();
  const videoCodecs = new Set(["VP8", "VP9", "H264", "H265", "HEVC", "AV1"]);
  let section: "none" | "video" | "audio" | "other" = "none";

  for (const line of lines) {
    section = nextSdpSection(line, section);
    const match = /^a=rtpmap:(\d+)\s+([^/\s]+)/i.exec(line);
    if (!match) { continue; }
    const upper = match[2].toUpperCase();
    if (section === "video" && videoCodecs.has(upper)) {
      videoPayloads.add(match[1]);
    } else if (section === "audio" && upper === "OPUS") {
      opusPayloads.add(match[1]);
    }
  }
  return { videoPayloads, opusPayloads };
}

function rewriteSdpLines(
  lines: string[],
  videoPayloads: Set<string>,
  opusPayloads: Set<string>,
  videoFmtp: Record<string, string>,
  opusFmtp: Record<string, string>,
): string[] {
  const out: string[] = [];
  const seenFmtp = new Set<string>();
  let section: "none" | "video" | "audio" | "other" = "none";

  for (const line of lines) {
    section = nextSdpSection(line, section);
    const rewritten = rewriteFmtpLine(line, section, videoPayloads, opusPayloads, videoFmtp, opusFmtp, seenFmtp);
    if (rewritten !== null) {
      out.push(rewritten);
      continue;
    }
    out.push(line);
    const appended = maybeAppendVideoFmtp(line, lines, section, videoPayloads, videoFmtp, seenFmtp);
    if (appended !== null) {
      out.push(appended);
    }
  }
  return out;
}

function rewriteFmtpLine(
  line: string,
  section: "none" | "video" | "audio" | "other",
  videoPayloads: Set<string>,
  opusPayloads: Set<string>,
  videoFmtp: Record<string, string>,
  opusFmtp: Record<string, string>,
  seenFmtp: Set<string>,
): string | null {
  const fmtp = /^a=fmtp:(\d+)\s+(.*)$/.exec(line);
  if (!fmtp) { return null; }
  const [, pt, params] = fmtp;
  seenFmtp.add(pt);
  if (section === "video" && videoPayloads.has(pt)) {
    return `a=fmtp:${pt} ${mergeFmtpParams(params, videoFmtp)}`;
  }
  if (section === "audio" && opusPayloads.has(pt)) {
    return `a=fmtp:${pt} ${mergeFmtpParams(params, opusFmtp)}`;
  }
  return null;
}

function maybeAppendVideoFmtp(
  line: string,
  allLines: string[],
  section: "none" | "video" | "audio" | "other",
  videoPayloads: Set<string>,
  videoFmtp: Record<string, string>,
  seenFmtp: Set<string>,
): string | null {
  if (section !== "video") { return null; }
  const rtpmap = /^a=rtpmap:(\d+)\s+/.exec(line);
  if (!rtpmap || !videoPayloads.has(rtpmap[1])) { return null; }
  const pt = rtpmap[1];
  if (hasFmtpLine(allLines, pt) || seenFmtp.has(pt)) { return null; }
  seenFmtp.add(pt);
  return `a=fmtp:${pt} ${mergeFmtpParams("", videoFmtp)}`;
}

function hasFmtpLine(lines: string[], pt: string): boolean {
  const prefix = `a=fmtp:${pt} `;
  return lines.some((line) => line.startsWith(prefix));
}

function mergeFmtpParams(existing: string, overrides: Record<string, string>): string {
  const entries = existing
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
  const map = new Map<string, string>();
  for (const item of entries) {
    const eq = item.indexOf("=");
    if (eq > 0) {
      map.set(item.slice(0, eq).trim(), item.slice(eq + 1).trim());
    } else {
      map.set(item, "");
    }
  }
  for (const [k, v] of Object.entries(overrides)) {
    map.set(k, v);
  }
  return Array.from(map.entries())
    .map(([k, v]) => (v === "" ? k : `${k}=${v}`))
    .join(";");
}

export async function collectPeerStreamStats(
  pc: RTCPeerConnection,
  options: {
    id: string;
    direction: "inbound" | "outbound";
    label: string;
    previous: StatsSampleSnapshot | null;
    audioFallbackState: AudioTrackHealth;
    measuredRttMs: number | null;
    nativeEmuFps?: number | null;
    hostEncodeMs?: number | null;
  },
): Promise<{ stats: RoomStreamStats; snapshot: StatsSampleSnapshot }> {
  const byId = await indexStatsReport(pc);
  const rtpType = options.direction === "inbound" ? "inbound-rtp" : "outbound-rtp";
  const videoRtp = findRtpReport(byId, rtpType, "video");
  const audioRtp = findRtpReport(byId, rtpType, "audio");
  const pair = findActiveCandidatePair(byId);
  const snapshot = buildSampleSnapshot(videoRtp, audioRtp, options.direction);
  const rates = computeSampleRates(snapshot, options.previous);
  const video = extractVideoStats(byId, videoRtp, rates.videoKbps, rates.avgEncodeMs, options.nativeEmuFps ?? null);
  const audio = extractAudioStats(byId, audioRtp, rates.audioKbps, options.audioFallbackState);
  const network = extractNetworkStats(
    byId,
    pair,
    videoRtp,
    audioRtp,
    options.measuredRttMs,
    rates,
    options.direction === "inbound" ? (options.hostEncodeMs ?? null) : rates.avgEncodeMs,
  );

  return {
    stats: {
      id: options.id,
      direction: options.direction,
      label: options.label,
      ...video,
      ...audio,
      ...network,
    },
    snapshot,
  };
}

async function indexStatsReport(pc: RTCPeerConnection) {
  const report = await pc.getStats();
  const byId = new Map<string, RawStatsReport>();
  report.forEach((value, key) => {
    byId.set(key, value as RawStatsReport);
  });
  return byId;
}

function buildSampleSnapshot(
  videoRtp: RawStatsReport | null,
  audioRtp: RawStatsReport | null,
  direction: "inbound" | "outbound",
): StatsSampleSnapshot {
  const bytesKey = direction === "inbound" ? "bytesReceived" : "bytesSent";
  return {
    timestampMs: numberField(videoRtp?.timestamp) ?? numberField(audioRtp?.timestamp) ?? performance.now(),
    videoBytes: numOrZero(videoRtp, bytesKey),
    audioBytes: numOrZero(audioRtp, bytesKey),
    framesEncoded: numOrZero(videoRtp, "framesEncoded"),
    totalEncodeTimeSec: numOrZero(videoRtp, "totalEncodeTime"),
    framesDecoded: numOrZero(videoRtp, "framesDecoded"),
    totalDecodeTimeSec: numOrZero(videoRtp, "totalDecodeTime"),
    jitterBufferDelaySec: numOrZero(videoRtp, "jitterBufferDelay"),
    jitterBufferEmittedCount: numOrZero(videoRtp, "jitterBufferEmittedCount"),
    totalProcessingDelaySec: numOrZero(videoRtp, "totalProcessingDelay"),
  };
}

function numOrZero(report: RawStatsReport | null, key: string): number {
  return report ? (numberField(report[key]) ?? 0) : 0;
}

type ComputedSampleRates = {
  videoKbps: number | null;
  audioKbps: number | null;
  avgEncodeMs: number | null;
  decodeMs: number | null;
  jitterBufferMs: number | null;
  processingMs: number | null;
};

function computeSampleRates(current: StatsSampleSnapshot, previous: StatsSampleSnapshot | null): ComputedSampleRates {
  const deltaSec = previous ? (current.timestampMs - previous.timestampMs) / 1000 : 0;
  return {
    videoKbps: computeKbps(current.videoBytes, previous?.videoBytes ?? null, deltaSec),
    audioKbps: computeKbps(current.audioBytes, previous?.audioBytes ?? null, deltaSec),
    avgEncodeMs: deltaAvgMs(current.totalEncodeTimeSec, previous?.totalEncodeTimeSec, current.framesEncoded, previous?.framesEncoded),
    decodeMs: deltaAvgMs(current.totalDecodeTimeSec, previous?.totalDecodeTimeSec, current.framesDecoded, previous?.framesDecoded),
    jitterBufferMs: deltaAvgMs(
      current.jitterBufferDelaySec,
      previous?.jitterBufferDelaySec,
      current.jitterBufferEmittedCount,
      previous?.jitterBufferEmittedCount,
    ),
    processingMs: deltaAvgMs(current.totalProcessingDelaySec, previous?.totalProcessingDelaySec, current.framesDecoded, previous?.framesDecoded),
  };
}

function deltaAvgMs(curSec: number, prevSec: number | undefined, curCount: number, prevCount: number | undefined): number | null {
  if (prevSec === undefined || prevCount === undefined) {
    return null;
  }
  const dCount = curCount - prevCount;
  const dSec = curSec - prevSec;
  if (dCount <= 0 || dSec < 0) {
    return null;
  }
  return Number(((dSec / dCount) * 1000).toFixed(1));
}

function extractVideoStats(
  byId: Map<string, RawStatsReport>,
  videoRtp: RawStatsReport | null,
  videoBitrateKbps: number | null,
  avgEncodeMs: number | null,
  nativeEmuFps: number | null,
) {
  const codec = resolveCodec(byId, videoRtp);
  const impl = typeof videoRtp?.encoderImplementation === "string"
    ? videoRtp.encoderImplementation
    : typeof videoRtp?.decoderImplementation === "string"
      ? videoRtp.decoderImplementation
      : null;
  return {
    videoWidth: numberField(videoRtp?.frameWidth),
    videoHeight: numberField(videoRtp?.frameHeight),
    fps: numberField(videoRtp?.framesPerSecond),
    videoBitrateKbps,
    videoCodec: codec?.name ?? null,
    encoderImpl: impl,
    avgEncodeMs,
    nativeEmuFps,
    framesDropped: numberField(videoRtp?.framesDropped),
    videoPacketsLost: numberField(videoRtp?.packetsLost),
    qualityLimitation: typeof videoRtp?.qualityLimitationReason === "string"
      ? videoRtp.qualityLimitationReason
      : null,
  };
}

function extractAudioStats(
  byId: Map<string, RawStatsReport>,
  audioRtp: RawStatsReport | null,
  audioBitrateKbps: number | null,
  fallback: AudioTrackHealth,
) {
  const codec = resolveCodec(byId, audioRtp);
  const mediaSourceAudio = findReportByType(byId, "media-source", "audio");
  const audioLevel = numberField(audioRtp?.audioLevel) ?? numberField(mediaSourceAudio?.audioLevel) ?? null;
  return {
    audioState: resolveAudioState(fallback, audioRtp, audioBitrateKbps),
    audioBitrateKbps,
    audioCodec: codec?.name ?? null,
    audioChannels: codec?.channels ?? null,
    audioSampleRate: codec?.clockRate ?? null,
    audioLevel,
    audioPacketsLost: numberField(audioRtp?.packetsLost),
  };
}

function extractNetworkStats(
  byId: Map<string, RawStatsReport>,
  pair: RawStatsReport | null,
  videoRtp: RawStatsReport | null,
  audioRtp: RawStatsReport | null,
  measuredRttMs: number | null,
  rates: ComputedSampleRates,
  hostEncodeMs: number | null,
) {
  const iceRttMs = pair && typeof pair.currentRoundTripTime === "number"
    ? Math.round(pair.currentRoundTripTime * 1000)
    : null;
  const rttMs = measuredRttMs ?? iceRttMs;
  const jitterSec = numberField(videoRtp?.jitter) ?? numberField(audioRtp?.jitter);
  const streamLatencyMs = estimateStreamLatencyMs(rttMs, hostEncodeMs, rates);
  return {
    rttMs,
    jitterMs: jitterSec !== null ? Math.round(jitterSec * 1000) : null,
    jitterBufferMs: rates.jitterBufferMs,
    decodeMs: rates.decodeMs,
    hostEncodeMs,
    streamLatencyMs,
    candidatePair: formatCandidatePair(byId, pair),
  };
}

function estimateStreamLatencyMs(
  rttMs: number | null,
  hostEncodeMs: number | null,
  rates: ComputedSampleRates,
): number | null {
  const oneWayNet = rttMs !== null ? rttMs / 2 : null;
  const receivePipeline = rates.processingMs ?? sumOptional(rates.jitterBufferMs, rates.decodeMs);
  if (oneWayNet === null && receivePipeline === null && hostEncodeMs === null) {
    return null;
  }
  const total = (oneWayNet ?? 0) + (hostEncodeMs ?? 0) + (receivePipeline ?? 0);
  return Number(total.toFixed(1));
}

function sumOptional(a: number | null, b: number | null): number | null {
  if (a === null && b === null) { return null; }
  return (a ?? 0) + (b ?? 0);
}

function findRtpReport(byId: Map<string, RawStatsReport>, type: string, kind: "video" | "audio") {
  for (const item of byId.values()) {
    if (item.type === type && (item.kind === kind || item.mediaType === kind)) {
      return item;
    }
  }
  return null;
}

function findReportByType(byId: Map<string, RawStatsReport>, type: string, kind: string) {
  for (const item of byId.values()) {
    if (item.type === type && (item.kind === kind || item.mediaType === kind)) {
      return item;
    }
  }
  return null;
}

function findActiveCandidatePair(byId: Map<string, RawStatsReport>): RawStatsReport | null {
  for (const item of byId.values()) {
    if (item.type === "transport" && typeof item.selectedCandidatePairId === "string") {
      const selected = byId.get(item.selectedCandidatePairId);
      if (selected) { return selected; }
    }
  }
  for (const item of byId.values()) {
    if (item.type === "candidate-pair" && (item.nominated === true || item.state === "succeeded")) {
      return item;
    }
  }
  return null;
}

function resolveCodec(byId: Map<string, RawStatsReport>, rtp: RawStatsReport | null) {
  if (!rtp || typeof rtp.codecId !== "string") { return null; }
  const codec = byId.get(rtp.codecId);
  if (!codec || typeof codec.mimeType !== "string") { return null; }
  const slash = codec.mimeType.indexOf("/");
  const name = slash >= 0 ? codec.mimeType.slice(slash + 1) : codec.mimeType;
  return {
    name,
    channels: numberField(codec.channels),
    clockRate: numberField(codec.clockRate),
  };
}

function formatCandidatePair(byId: Map<string, RawStatsReport>, pair: RawStatsReport | null): string | null {
  if (!pair) { return null; }
  const local = typeof pair.localCandidateId === "string" ? byId.get(pair.localCandidateId) : null;
  const remote = typeof pair.remoteCandidateId === "string" ? byId.get(pair.remoteCandidateId) : null;
  const localType = typeof local?.candidateType === "string" ? local.candidateType : null;
  const remoteType = typeof remote?.candidateType === "string" ? remote.candidateType : null;
  const protocol = typeof local?.protocol === "string" ? local.protocol.toUpperCase() : null;
  if (!localType && !remoteType) { return null; }
  const base = `${localType ?? "?"} ↔ ${remoteType ?? "?"}`;
  return protocol ? `${base} (${protocol})` : base;
}

function resolveAudioState(
  fallback: AudioTrackHealth,
  audioRtp: RawStatsReport | null,
  audioBitrateKbps: number | null,
): AudioTrackHealth {
  if (fallback === "muted" || fallback === "blocked") {
    return fallback;
  }
  if (!audioRtp && fallback === "no_track") {
    return "no_track";
  }
  if (audioRtp || (audioBitrateKbps !== null && audioBitrateKbps > 0)) {
    return "active";
  }
  return fallback;
}

function computeKbps(current: number, previous: number | null, deltaSec: number): number | null {
  if (previous === null || deltaSec <= 0.1 || current < previous) {
    return null;
  }
  return Math.round(((current - previous) * 8) / deltaSec / 1000);
}

function numberField(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
