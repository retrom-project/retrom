import { describe, expect, it, vi } from "vitest";
import {
  classifyConnectionRoute,
  collectPeerStreamStats,
  describeCodecFallback,
  extractSdpVideoCodecs,
  getSupportedVideoCodecs,
  preferSharpVideoCodecs,
  resolveEvenScaleDown,
  tuneSessionSdp,
} from "./webrtc-stats";

describe("tuneSessionSdp", () => {
  it("injects high start/max bitrate without a forced min-bitrate floor and configures stereo Opus", () => {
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

    const tuned = tuneSessionSdp(sample, 10000, 25000);
    expect(tuned).toContain("a=fmtp:96 x-google-start-bitrate=6000;x-google-max-bitrate=25000");
    expect(tuned).toContain("a=fmtp:98 profile-id=0;x-google-start-bitrate=6000;x-google-max-bitrate=25000");
    expect(tuned).toContain("a=fmtp:100 profile-id=1;x-google-start-bitrate=6000;x-google-max-bitrate=25000");
    expect(tuned).toContain("a=fmtp:102 x-google-start-bitrate=6000;x-google-max-bitrate=25000");
    expect(tuned).not.toContain("x-google-min-bitrate");
    expect(tuned).toContain("a=fmtp:111 minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1;maxaveragebitrate=128000");
  });
});

describe("preferSharpVideoCodecs", () => {
  it("prioritizes VP9 first under auto with Constrained Baseline H.264 fallback", () => {
    const origSender = globalThis.RTCRtpSender;
    const setCodecPreferences = vi.fn();
    globalThis.RTCRtpSender = {
      getCapabilities: () => ({
        codecs: [
          { mimeType: "video/VP8", clockRate: 90000 },
          { mimeType: "video/H264", clockRate: 90000, sdpFmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f" },
          { mimeType: "video/H264", clockRate: 90000, sdpFmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f" },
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
        "video/H264:level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
        "video/VP8:",
        "video/H264:level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f",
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
});
