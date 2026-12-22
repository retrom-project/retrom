import { describe, expect, it } from "vitest";
import { collectPeerStreamStats, tuneSessionSdp } from "./webrtc-stats";

describe("tuneSessionSdp", () => {
  it("injects high start/min/max bitrate for video codecs and stereo high-bitrate for Opus", () => {
    const sample = [
      "v=0",
      "m=video 9 UDP/TLS/RTP/SAVPF 96 98",
      "a=rtpmap:96 VP8/90000",
      "a=rtpmap:98 VP9/90000",
      "a=fmtp:98 profile-id=0",
      "m=audio 9 UDP/TLS/RTP/SAVPF 111",
      "a=rtpmap:111 opus/48000/2",
      "a=fmtp:111 minptime=10;useinbandfec=1",
    ].join("\r\n");

    const tuned = tuneSessionSdp(sample, 10000, 25000);
    expect(tuned).toContain("a=fmtp:96 x-google-min-bitrate=1000;x-google-start-bitrate=6000;x-google-max-bitrate=25000");
    expect(tuned).toContain("a=fmtp:98 profile-id=0;x-google-min-bitrate=1000;x-google-start-bitrate=6000;x-google-max-bitrate=25000");
    expect(tuned).toContain("a=fmtp:111 minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1;maxaveragebitrate=128000");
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
    expect(stats.candidatePair).toBe("host ↔ host (UDP)");
  });
});
