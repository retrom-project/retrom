/**
 * Video codec capability detection, preference ordering, and SDP bitrate tuning
 * for WebRTC remote play sessions.
 */
export type VideoCodecPreference = "auto" | "vp9" | "h265" | "av1" | "h264" | "vp8";

export type ExplicitVideoCodec = Exclude<VideoCodecPreference, "auto">;

/**
 * Picks a `scaleResolutionDownBy` factor close to `targetScale` so both scaled
 * dimensions round to even integers (required by NV12/HEVC hardware encoders).
 */
export function resolveEvenScaleDown(width: number | undefined, height: number | undefined, targetScale = 1.5): number {
  if (!width || !height || width < 4 || height < 4 || targetScale <= 1) {
    return targetScale;
  }
  const idealW = Math.max(2, Math.round(width / targetScale / 2) * 2);
  for (let delta = 0; delta <= 64; delta += 2) {
    for (const candidateW of delta === 0 ? [idealW] : [idealW + delta, idealW - delta]) {
      if (candidateW < 2 || candidateW >= width) { continue; }
      const candidateH = Math.round((height * candidateW) / width);
      if (candidateH >= 2 && candidateH % 2 === 0) {
        return width / candidateW;
      }
    }
  }
  return targetScale;
}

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
  const mediaOnly = sorted.filter((codec) => classifyVideoCodec(codec) !== "OTHER");
  for (const transceiver of pc.getTransceivers()) {
    if (transceiver.sender.track?.kind !== "video" || typeof transceiver.setCodecPreferences !== "function") {
      continue;
    }
    try {
      transceiver.setCodecPreferences(sorted);
    } catch {
      try {
        if (mediaOnly.length > 0) {
          transceiver.setCodecPreferences(mediaOnly);
        }
      } catch { /* Optional browser codec preference. */ }
    }
  }
}

const AUXILIARY_SDP_CODECS = new Set(["RTX", "RED", "ULPFEC", "FLEXFEC-03"]);

/**
 * Extracts the ordered list of real video codec names from an SDP's m=video
 * payload list (excluding RTX/FEC), preserving negotiation priority order.
 */
export function extractSdpVideoCodecs(sdp: string): string[] {
  const lines = sdp.split(/\r?\n/);
  let inVideo = false;
  let payloads: string[] = [];
  const rtpmap = new Map<string, string>();
  for (const line of lines) {
    if (line.startsWith("m=")) {
      inVideo = line.startsWith("m=video");
      if (inVideo) {
        payloads = line.trim().split(/\s+/).slice(3);
      }
      continue;
    }
    if (!inVideo) { continue; }
    const match = /^a=rtpmap:(\d+)\s+([^/\s]+)/i.exec(line);
    if (match) {
      rtpmap.set(match[1], match[2].toUpperCase());
    }
  }
  const ordered: string[] = [];
  for (const pt of payloads) {
    const raw = rtpmap.get(pt);
    if (!raw || AUXILIARY_SDP_CODECS.has(raw)) { continue; }
    const normalized = raw === "HEVC" ? "H265" : raw;
    if (!ordered.includes(normalized)) {
      ordered.push(normalized);
    }
  }
  return ordered;
}

const PREF_TO_SDP_CODEC: Record<ExplicitVideoCodec, { sdp: string; label: string }> = {
  vp9: { sdp: "VP9", label: "VP9" },
  h265: { sdp: "H265", label: "H.265" },
  av1: { sdp: "AV1", label: "AV1" },
  h264: { sdp: "H264", label: "H.264" },
  vp8: { sdp: "VP8", label: "VP8" },
};

export function describeCodecFallback(
  preference: VideoCodecPreference,
  offerCodecs: string[],
  answerCodecs: string[],
  activeCodec: string | null = null,
): string | null {
  if (preference === "auto") {
    return null;
  }
  const wanted = PREF_TO_SDP_CODEC[preference];
  const offerSummary = offerCodecs.slice(0, 4).join("/") || "无";
  const answerSummary = answerCodecs.slice(0, 4).join("/") || "无";
  if (answerCodecs.length > 0 && answerCodecs[0] !== wanted.sdp) {
    if (offerCodecs[0] !== wanted.sdp) {
      return `房主 Offer 未排到 ${wanted.label}（Offer:${offerSummary} → Answer:${answerSummary}）`;
    }
    return `客机未支持 ${wanted.label} 解码（Offer:${offerSummary} → Answer:${answerSummary}）`;
  }
  if (activeCodec) {
    const normalized = activeCodec.toUpperCase() === "HEVC" ? "H265" : activeCodec.toUpperCase();
    if (normalized !== wanted.sdp) {
      return `SDP 已协商 ${wanted.label}，但编码器运行时回落至 ${normalized}`;
    }
  }
  return null;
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

/**
 * Tunes WebRTC SDP so Chromium starts streaming at high bitrate immediately
 * instead of ramping up slowly from ~300 kbps (which downscales retro pixel art),
 * and configures Opus audio for crisp stereo game sound.
 */
export function tuneSessionSdp(
  sdp: string,
  targetVideoBitrateKbps: number,
  maxVideoBitrateKbps = targetVideoBitrateKbps,
): string {
  const ceilingKbps = Math.max(targetVideoBitrateKbps, maxVideoBitrateKbps);
  // Keep initial start bitrate <= 8 Mbps so hardware HEVC Level 3.1 (10 Mbps max)
  // never rejects initial MediaFoundation encoder configuration on High preset.
  // Omit x-google-min-bitrate so mostly static scenes drop to real low bitrates
  // instead of burning a forced 1 Mbps floor.
  const startKbps = Math.max(2000, Math.min(8000, ceilingKbps, Math.round(targetVideoBitrateKbps * 0.6)));
  const lines = sdp.split("\r\n");
  const { videoPayloads, opusPayloads } = indexSdpPayloads(lines);
  const videoFmtp = {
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
