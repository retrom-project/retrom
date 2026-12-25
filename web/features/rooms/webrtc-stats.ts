import type { PeerRouteHint } from "./protocol";
import { resolveCandidateRoute, type ConnectionRouteKind } from "./webrtc-route";

export type AudioTrackHealth = "active" | "muted" | "no_track" | "blocked";
export {
  classifyConnectionRoute,
  isPrivateOrLocalAddress,
  reconcileConnectionRoute,
  type ConnectionRouteKind,
} from "./webrtc-route";

export type RoomStreamStats = {
  id: string;
  direction: "inbound" | "outbound";
  label: string;
  videoWidth: number | null;
  videoHeight: number | null;
  fps: number | null;
  videoSourceFps: number | null;
  videoEncodedFps: number | null;
  encoderDropFps: number | null;
  videoBitrateKbps: number | null;
  videoCodec: string | null;
  codecNote?: string | null;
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
  connectionRoute: ConnectionRouteKind | null;
  candidatePair: string | null;
};

export type StatsSampleSnapshot = {
  timestampMs: number;
  videoRtpTimestampMs?: number | null;
  audioRtpTimestampMs?: number | null;
  videoBytes: number;
  audioBytes: number;
  framesEncoded: number;
  encodedFrames?: number | null;
  totalEncodeTimeSec: number;
  framesDecoded: number;
  totalDecodeTimeSec: number;
  jitterBufferDelaySec: number;
  jitterBufferEmittedCount: number;
  totalProcessingDelaySec: number;
  sourceTimestampMs?: number | null;
  sourceFrames?: number | null;
};

type RawStatsReport = Record<string, unknown> & {
  id?: string;
  type?: string;
  kind?: string;
  mediaType?: string;
  timestamp?: number;
};

export {
  applyVideoSenderEncoding,
  applyVideoTrackContentHint,
  createPeerBitrateController,
  describeCodecFallback,
  extractSdpVideoCodecs,
  getSupportedVideoCodecs,
  isSameVideoEncodingTarget,
  preferSharpVideoCodecs,
  readVideoTrackDimensions,
  resolveEvenScaleDown,
  resolveResolutionScaledBitrateBps,
  resolveVideoEncodingTarget,
  tuneSessionSdp,
  type BitratePreset,
  type ExplicitVideoCodec,
  type PeerBitrateController,
  type VideoCodecPreference,
  type VideoEncodingTarget,
} from "./webrtc-codec";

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
    peerRouteHint?: PeerRouteHint | null;
  },
): Promise<{ stats: RoomStreamStats; snapshot: StatsSampleSnapshot; localRouteHint: PeerRouteHint | null }> {
  const byId = await indexStatsReport(pc);
  const rtpType = options.direction === "inbound" ? "inbound-rtp" : "outbound-rtp";
  const videoRtp = findReportByType(byId, rtpType, "video");
  const audioRtp = findReportByType(byId, rtpType, "audio");
  const videoSource = resolveVideoMediaSource(byId, videoRtp, options.direction);
  const pair = findActiveCandidatePair(byId);
  const snapshot = buildSampleSnapshot(videoRtp, audioRtp, videoSource, options.direction);
  const rates = computeSampleRates(snapshot, options.previous, videoRtp, videoSource, options.direction);
  const video = extractVideoStats(byId, videoRtp, rates, options.nativeEmuFps ?? null);
  const audio = extractAudioStats(byId, audioRtp, rates.audioKbps, options.audioFallbackState);
  const network = extractNetworkStats(
    byId,
    pair,
    videoRtp,
    audioRtp,
    options.measuredRttMs,
    rates,
    options.direction === "inbound" ? (options.hostEncodeMs ?? null) : rates.avgEncodeMs,
    options.peerRouteHint ?? null,
  );

  return {
    stats: {
      id: options.id,
      direction: options.direction,
      label: options.label,
      ...video,
      ...audio,
      ...network.fields,
    },
    snapshot,
    localRouteHint: network.localRouteHint,
  };
}

export async function readPeerRouteHint(pc: RTCPeerConnection): Promise<PeerRouteHint | null> {
  try {
    const byId = await indexStatsReport(pc);
    const pair = findActiveCandidatePair(byId);
    return resolveCandidateRoute(byId, pair, null).localRouteHint;
  } catch {
    return null;
  }
}

async function indexStatsReport(pc: RTCPeerConnection) {
  const report = await pc.getStats();
  const byId = new Map<string, RawStatsReport>();
  report.forEach((value, key) => {
    byId.set(key, value as RawStatsReport);
  });
  return byId;
}

const ENCODER_DROP_MIN_SOURCE_FPS = 5;
const ENCODER_DROP_MIN_DELTA_FPS = 3;
const ENCODER_DROP_MAX_RATIO = 0.92;
const ENCODER_DROP_WARMUP_MIN_FRAMES = 30;

function isNonNegativeFinite(value: number | null): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function computeEncoderDropFps(
  sourceFps: number | null,
  encodedFps: number | null,
): number | null {
  if (!isNonNegativeFinite(sourceFps) || !isNonNegativeFinite(encodedFps)) {
    return null;
  }
  const drop = round1(Math.max(0, sourceFps - encodedFps));
  if (
    sourceFps < ENCODER_DROP_MIN_SOURCE_FPS ||
    drop < ENCODER_DROP_MIN_DELTA_FPS ||
    encodedFps / sourceFps > ENCODER_DROP_MAX_RATIO
  ) {
    return 0;
  }
  return drop;
}

function resolveVideoMediaSource(
  byId: Map<string, RawStatsReport>,
  videoRtp: RawStatsReport | null,
  direction: "inbound" | "outbound",
): RawStatsReport | null {
  if (direction !== "outbound") {
    return null;
  }
  const sourceId = stringField(videoRtp, "mediaSourceId");
  if (sourceId) {
    const linked = byId.get(sourceId);
    if (linked && linked.type === "media-source") {
      return linked;
    }
  }
  return findReportByType(byId, "media-source", "video");
}

function buildSampleSnapshot(
  videoRtp: RawStatsReport | null,
  audioRtp: RawStatsReport | null,
  videoSource: RawStatsReport | null,
  direction: "inbound" | "outbound",
): StatsSampleSnapshot {
  const bytesKey = direction === "inbound" ? "bytesReceived" : "bytesSent";
  const videoRtpTimestampMs = numberField(videoRtp?.timestamp);
  const audioRtpTimestampMs = numberField(audioRtp?.timestamp);
  const sourceTimestampMs = numberField(videoSource?.timestamp);
  return {
    timestampMs: videoRtpTimestampMs ?? audioRtpTimestampMs ?? sourceTimestampMs ?? performance.now(),
    videoRtpTimestampMs,
    audioRtpTimestampMs,
    videoBytes: numOrZero(videoRtp, bytesKey),
    audioBytes: numOrZero(audioRtp, bytesKey),
    framesEncoded: numOrZero(videoRtp, "framesEncoded"),
    encodedFrames: direction === "outbound" ? numberField(videoRtp?.framesEncoded) : null,
    totalEncodeTimeSec: numOrZero(videoRtp, "totalEncodeTime"),
    framesDecoded: numOrZero(videoRtp, "framesDecoded"),
    totalDecodeTimeSec: numOrZero(videoRtp, "totalDecodeTime"),
    jitterBufferDelaySec: numOrZero(videoRtp, "jitterBufferDelay"),
    jitterBufferEmittedCount: numOrZero(videoRtp, "jitterBufferEmittedCount"),
    totalProcessingDelaySec: numOrZero(videoRtp, "totalProcessingDelay"),
    sourceTimestampMs,
    sourceFrames: numberField(videoSource?.frames),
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
  videoSourceFps: number | null;
  videoEncodedFps: number | null;
  encoderDropFps: number | null;
};

function resolveMediaDeltaSec(
  currentTs: number | null | undefined,
  previousTs: number | null | undefined,
  fallbackDeltaSec: number,
): number {
  if (previousTs === null || currentTs === null) {
    return 0;
  }
  if (typeof currentTs === "number" && typeof previousTs === "number") {
    return (currentTs - previousTs) / 1000;
  }
  return fallbackDeltaSec;
}

function resolvePreviousEncodedFrames(previous: StatsSampleSnapshot | null): number | null {
  if (!previous) {
    return null;
  }
  return previous.encodedFrames !== undefined ? previous.encodedFrames : previous.framesEncoded;
}

function computeSampleRates(
  current: StatsSampleSnapshot,
  previous: StatsSampleSnapshot | null,
  videoRtp: RawStatsReport | null,
  videoSource: RawStatsReport | null,
  direction: "inbound" | "outbound",
): ComputedSampleRates {
  if (!previous) {
    return {
      videoKbps: null,
      audioKbps: null,
      avgEncodeMs: null,
      decodeMs: null,
      jitterBufferMs: null,
      processingMs: null,
      ...computeOutboundFrameRates(current, null, videoRtp, videoSource, direction, 0),
    };
  }
  const deltaSec = (current.timestampMs - previous.timestampMs) / 1000;
  const videoDeltaSec = resolveMediaDeltaSec(current.videoRtpTimestampMs, previous.videoRtpTimestampMs, deltaSec);
  const audioDeltaSec = resolveMediaDeltaSec(current.audioRtpTimestampMs, previous.audioRtpTimestampMs, deltaSec);
  return {
    videoKbps: computeKbps(current.videoBytes, previous.videoBytes, videoDeltaSec),
    audioKbps: computeKbps(current.audioBytes, previous.audioBytes, audioDeltaSec),
    avgEncodeMs: deltaAvgMs(current.totalEncodeTimeSec, previous.totalEncodeTimeSec, current.framesEncoded, previous.framesEncoded),
    decodeMs: deltaAvgMs(current.totalDecodeTimeSec, previous.totalDecodeTimeSec, current.framesDecoded, previous.framesDecoded),
    jitterBufferMs: deltaAvgMs(
      current.jitterBufferDelaySec,
      previous.jitterBufferDelaySec,
      current.jitterBufferEmittedCount,
      previous.jitterBufferEmittedCount,
    ),
    processingMs: deltaAvgMs(current.totalProcessingDelaySec, previous.totalProcessingDelaySec, current.framesDecoded, previous.framesDecoded),
    ...computeOutboundFrameRates(current, previous, videoRtp, videoSource, direction, videoDeltaSec),
  };
}

function computeOutboundFrameRates(
  current: StatsSampleSnapshot,
  previous: StatsSampleSnapshot | null,
  videoRtp: RawStatsReport | null,
  videoSource: RawStatsReport | null,
  direction: "inbound" | "outbound",
  videoDeltaSec: number,
): Pick<ComputedSampleRates, "videoSourceFps" | "videoEncodedFps" | "encoderDropFps"> {
  if (direction !== "outbound") {
    return { videoSourceFps: null, videoEncodedFps: null, encoderDropFps: null };
  }
  const sourceDeltaSec = previous
    ? resolveMediaDeltaSec(current.sourceTimestampMs, previous.sourceTimestampMs, videoDeltaSec)
    : 0;
  const sourceDeltaFps = computeDeltaRate(current.sourceFrames, previous?.sourceFrames, sourceDeltaSec);
  const prevEncoded = resolvePreviousEncodedFrames(previous);
  const encodedFrames = current.encodedFrames ?? null;
  const encoderStartedMidInterval = prevEncoded === 0 && encodedFrames !== null && encodedFrames > 0;
  const encodedDeltaFps = encoderStartedMidInterval
    ? null
    : computeDeltaRate(encodedFrames, prevEncoded, videoDeltaSec);
  const instantSourceFps = round1OrNull(numberField(videoSource?.framesPerSecond));
  const instantEncodedFps = round1OrNull(numberField(videoRtp?.framesPerSecond));
  const hasCumulativeSource =
    typeof current.sourceFrames === "number" && typeof previous?.sourceFrames === "number";
  return {
    videoSourceFps: sourceDeltaFps ?? instantSourceFps,
    videoEncodedFps: encodedDeltaFps ?? instantEncodedFps,
    encoderDropFps: resolveOutboundEncoderDropFps({
      sourceDeltaFps,
      encodedDeltaFps,
      instantSourceFps,
      instantEncodedFps,
      encodedFrames,
      encoderStartedMidInterval,
      hasCumulativeSource,
    }),
  };
}

function resolveOutboundEncoderDropFps(input: {
  sourceDeltaFps: number | null;
  encodedDeltaFps: number | null;
  instantSourceFps: number | null;
  instantEncodedFps: number | null;
  encodedFrames: number | null;
  encoderStartedMidInterval: boolean;
  hasCumulativeSource: boolean;
}): number | null {
  if (input.sourceDeltaFps !== null && input.encodedDeltaFps !== null) {
    return computeEncoderDropFps(input.sourceDeltaFps, input.encodedDeltaFps);
  }
  if (input.encoderStartedMidInterval || input.hasCumulativeSource) {
    return null;
  }
  if (input.encodedFrames !== null && input.encodedFrames < ENCODER_DROP_WARMUP_MIN_FRAMES) {
    return null;
  }
  return computeEncoderDropFps(input.instantSourceFps, input.instantEncodedFps);
}

function round1(value: number): number {
  return Number(value.toFixed(1));
}

function round1OrNull(value: number | null): number | null {
  return value === null ? null : round1(value);
}

function computeDeltaRate(
  currentCount: number | null | undefined,
  previousCount: number | null | undefined,
  deltaSec: number,
): number | null {
  if (
    typeof currentCount !== "number" ||
    typeof previousCount !== "number" ||
    deltaSec <= 0.1 ||
    currentCount < previousCount
  ) {
    return null;
  }
  return round1((currentCount - previousCount) / deltaSec);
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
  rates: ComputedSampleRates,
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
    fps: numberField(videoRtp?.framesPerSecond) ?? rates.videoEncodedFps,
    videoSourceFps: rates.videoSourceFps,
    videoEncodedFps: rates.videoEncodedFps,
    encoderDropFps: rates.encoderDropFps,
    videoBitrateKbps: rates.videoKbps,
    videoCodec: codec?.name ?? null,
    encoderImpl: impl,
    avgEncodeMs: rates.avgEncodeMs,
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
  peerRouteHint: PeerRouteHint | null,
) {
  const iceRttMs = pair && typeof pair.currentRoundTripTime === "number"
    ? Math.round(pair.currentRoundTripTime * 1000)
    : null;
  const rttMs = measuredRttMs ?? iceRttMs;
  const jitterSec = numberField(videoRtp?.jitter) ?? numberField(audioRtp?.jitter);
  const streamLatencyMs = estimateStreamLatencyMs(rttMs, hostEncodeMs, rates);
  const route = resolveCandidateRoute(byId, pair, peerRouteHint);
  return {
    fields: {
      rttMs,
      jitterMs: jitterSec !== null ? Math.round(jitterSec * 1000) : null,
      jitterBufferMs: rates.jitterBufferMs,
      decodeMs: rates.decodeMs,
      hostEncodeMs,
      streamLatencyMs,
      connectionRoute: route.connectionRoute,
      candidatePair: route.candidatePair,
    },
    localRouteHint: route.localRouteHint,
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

function stringField(report: RawStatsReport | null, key: string): string | null {
  const value = report?.[key];
  return typeof value === "string" && value.length > 0 ? value : null;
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
