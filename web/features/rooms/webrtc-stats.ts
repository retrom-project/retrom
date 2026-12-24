export type AudioTrackHealth = "active" | "muted" | "no_track" | "blocked";
export type ConnectionRouteKind = "lan_direct" | "p2p_direct" | "relay";

export type RoomStreamStats = {
  id: string;
  direction: "inbound" | "outbound";
  label: string;
  videoWidth: number | null;
  videoHeight: number | null;
  fps: number | null;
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

export {
  applyVideoSenderEncoding,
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
  const route = resolveCandidateRoute(byId, pair);
  return {
    rttMs,
    jitterMs: jitterSec !== null ? Math.round(jitterSec * 1000) : null,
    jitterBufferMs: rates.jitterBufferMs,
    decodeMs: rates.decodeMs,
    hostEncodeMs,
    streamLatencyMs,
    connectionRoute: route.connectionRoute,
    candidatePair: route.candidatePair,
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

export function classifyConnectionRoute(
  localType: string | null,
  remoteType: string | null,
): ConnectionRouteKind | null {
  if (!localType && !remoteType) {
    return null;
  }
  if (localType === "relay" || remoteType === "relay") {
    return "relay";
  }
  if (localType === "host" && remoteType === "host") {
    return "lan_direct";
  }
  return "p2p_direct";
}

function resolveCandidateRoute(
  byId: Map<string, RawStatsReport>,
  pair: RawStatsReport | null,
): { connectionRoute: ConnectionRouteKind | null; candidatePair: string | null } {
  if (!pair) {
    return { connectionRoute: null, candidatePair: null };
  }
  const local = lookupReport(byId, stringField(pair, "localCandidateId"));
  const remote = lookupReport(byId, stringField(pair, "remoteCandidateId"));
  const localType = stringField(local, "candidateType");
  const remoteType = stringField(remote, "candidateType");
  const connectionRoute = classifyConnectionRoute(localType, remoteType);
  if (!connectionRoute) {
    return { connectionRoute: null, candidatePair: null };
  }
  const protocol = stringField(local, "protocol")?.toUpperCase() ?? null;
  const relayProtocol = stringField(local, "relayProtocol")?.toUpperCase() ?? null;
  const localLabel = localType === "relay" && relayProtocol ? `relay/${relayProtocol}` : (localType ?? "?");
  const base = `${localLabel} ↔ ${remoteType ?? "?"}`;
  return {
    connectionRoute,
    candidatePair: protocol ? `${base} (${protocol})` : base,
  };
}

function lookupReport(byId: Map<string, RawStatsReport>, id: string | null): RawStatsReport | null {
  return id ? (byId.get(id) ?? null) : null;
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
