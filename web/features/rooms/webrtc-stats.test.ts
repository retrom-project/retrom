import { describe, expect, it, vi } from "vitest";
import {
  applyVideoSenderEncoding,
  classifyConnectionRoute,
  collectPeerStreamStats,
  computeEncoderDropFps,
  describeCodecFallback,
  extractSdpVideoCodecs,
  getSupportedVideoCodecs,
  isPrivateOrLocalAddress,
  preferSharpVideoCodecs,
  reconcileConnectionRoute,
  resolveEvenScaleDown,
  resolveResolutionScaledBitrateBps,
  resolveVideoEncodingTarget,
  tuneSessionSdp,
} from "./webrtc-stats";

describe("tuneSessionSdp", () => {
  it("scales start bitrate from target while preserving max-bitrate ceiling and stereo Opus", () => {
    const sample = [
      "v=0",
      "m=video 9 UDP/TLS/RTP/SAVPF 96 98 100 102",
      "a=rtpmap:96 VP8/90000",
      "a=rtpmap:98 VP9/90000",
      "a=fmtp:98 profile-id=0",
      "a=rtpmap:100 H265/90000",
      "a=fmtp:100 profile-id=1",
      "a=rtpmap:102 AV1/90000",
      "m=audio 9 UDP/TLS/RTP/SAVPF 111",
      "a=rtpmap:111 opus/48000/2",
      "a=fmtp:111 minptime=10;useinbandfec=1",
    ].join("\r\n");

    // 10 Mbps HD standard -> 5000 kbps start, 25000 kbps ceiling.
    const tunedHd = tuneSessionSdp(sample, 10000, 25000);
    expect(tunedHd).toContain("a=fmtp:96 x-google-start-bitrate=5000;x-google-max-bitrate=25000");
    expect(tunedHd).toContain("a=fmtp:98 profile-id=0;x-google-start-bitrate=5000;x-google-max-bitrate=25000");
    expect(tunedHd).toContain("a=fmtp:100 profile-id=1;x-google-start-bitrate=5000;x-google-max-bitrate=25000");
    expect(tunedHd).toContain("a=fmtp:102 x-google-start-bitrate=5000;x-google-max-bitrate=25000");
    expect(tunedHd).not.toContain("x-google-min-bitrate");
    expect(tunedHd).toContain("a=fmtp:111 minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1;maxaveragebitrate=128000");

    // 640x480 retro standard (3000 kbps) -> 1500 kbps start, ceiling remains 25000 kbps.
    const tunedRetro = tuneSessionSdp(sample, 3000, 25000);
    expect(tunedRetro).toContain("a=fmtp:98 profile-id=0;x-google-start-bitrate=1500;x-google-max-bitrate=25000");

    // 640x480 retro low (1500 kbps) -> clamped to 800 kbps start.
    const tunedLow = tuneSessionSdp(sample, 1500, 25000);
    expect(tunedLow).toContain("a=fmtp:98 profile-id=0;x-google-start-bitrate=800;x-google-max-bitrate=25000");

    // HD high (20000 kbps) -> clamped to 6000 kbps start.
    const tunedHigh = tuneSessionSdp(sample, 20000, 25000);
    expect(tunedHigh).toContain("a=fmtp:98 profile-id=0;x-google-start-bitrate=6000;x-google-max-bitrate=25000");

    // Start bitrate never exceeds ceiling even when ceiling is below 800 kbps.
    const tunedTight = tuneSessionSdp(sample, 500, 500);
    expect(tunedTight).toContain("a=fmtp:98 profile-id=0;x-google-start-bitrate=500;x-google-max-bitrate=500");
  });
});

describe("resolution-aware bitrate tiers and sender encoding", () => {
  it("selects bitrate tiers by pixel area and falls back to HD tier for invalid/missing sizes", () => {
    // <= 640x480 (307,200 px)
    expect(resolveResolutionScaledBitrateBps("low", 640, 480)).toBe(1_500_000);
    expect(resolveResolutionScaledBitrateBps("standard", 640, 480)).toBe(3_000_000);
    expect(resolveResolutionScaledBitrateBps("high", 640, 480)).toBe(6_000_000);
    expect(resolveResolutionScaledBitrateBps("standard", 512, 480)).toBe(3_000_000);

    // > 640x480 and <= 960x720 (691,200 px)
    expect(resolveResolutionScaledBitrateBps("low", 640, 481)).toBe(2_500_000);
    expect(resolveResolutionScaledBitrateBps("standard", 768, 448)).toBe(6_000_000);
    expect(resolveResolutionScaledBitrateBps("low", 960, 720)).toBe(2_500_000);
    expect(resolveResolutionScaledBitrateBps("standard", 960, 720)).toBe(6_000_000);
    expect(resolveResolutionScaledBitrateBps("high", 960, 720)).toBe(10_000_000);

    // > 960x720 or unknown/invalid
    expect(resolveResolutionScaledBitrateBps("low", 961, 720)).toBe(4_000_000);
    expect(resolveResolutionScaledBitrateBps("standard", 1280, 720)).toBe(10_000_000);
    expect(resolveResolutionScaledBitrateBps("high", 1920, 1080)).toBe(20_000_000);
    expect(resolveResolutionScaledBitrateBps("standard", undefined, undefined)).toBe(10_000_000);
    expect(resolveResolutionScaledBitrateBps("low", 0, 480)).toBe(4_000_000);
    expect(resolveResolutionScaledBitrateBps("high", Number.NaN, 480)).toBe(20_000_000);

    // Spectator stays capped by min(resolution-scaled tier, 8 Mbps).
    expect(resolveVideoEncodingTarget("standard", "spectator", 640, 480).maxBitrate).toBe(3_000_000);
    expect(resolveVideoEncodingTarget("high", "spectator", 1280, 720).maxBitrate).toBe(8_000_000);

    // Vertical/tate low-res streams (<= 640x480 pixel area even with height > 480) stay unscaled on low preset.
    expect(resolveVideoEncodingTarget("low", "player", 480, 640)).toEqual({
      maxBitrate: 1_500_000,
      scaleResolutionDownBy: 1,
      degradationPreference: "maintain-framerate",
    });
    expect(resolveVideoEncodingTarget("low", "player", 448, 512)).toEqual({
      maxBitrate: 1_500_000,
      scaleResolutionDownBy: 1,
      degradationPreference: "maintain-framerate",
    });
    // Mid-res vertical/landscape (> 640x480 pixel area and height > 480) still downscales on low preset.
    expect(resolveVideoEncodingTarget("low", "player", 960, 720).scaleResolutionDownBy).toBeCloseTo(1.5, 2);
  });

  it("sets scalabilityMode L1T1 and retries without it when setParameters rejects scalabilityMode", async () => {
    const appliedParams: Array<RTCRtpSendParameters & { degradationPreference?: string }> = [];
    const sender = {
      getParameters: () => ({ encodings: [{ maxFramerate: 60 }] }),
      setParameters: vi.fn(async (next: RTCRtpSendParameters & { degradationPreference?: string }) => {
        const enc = next.encodings[0] as RTCRtpEncodingParameters & { scalabilityMode?: string };
        appliedParams.push({ ...next, encodings: [{ ...enc }] });
        if (enc.scalabilityMode) {
          throw new DOMException("scalabilityMode unsupported", "OperationError");
        }
      }),
    } as unknown as RTCRtpSender;

    const ok = await applyVideoSenderEncoding(sender, {
      maxBitrate: 3_000_000,
      scaleResolutionDownBy: 1,
      degradationPreference: "maintain-resolution",
    });

    expect(ok).toBe(true);
    expect(appliedParams).toHaveLength(2);
    expect((appliedParams[0].encodings[0] as { scalabilityMode?: string }).scalabilityMode).toBe("L1T1");
    expect((appliedParams[1].encodings[0] as { scalabilityMode?: string }).scalabilityMode).toBeUndefined();
    expect(appliedParams[1].encodings[0].maxBitrate).toBe(3_000_000);
    expect(appliedParams[1].encodings[0].maxFramerate).toBeUndefined();
    expect(appliedParams[1].degradationPreference).toBe("maintain-resolution");
  });
});

describe("preferSharpVideoCodecs", () => {
  it("prioritizes VP9 first under auto, ranks H.264 Constrained High (640c) ahead of CB (42e0), and keeps AV1/H265 after stable fallback", () => {
    const origSender = globalThis.RTCRtpSender;
    const setCodecPreferences = vi.fn();
    globalThis.RTCRtpSender = {
      getCapabilities: () => ({
        codecs: [
          { mimeType: "video/AV1", clockRate: 90000 },
          { mimeType: "video/H265", clockRate: 90000 },
          { mimeType: "video/VP8", clockRate: 90000 },
          { mimeType: "video/H264", clockRate: 90000, sdpFmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f" },
          { mimeType: "video/H264", clockRate: 90000, sdpFmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640c1f0" },
          { mimeType: "video/H264", clockRate: 90000, sdpFmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f" },
          { mimeType: "video/H264", clockRate: 90000, sdpFmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640c1f" },
          { mimeType: "video/VP9", clockRate: 90000, sdpFmtpLine: "profile-id=0" },
        ],
        headerExtensions: [],
      }),
    } as unknown as typeof RTCRtpSender;
    try {
      const fakePc = {
        getTransceivers: () => [{ sender: { track: { kind: "video" } }, setCodecPreferences }],
      } as unknown as RTCPeerConnection;
      preferSharpVideoCodecs(fakePc, "auto");
      const ordered = setCodecPreferences.mock.calls[0][0] as Array<{ mimeType: string; sdpFmtpLine?: string }>;
      expect(ordered.map((c) => `${c.mimeType}:${c.sdpFmtpLine ?? ""}`)).toEqual([
        "video/VP9:profile-id=0",
        "video/H264:level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640c1f",
        "video/H264:level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
        "video/VP8:",
        "video/H265:",
        "video/H264:level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f",
        "video/H264:level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640c1f0",
        "video/AV1:",
      ]);

      preferSharpVideoCodecs(fakePc, "h264");
      const h264Ordered = setCodecPreferences.mock.calls[1][0] as Array<{ mimeType: string; sdpFmtpLine?: string }>;
      expect(h264Ordered.slice(0, 3).map((c) => c.sdpFmtpLine)).toEqual([
        "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640c1f",
        "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
        "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f",
      ]);
    } finally {
      globalThis.RTCRtpSender = origSender;
    }
  });

  it("prioritizes H.265 and AV1 when explicitly selected and detects supported sender codecs", () => {
    const origSender = globalThis.RTCRtpSender;
    const setCodecPreferences = vi.fn();
    globalThis.RTCRtpSender = {
      getCapabilities: () => ({
        codecs: [
          { mimeType: "video/VP8", clockRate: 90000 },
          { mimeType: "video/H264", clockRate: 90000, sdpFmtpLine: "profile-level-id=42e01f" },
          { mimeType: "video/VP9", clockRate: 90000 },
          { mimeType: "video/H265", clockRate: 90000 },
          { mimeType: "video/AV1", clockRate: 90000 },
        ],
        headerExtensions: [],
      }),
    } as unknown as typeof RTCRtpSender;
    try {
      const supported = getSupportedVideoCodecs();
      expect(supported).toEqual(new Set(["vp8", "h264", "vp9", "h265", "av1"]));

      const fakePc = {
        getTransceivers: () => [{ sender: { track: { kind: "video" } }, setCodecPreferences }],
      } as unknown as RTCPeerConnection;

      preferSharpVideoCodecs(fakePc, "h265");
      const h265Order = setCodecPreferences.mock.calls[0][0] as Array<{ mimeType: string }>;
      expect(h265Order.map((c) => c.mimeType)).toEqual([
        "video/H265",
        "video/VP9",
        "video/H264",
        "video/VP8",
        "video/AV1",
      ]);

      preferSharpVideoCodecs(fakePc, "av1");
      const av1Order = setCodecPreferences.mock.calls[1][0] as Array<{ mimeType: string }>;
      expect(av1Order.map((c) => c.mimeType)).toEqual([
        "video/AV1",
        "video/VP9",
        "video/H265",
        "video/H264",
        "video/VP8",
      ]);
    } finally {
      globalThis.RTCRtpSender = origSender;
    }
  });

  it("extracts ordered video codecs from SDP and explains guest fallback", () => {
    const offerSdp = [
      "v=0",
      "m=video 9 UDP/TLS/RTP/SAVPF 100 101 98 99",
      "a=rtpmap:100 H265/90000",
      "a=rtpmap:101 rtx/90000",
      "a=rtpmap:98 VP9/90000",
      "a=rtpmap:99 rtx/90000",
    ].join("\r\n");
    const answerSdp = [
      "v=0",
      "m=video 9 UDP/TLS/RTP/SAVPF 98 99",
      "a=rtpmap:98 VP9/90000",
      "a=rtpmap:99 rtx/90000",
    ].join("\r\n");

    const offerCodecs = extractSdpVideoCodecs(offerSdp);
    const answerCodecs = extractSdpVideoCodecs(answerSdp);
    expect(offerCodecs).toEqual(["H265", "VP9"]);
    expect(answerCodecs).toEqual(["VP9"]);
    expect(describeCodecFallback("h265", offerCodecs, answerCodecs)).toContain("客机未支持 H.265 解码");
    expect(describeCodecFallback("h265", ["H265", "VP9"], ["H265"], "H265")).toBeNull();
    expect(describeCodecFallback("h265", ["H265", "VP9"], ["H265"], "VP9")).toContain("运行时回落至 VP9");
    expect(describeCodecFallback("auto", offerCodecs, answerCodecs)).toBeNull();
  });

  it("computes an even-dimension scaleResolutionDownBy near 1.5 for arbitrary aspect ratios", () => {
    for (const [w, h] of [[758, 720], [1280, 720], [1920, 1080], [1152, 720]]) {
      const scale = resolveEvenScaleDown(w, h, 1.5);
      const outW = Math.round(w / scale);
      const outH = Math.round(h / scale);
      expect(outW % 2, `${w}x${h} -> ${outW}x${outH}`).toBe(0);
      expect(outH % 2, `${w}x${h} -> ${outW}x${outH}`).toBe(0);
      expect(scale).toBeGreaterThan(1.35);
      expect(scale).toBeLessThan(1.65);
    }
    expect(resolveEvenScaleDown(undefined, undefined, 1.5)).toBe(1.5);
  });
});

describe("collectPeerStreamStats", () => {
  it("computes video/audio bitrates, codecs, resolution, fps, audio level, and candidate pair", async () => {
    const entries: Array<[string, Record<string, unknown>]> = [
      ["v1", {
        type: "inbound-rtp", kind: "video", timestamp: 2000, bytesReceived: 750_000,
        frameWidth: 1152, frameHeight: 720, framesPerSecond: 60, framesDropped: 1,
        framesDecoded: 60, totalDecodeTime: 0.12, jitterBufferDelay: 0.48,
        jitterBufferEmittedCount: 60, totalProcessingDelay: 0.6,
        packetsLost: 0, jitter: 0.004, codecId: "cv",
      }],
      ["a1", {
        type: "inbound-rtp", kind: "audio", timestamp: 2000, bytesReceived: 16_000,
        audioLevel: 0.42, packetsLost: 0, codecId: "ca",
      }],
      ["cv", { type: "codec", mimeType: "video/VP9" }],
      ["ca", { type: "codec", mimeType: "audio/opus", channels: 2, clockRate: 48000 }],
      ["t1", { type: "transport", selectedCandidatePairId: "cp1" }],
      ["cp1", { type: "candidate-pair", localCandidateId: "lc1", remoteCandidateId: "rc1", currentRoundTripTime: 0.008 }],
      ["lc1", { type: "local-candidate", candidateType: "host", protocol: "udp" }],
      ["rc1", { type: "remote-candidate", candidateType: "host", protocol: "udp" }],
    ];
    const fakePc = {
      getStats: async () => new Map(entries),
    } as unknown as RTCPeerConnection;

    const { stats } = await collectPeerStreamStats(fakePc, {
      id: "guest",
      direction: "inbound",
      label: "接收画面",
      previous: {
        timestampMs: 1000,
        videoBytes: 0,
        audioBytes: 0,
        framesEncoded: 0,
        totalEncodeTimeSec: 0,
        framesDecoded: 0,
        totalDecodeTimeSec: 0,
        jitterBufferDelaySec: 0,
        jitterBufferEmittedCount: 0,
        totalProcessingDelaySec: 0,
      },
      audioFallbackState: "active",
      measuredRttMs: 4,
      hostEncodeMs: 2.5,
    });

    expect(stats.videoWidth).toBe(1152);
    expect(stats.videoHeight).toBe(720);
    expect(stats.fps).toBe(60);
    expect(stats.videoBitrateKbps).toBe(6000);
    expect(stats.videoCodec).toBe("VP9");
    expect(stats.audioBitrateKbps).toBe(128);
    expect(stats.audioCodec).toBe("opus");
    expect(stats.audioChannels).toBe(2);
    expect(stats.audioSampleRate).toBe(48000);
    expect(stats.audioLevel).toBeCloseTo(0.42);
    expect(stats.rttMs).toBe(4);
    expect(stats.jitterMs).toBe(4);
    expect(stats.jitterBufferMs).toBe(8);
    expect(stats.decodeMs).toBe(2);
    expect(stats.hostEncodeMs).toBe(2.5);
    expect(stats.streamLatencyMs).toBe(14.5);
    expect(stats.connectionRoute).toBe("lan_direct");
    expect(stats.candidatePair).toBe("host ↔ host (UDP)");
  });

  it("classifies LAN direct, P2P hole-punching, and TURN relay routes accurately", async () => {
    expect(classifyConnectionRoute("host", "host")).toBe("lan_direct");
    expect(classifyConnectionRoute("host", "prflx")).toBe("p2p_direct");
    expect(classifyConnectionRoute("srflx", "srflx")).toBe("p2p_direct");
    expect(classifyConnectionRoute("relay", "srflx")).toBe("relay");
    expect(classifyConnectionRoute("host", "relay")).toBe("relay");
    expect(classifyConnectionRoute(null, null)).toBeNull();

    const relayEntries: Array<[string, Record<string, unknown>]> = [
      ["t1", { type: "transport", selectedCandidatePairId: "cp1" }],
      ["cp1", { type: "candidate-pair", localCandidateId: "lc1", remoteCandidateId: "rc1", currentRoundTripTime: 0.024 }],
      ["lc1", { type: "local-candidate", candidateType: "relay", protocol: "udp", relayProtocol: "tls" }],
      ["rc1", { type: "remote-candidate", candidateType: "srflx", protocol: "udp" }],
    ];
    const fakePc = { getStats: async () => new Map(relayEntries) } as unknown as RTCPeerConnection;
    const { stats } = await collectPeerStreamStats(fakePc, {
      id: "guest",
      direction: "inbound",
      label: "接收画面",
      previous: null,
      audioFallbackState: "active",
      measuredRttMs: null,
    });
    expect(stats.connectionRoute).toBe("relay");
    expect(stats.candidatePair).toBe("relay/TLS ↔ srflx (UDP)");
  });

  it("reconciles LAN host-prflx races and asymmetric TURN relays consistently across Host and Guest", async () => {
    expect(isPrivateOrLocalAddress("192.168.1.25")).toBe(true);
    expect(isPrivateOrLocalAddress("127.0.0.1")).toBe(true);
    expect(isPrivateOrLocalAddress("::ffff:10.0.0.5")).toBe(true);
    expect(isPrivateOrLocalAddress("abc.local")).toBe(true);
    expect(isPrivateOrLocalAddress("203.0.113.10")).toBe(false);

    // Private prflx address is classified directly as LAN; public prflx stays P2P.
    expect(classifyConnectionRoute("host", "prflx", "", "192.168.1.25")).toBe("lan_direct");
    expect(classifyConnectionRoute("host", "prflx", "", "203.0.113.10")).toBe("p2p_direct");

    // Host sees host <-> prflx (redacted IP), Guest sees host <-> host (lan_direct) -> both reconcile to lan_direct!
    const hostPrflx = { localType: "host", remoteType: "prflx", route: "p2p_direct" as const };
    const guestHost = { localType: "host", remoteType: "host", route: "lan_direct" as const };
    expect(reconcileConnectionRoute(hostPrflx, guestHost)).toBe("lan_direct");
    expect(reconcileConnectionRoute(guestHost, hostPrflx)).toBe("lan_direct");

    // Asymmetric TURN: one side uses relay, the other sees srflx <-> prflx -> both reconcile to relay!
    const relaySide = { localType: "relay", remoteType: "srflx", route: "relay" as const };
    const peerSide = { localType: "srflx", remoteType: "prflx", route: "p2p_direct" as const };
    expect(reconcileConnectionRoute(peerSide, relaySide)).toBe("relay");
    expect(reconcileConnectionRoute(relaySide, peerSide)).toBe("relay");

    // True WAN hole-punching with srflx never downgrades to lan_direct.
    expect(reconcileConnectionRoute({ localType: "srflx", remoteType: "prflx", route: "p2p_direct" }, guestHost)).toBe("p2p_direct");

    // End-to-end collectPeerStreamStats with peerRouteHint reconciles redacted host <-> prflx to lan_direct.
    const prflxEntries: Array<[string, Record<string, unknown>]> = [
      ["t1", { type: "transport", selectedCandidatePairId: "cp1" }],
      ["cp1", { type: "candidate-pair", localCandidateId: "lc1", remoteCandidateId: "rc1", currentRoundTripTime: 0.001 }],
      ["lc1", { type: "local-candidate", candidateType: "host", address: "", protocol: "udp" }],
      ["rc1", { type: "remote-candidate", candidateType: "prflx", address: "", protocol: "udp" }],
    ];
    const fakePc = { getStats: async () => new Map(prflxEntries) } as unknown as RTCPeerConnection;
    const { stats } = await collectPeerStreamStats(fakePc, {
      id: "guest",
      direction: "outbound",
      label: "2P",
      previous: null,
      audioFallbackState: "active",
      measuredRttMs: 1,
      peerRouteHint: guestHost,
    });
    expect(stats.connectionRoute).toBe("lan_direct");
    expect(stats.candidatePair).toBe("host ↔ prflx (UDP)");
  });

  it("keeps pixelated streams unscaled with maintain-resolution even on low preset", () => {
    expect(resolveVideoEncodingTarget("low", "player", 1280, 720, 8_000_000, true)).toEqual({
      maxBitrate: 4_000_000,
      scaleResolutionDownBy: 1,
      degradationPreference: "maintain-resolution",
    });
    expect(resolveVideoEncodingTarget("low", "player", 512, 448, 8_000_000, true)).toEqual({
      maxBitrate: 1_500_000,
      scaleResolutionDownBy: 1,
      degradationPreference: "maintain-resolution",
    });
    expect(resolveVideoEncodingTarget("low", "player", 1280, 720, 8_000_000, false)).toEqual({
      maxBitrate: 4_000_000,
      scaleResolutionDownBy: resolveEvenScaleDown(1280, 720, 1.5),
      degradationPreference: "maintain-framerate",
    });
  });
});

describe("outbound encoder drop detection", () => {
  it("samples media-source video FPS alongside outbound-rtp framesEncoded FPS to surface silent encoder drops", async () => {
    expect(computeEncoderDropFps(60, 60)).toBe(0);
    expect(computeEncoderDropFps(60, 59.3)).toBe(0); // 1-frame in-flight jitter is ignored
    expect(computeEncoderDropFps(2, 0)).toBe(0); // paused/static low-fps source is ignored
    expect(computeEncoderDropFps(60, 28)).toBe(32);
    expect(computeEncoderDropFps(null, 60)).toBeNull();

    // Sample 1 (t=1000ms): establishes baseline counters and uses instantaneous framesPerSecond fallback.
    const sample1: Array<[string, Record<string, unknown>]> = [
      ["ms1", { type: "media-source", kind: "video", timestamp: 1000, frames: 120, framesPerSecond: 60 }],
      ["out1", {
        type: "outbound-rtp", kind: "video", mediaSourceId: "ms1", timestamp: 1000,
        bytesSent: 500_000, framesEncoded: 120, totalEncodeTime: 0.36,
        framesPerSecond: 60, frameWidth: 448, frameHeight: 768,
        qualityLimitationReason: "none", codecId: "cv",
      }],
      ["cv", { type: "codec", mimeType: "video/VP9" }],
    ];
    const pc1 = { getStats: async () => new Map(sample1) } as unknown as RTCPeerConnection;
    const first = await collectPeerStreamStats(pc1, {
      id: "guest-1",
      direction: "outbound",
      label: "2P",
      previous: null,
      audioFallbackState: "active",
      measuredRttMs: 2,
      nativeEmuFps: 60,
    });
    expect(first.stats.videoSourceFps).toBe(60);
    expect(first.stats.videoEncodedFps).toBe(60);
    expect(first.stats.encoderDropFps).toBe(0);

    // Sample 2 (t=2500ms, delta=1.5s): media-source delivered 90 frames (60 fps),
    // but encoder only encoded 45 frames (30 fps) while qualityLimitationReason stayed "none"!
    const sample2: Array<[string, Record<string, unknown>]> = [
      ["ms1", { type: "media-source", kind: "video", timestamp: 2500, frames: 210, framesPerSecond: 60 }],
      ["out1", {
        type: "outbound-rtp", kind: "video", mediaSourceId: "ms1", timestamp: 2500,
        bytesSent: 800_000, framesEncoded: 165, totalEncodeTime: 0.54,
        framesPerSecond: 30, frameWidth: 448, frameHeight: 768,
        qualityLimitationReason: "none", codecId: "cv",
      }],
      ["cv", { type: "codec", mimeType: "video/VP9" }],
    ];
    const pc2 = { getStats: async () => new Map(sample2) } as unknown as RTCPeerConnection;
    const second = await collectPeerStreamStats(pc2, {
      id: "guest-1",
      direction: "outbound",
      label: "2P",
      previous: first.snapshot,
      audioFallbackState: "active",
      measuredRttMs: 2,
      nativeEmuFps: 60,
    });
    expect(second.stats.videoSourceFps).toBe(60);
    expect(second.stats.videoEncodedFps).toBe(30);
    expect(second.stats.encoderDropFps).toBe(30);
    expect(second.stats.qualityLimitation).toBe("none");

    // Sample 3 (t=4000ms, delta=1.5s): healthy 60fps steady state with 1 in-flight frame (90 source, 89 encoded -> 60 vs 59.3).
    const sample3: Array<[string, Record<string, unknown>]> = [
      ["ms1", { type: "media-source", kind: "video", timestamp: 4000, frames: 300, framesPerSecond: 60 }],
      ["out1", {
        type: "outbound-rtp", kind: "video", mediaSourceId: "ms1", timestamp: 4000,
        bytesSent: 1_250_000, framesEncoded: 254, totalEncodeTime: 0.807,
        framesPerSecond: 60, frameWidth: 448, frameHeight: 768,
        qualityLimitationReason: "none", codecId: "cv",
      }],
      ["cv", { type: "codec", mimeType: "video/VP9" }],
    ];
    const pc3 = { getStats: async () => new Map(sample3) } as unknown as RTCPeerConnection;
    const third = await collectPeerStreamStats(pc3, {
      id: "guest-1",
      direction: "outbound",
      label: "2P",
      previous: second.snapshot,
      audioFallbackState: "active",
      measuredRttMs: 2,
      nativeEmuFps: 60,
    });
    expect(third.stats.videoSourceFps).toBe(60);
    expect(third.stats.videoEncodedFps).toBe(59.3);
    expect(third.stats.encoderDropFps).toBe(0);
  });

  it("avoids false encoder drop warnings on startup ramp-up, missing initial RTP, and non-finite inputs", async () => {
    expect(computeEncoderDropFps(Number.NaN, 30)).toBeNull();
    expect(computeEncoderDropFps(60, Number.NaN)).toBeNull();
    expect(computeEncoderDropFps(Number.POSITIVE_INFINITY, 30)).toBeNull();
    expect(computeEncoderDropFps(60, -5)).toBeNull();

    // Case 1: Startup Poll 1 (t=200ms, real Chromium ramp-up): media-source already at 60fps while encoder has only 5 frames.
    const startupPc = {
      getStats: async () => new Map<string, Record<string, unknown>>([
        ["ms1", { type: "media-source", kind: "video", timestamp: 1798141487214, frames: 12, framesPerSecond: 62.2 }],
        ["out1", {
          type: "outbound-rtp", kind: "video", mediaSourceId: "ms1", timestamp: 1798141487214,
          bytesSent: 9436, framesEncoded: 5, framesPerSecond: 42, qualityLimitationReason: "none",
        }],
      ]),
    } as unknown as RTCPeerConnection;
    const startup = await collectPeerStreamStats(startupPc, {
      id: "guest-startup",
      direction: "outbound",
      label: "2P",
      previous: null,
      audioFallbackState: "active",
      measuredRttMs: 2,
    });
    expect(startup.stats.videoSourceFps).toBe(62.2);
    expect(startup.stats.videoEncodedFps).toBe(42);
    expect(startup.stats.encoderDropFps).toBeNull();

    // Case 2: Poll 1 had media-source only (ICE still connecting, no outbound-rtp yet),
    // Poll 2 outbound-rtp appears with Unix epoch timestamp -> no clock-domain 0 kbps bug or mismatched-window drop!
    const preIcePc = {
      getStats: async () => new Map<string, Record<string, unknown>>([
        ["ms1", { type: "media-source", kind: "video", timestamp: 1798141487000, frames: 120, framesPerSecond: 60 }],
      ]),
    } as unknown as RTCPeerConnection;
    const preIce = await collectPeerStreamStats(preIcePc, {
      id: "guest-ice",
      direction: "outbound",
      label: "2P",
      previous: null,
      audioFallbackState: "active",
      measuredRttMs: null,
    });
    const firstRtpPc = {
      getStats: async () => new Map<string, Record<string, unknown>>([
        ["ms1", { type: "media-source", kind: "video", timestamp: 1798141488500, frames: 210, framesPerSecond: 60 }],
        ["out1", {
          type: "outbound-rtp", kind: "video", mediaSourceId: "ms1", timestamp: 1798141488500,
          bytesSent: 300_000, framesEncoded: 60, framesPerSecond: 40, qualityLimitationReason: "none",
        }],
      ]),
    } as unknown as RTCPeerConnection;
    const firstRtp = await collectPeerStreamStats(firstRtpPc, {
      id: "guest-ice",
      direction: "outbound",
      label: "2P",
      previous: preIce.snapshot,
      audioFallbackState: "active",
      measuredRttMs: 2,
    });
    expect(firstRtp.stats.videoBitrateKbps).toBeNull();
    expect(firstRtp.stats.encoderDropFps).toBeNull();

    // Case 3: Encoder starts mid-interval (framesEncoded 0 -> 75 while ICE took 250ms): must not charge ICE latency as drops.
    const zeroEncodedPc = {
      getStats: async () => new Map<string, Record<string, unknown>>([
        ["ms1", { type: "media-source", kind: "video", timestamp: 1798141487000, frames: 0, framesPerSecond: 0 }],
        ["out1", {
          type: "outbound-rtp", kind: "video", mediaSourceId: "ms1", timestamp: 1798141487000,
          bytesSent: 0, framesEncoded: 0, qualityLimitationReason: "none",
        }],
      ]),
    } as unknown as RTCPeerConnection;
    const zeroSnap = await collectPeerStreamStats(zeroEncodedPc, {
      id: "guest-mid",
      direction: "outbound",
      label: "2P",
      previous: null,
      audioFallbackState: "active",
      measuredRttMs: null,
    });
    const midStartPc = {
      getStats: async () => new Map<string, Record<string, unknown>>([
        ["ms1", { type: "media-source", kind: "video", timestamp: 1798141488500, frames: 90, framesPerSecond: 60 }],
        ["out1", {
          type: "outbound-rtp", kind: "video", mediaSourceId: "ms1", timestamp: 1798141488500,
          bytesSent: 400_000, framesEncoded: 75, framesPerSecond: 58, qualityLimitationReason: "none",
        }],
      ]),
    } as unknown as RTCPeerConnection;
    const midStart = await collectPeerStreamStats(midStartPc, {
      id: "guest-mid",
      direction: "outbound",
      label: "2P",
      previous: zeroSnap.snapshot,
      audioFallbackState: "active",
      measuredRttMs: 2,
    });
    expect(midStart.stats.encoderDropFps).toBeNull();

    // Case 4: Browser without cumulative media-source.frames (only framesPerSecond) still detects
    // silent drops once warmed up (>= 30 encoded frames), using matched instantaneous windows.
    const instantOnlyPc = {
      getStats: async () => new Map<string, Record<string, unknown>>([
        ["ms1", { type: "media-source", kind: "video", timestamp: 1798141490000, framesPerSecond: 60 }],
        ["out1", {
          type: "outbound-rtp", kind: "video", mediaSourceId: "ms1", timestamp: 1798141490000,
          bytesSent: 900_000, framesEncoded: 180, framesPerSecond: 32, qualityLimitationReason: "none",
        }],
      ]),
    } as unknown as RTCPeerConnection;
    const instantOnly = await collectPeerStreamStats(instantOnlyPc, {
      id: "guest-inst",
      direction: "outbound",
      label: "2P",
      previous: {
        timestampMs: 1798141488500,
        videoRtpTimestampMs: 1798141488500,
        audioRtpTimestampMs: null,
        videoBytes: 600_000,
        audioBytes: 0,
        framesEncoded: 132,
        encodedFrames: 132,
        totalEncodeTimeSec: 0.4,
        framesDecoded: 0,
        totalDecodeTimeSec: 0,
        jitterBufferDelaySec: 0,
        jitterBufferEmittedCount: 0,
        totalProcessingDelaySec: 0,
        sourceTimestampMs: 1798141488500,
        sourceFrames: null,
      },
      audioFallbackState: "active",
      measuredRttMs: 2,
    });
    expect(instantOnly.stats.videoSourceFps).toBe(60);
    expect(instantOnly.stats.videoEncodedFps).toBe(32);
    expect(instantOnly.stats.encoderDropFps).toBe(28);
  });
});
