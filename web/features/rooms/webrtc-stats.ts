import type { PeerRouteHint } from "./protocol";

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

function isPrivateIpv4(address: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address);
  if (!match) {
    return false;
  }
  const a = Number(match[1]);
  const b = Number(match[2]);
  if (a === 10 || a === 127) { return true; }
  if (a === 192 && b === 168) { return true; }
  if (a === 169 && b === 254) { return true; }
  return a === 172 && b >= 16 && b <= 31;
}

export function isPrivateOrLocalAddress(address: string | null | undefined): boolean {
  const normalized = address?.trim().toLowerCase().replace(/^\[|\]$/g, "") ?? "";
  if (!normalized) {
    return false;
  }
  if (normalized.endsWith(".local")) {
    return true;
  }
  const v4 = normalized.startsWith("::ffff:") ? normalized.slice(7) : normalized;
  if (isPrivateIpv4(v4)) {
    return true;
  }
  return normalized === "::1" || /^f[cd][0-9a-f]{2}:/.test(normalized) || /^fe[89ab][0-9a-f]:/.test(normalized);
}

function isKnownPublicAddress(address: string | null | undefined): boolean {
  return Boolean(address && address.trim().length > 0 && !isPrivateOrLocalAddress(address));
}

function isPrivatePrflxPair(
  localType: string | null,
  remoteType: string | null,
  localAddress?: string | null,
  remoteAddress?: string | null,
): boolean {
  if (localType === "host" && remoteType === "prflx") {
    return isPrivateOrLocalAddress(remoteAddress);
  }
  if (localType === "prflx" && remoteType === "host") {
    return isPrivateOrLocalAddress(localAddress);
  }
  return false;
}

export function classifyConnectionRoute(
  localType: string | null,
  remoteType: string | null,
  localAddress?: string | null,
  remoteAddress?: string | null,
): ConnectionRouteKind | null {
  if (!localType && !remoteType) {
    return null;
  }
  if (localType === "relay" || remoteType === "relay") {
    return "relay";
  }
  if (localType === "srflx" || remoteType === "srflx") {
    return "p2p_direct";
  }
  if (isKnownPublicAddress(localAddress) || isKnownPublicAddress(remoteAddress)) {
    return "p2p_direct";
  }
  if (localType === "host" && remoteType === "host") {
    return "lan_direct";
  }
  return isPrivatePrflxPair(localType, remoteType, localAddress, remoteAddress) ? "lan_direct" : "p2p_direct";
}

function isHostOrPrflx(type: string | null): boolean {
  return type === "host" || type === "prflx";
}

function hasSrflxType(hint: PeerRouteHint): boolean {
  return hint.localType === "srflx" || hint.remoteType === "srflx";
}

function isLocalOnlyPair(hint: PeerRouteHint): boolean {
  return isHostOrPrflx(hint.localType) && isHostOrPrflx(hint.remoteType);
}

function isDirectP2PForced(self: PeerRouteHint, peer: PeerRouteHint, selfHasPublicAddress: boolean): boolean {
  return selfHasPublicAddress || hasSrflxType(self) || hasSrflxType(peer);
}

/**
 * Reconciles both peers' ICE perspectives so LAN Trickle-ICE races
 * (`host ↔ prflx` on one end, `host ↔ host` on the other) and asymmetric
 * single-sided TURN relays render identically on Host and Guest.
 */
export function reconcileConnectionRoute(
  self: PeerRouteHint | null,
  peer: PeerRouteHint | null,
  selfHasPublicAddress = false,
): ConnectionRouteKind | null {
  if (!self?.route) { return peer?.route ?? null; }
  if (!peer?.route) { return self.route; }
  if (self.route === "relay" || peer.route === "relay") { return "relay"; }
  if (isDirectP2PForced(self, peer, selfHasPublicAddress)) { return "p2p_direct"; }
  if (self.route === "lan_direct") { return "lan_direct"; }
  return peer.route === "lan_direct" && isLocalOnlyPair(self) ? "lan_direct" : self.route;
}

function resolveCandidateRoute(
  byId: Map<string, RawStatsReport>,
  pair: RawStatsReport | null,
  peerRouteHint: PeerRouteHint | null,
): {
  connectionRoute: ConnectionRouteKind | null;
  candidatePair: string | null;
  localRouteHint: PeerRouteHint | null;
} {
  if (!pair) {
    return { connectionRoute: null, candidatePair: null, localRouteHint: null };
  }
  const local = lookupReport(byId, stringField(pair, "localCandidateId"));
  const remote = lookupReport(byId, stringField(pair, "remoteCandidateId"));
  const localType = stringField(local, "candidateType");
  const remoteType = stringField(remote, "candidateType");
  const localAddress = stringField(local, "address") ?? stringField(local, "ip");
  const remoteAddress = stringField(remote, "address") ?? stringField(remote, "ip");
  const localRoute = classifyConnectionRoute(localType, remoteType, localAddress, remoteAddress);
  if (!localRoute) {
    return { connectionRoute: null, candidatePair: null, localRouteHint: null };
  }
  const localRouteHint: PeerRouteHint = { localType, remoteType, route: localRoute };
  const hasPublic = isKnownPublicAddress(localAddress) || isKnownPublicAddress(remoteAddress);
  const connectionRoute = reconcileConnectionRoute(localRouteHint, peerRouteHint, hasPublic);
  const protocol = stringField(local, "protocol")?.toUpperCase() ?? null;
  const relayProtocol = stringField(local, "relayProtocol")?.toUpperCase() ?? null;
  const localLabel = localType === "relay" && relayProtocol ? `relay/${relayProtocol}` : (localType ?? "?");
  const base = `${localLabel} ↔ ${remoteType ?? "?"}`;
  return {
    connectionRoute,
    candidatePair: protocol ? `${base} (${protocol})` : base,
    localRouteHint,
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
