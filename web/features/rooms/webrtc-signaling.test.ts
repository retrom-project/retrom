import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Schema } from "@/lib/api/types";
import { RoomGuestWebRTCManager } from "./webrtc-guest";
import { RoomHostWebRTCManager } from "./webrtc-host";
import { encodeRemoteInputPacket, INPUT_MSG_GAMEPAD, type RoomWSMessage } from "./protocol";

class FakePeerConnection extends EventTarget {
  iceConnectionState: RTCIceConnectionState = "new";
  connectionState: RTCPeerConnectionState = "new";
  addedCandidates: RTCIceCandidateInit[] = [];
  remoteDescription: RTCSessionDescriptionInit | null = null;
  localDescription: RTCSessionDescriptionInit | null = null;
  emitCandidateOnLocalDesc = true;
  delayRemoteDesc = false;
  resolveRemoteDesc: (() => void) | null = null;
  senders: Array<{
    track: MediaStreamTrack | null;
    params: RTCRtpSendParameters & { degradationPreference?: string };
    getParameters: () => RTCRtpSendParameters;
    setParameters: (p: RTCRtpSendParameters) => Promise<void>;
  }> = [];

  addTrack(track?: MediaStreamTrack) {
    const sender = {
      track: track ?? null,
      params: { encodings: [{}] } as RTCRtpSendParameters & { degradationPreference?: string },
      getParameters() { return this.params; },
      async setParameters(next: RTCRtpSendParameters) {
        this.params = { ...next, encodings: next.encodings.map((e) => ({ ...e })) };
      },
    };
    this.senders.push(sender);
    return sender as unknown as RTCRtpSender;
  }

  getSenders(): RTCRtpSender[] {
    return this.senders as unknown as RTCRtpSender[];
  }

  dataChannels: Record<string, EventTarget & { label: string; binaryType: BinaryType; readyState: RTCDataChannelState; sent: unknown[]; send: (data: unknown) => void; close: () => void }> = {};
  createDataChannel(label: string) {
    const sent: unknown[] = [];
    const ch = new EventTarget() as EventTarget & {
      label: string;
      binaryType: BinaryType;
      readyState: RTCDataChannelState;
      sent: unknown[];
      send: (data: unknown) => void;
      close: () => void;
    };
    ch.label = label;
    ch.binaryType = "arraybuffer";
    ch.readyState = "open";
    ch.sent = sent;
    ch.send = (data: unknown) => { sent.push(data); };
    ch.close = () => { ch.readyState = "closed"; };
    this.dataChannels[label] = ch;
    return ch as unknown as RTCDataChannel;
  }

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: "offer", sdp: "v=0-offer" };
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return { type: "answer", sdp: "v=0-answer" };
  }

  async setLocalDescription(desc: RTCSessionDescriptionInit) {
    this.localDescription = desc;
    if (this.emitCandidateOnLocalDesc) {
      const event = new Event("icecandidate") as RTCPeerConnectionIceEvent;
      Object.defineProperty(event, "candidate", {
        value: { toJSON: () => ({ candidate: "candidate:1 1 UDP 1234 127.0.0.1 50000 typ host" }) },
      });
      this.dispatchEvent(event);
    }
  }

  async setRemoteDescription(desc: RTCSessionDescriptionInit) {
    if (this.delayRemoteDesc) {
      await new Promise<void>((resolve) => {
        this.resolveRemoteDesc = resolve;
      });
    }
    this.remoteDescription = desc;
  }

  async addIceCandidate(candidate: RTCIceCandidateInit) {
    if (!this.remoteDescription) {
      throw new Error("InvalidStateError: remoteDescription not set");
    }
    this.addedCandidates.push(candidate);
  }

  close() {
    this.iceConnectionState = "closed";
    this.connectionState = "closed";
  }
}

class FakeMediaStream {
  private readonly tracks: MediaStreamTrack[];
  constructor(tracks: MediaStreamTrack[] = []) {
    this.tracks = tracks;
  }
  getTracks() { return this.tracks; }
  addTrack(track: MediaStreamTrack) { this.tracks.push(track); }
}

function installFakeWebRTCGlobals() {
  const createdPCs: FakePeerConnection[] = [];
  const origRTCPeerConnection = globalThis.RTCPeerConnection;
  const origMediaStream = globalThis.MediaStream;

  beforeEach(() => {
    createdPCs.length = 0;
    globalThis.RTCPeerConnection = class extends FakePeerConnection {
      constructor() {
        super();
        createdPCs.push(this);
      }
    } as unknown as typeof RTCPeerConnection;
    globalThis.MediaStream = FakeMediaStream as unknown as typeof MediaStream;
  });

  afterEach(() => {
    globalThis.RTCPeerConnection = origRTCPeerConnection;
    globalThis.MediaStream = origMediaStream;
    vi.restoreAllMocks();
  });

  return createdPCs;
}

describe("WebRTC room signaling race guards", () => {
  const createdPCs = installFakeWebRTCGlobals();

  it("buffers early guest ICE candidates arriving before rtc_offer and keeps session across ensureConnected", async () => {
    const sent: RoomWSMessage[] = [];
    const guest = new RoomGuestWebRTCManager(
      (msg) => { sent.push(msg); return true; },
      async () => null,
      { onStream: () => undefined, onState: () => undefined, onRtt: () => undefined },
    );

    guest.ensureConnected();
    // Repeated room_updated calls while waiting for offer must NOT restart negotiation
    guest.ensureConnected();
    guest.ensureConnected();
    expect(sent.filter((m) => m.type === "peer_ready")).toHaveLength(1);
    const sessionId = sent[0].peerSessionId!;

    // Host ICE arrives BEFORE rtc_offer (this.pc is still null!)
    await guest.handleSignal({
      type: "rtc_ice",
      fromUserId: "host-1",
      peerSessionId: sessionId,
      payload: { candidate: "candidate:early-host" },
    });

    // Now rtc_offer arrives
    await guest.handleSignal({
      type: "rtc_offer",
      fromUserId: "host-1",
      peerSessionId: sessionId,
      payload: { type: "offer", sdp: "v=0-offer" },
    });

    expect(createdPCs).toHaveLength(1);
    expect(createdPCs[0].addedCandidates).toEqual([{ candidate: "candidate:early-host" }]);

    // Outgoing rtc_answer must be sent before Guest's own rtc_ice
    const answerIdx = sent.findIndex((m) => m.type === "rtc_answer");
    const iceIdx = sent.findIndex((m) => m.type === "rtc_ice");
    expect(answerIdx).toBeGreaterThan(-1);
    expect(iceIdx).toBeGreaterThan(answerIdx);

    guest.dispose();
  });

  it("sends rtc_offer before host rtc_ice and buffers early guest rtc_ice before rtc_answer", async () => {
    const sent: RoomWSMessage[] = [];
    const host = new RoomHostWebRTCManager(
      { stream: new FakeMediaStream() as unknown as MediaStream, stop: () => undefined },
      null,
      (msg) => { sent.push(msg); return true; },
    );

    await host.handleSignal({
      type: "peer_connect_request",
      targetUserId: "guest-1",
      peerSessionId: "sess-1",
      role: "player",
    });

    // Offer must precede outgoing ICE even though setLocalDescription fired icecandidate synchronously
    expect(sent.map((m) => m.type)).toEqual(["rtc_offer", "rtc_ice"]);

    // Early Guest ICE arrives before rtc_answer
    await host.handleSignal({
      type: "rtc_ice",
      fromUserId: "guest-1",
      peerSessionId: "sess-1",
      payload: { candidate: "candidate:early-guest" },
    });
    expect(createdPCs[0].addedCandidates).toHaveLength(0);

    // Answer arrives -> queued ICE must flush cleanly
    await host.handleSignal({
      type: "rtc_answer",
      fromUserId: "guest-1",
      peerSessionId: "sess-1",
      payload: { type: "answer", sdp: "v=0-answer" },
    });
    expect(createdPCs[0].addedCandidates).toEqual([{ candidate: "candidate:early-guest" }]);

    host.dispose();
  });

  it("renegotiates each existing peer once on codec preference change without looping or guest retry", async () => {
    const hostSent: RoomWSMessage[] = [];
    const guestSent: RoomWSMessage[] = [];
    const guestStates: string[] = [];

    const host = new RoomHostWebRTCManager(
      { stream: new FakeMediaStream() as unknown as MediaStream, stop: () => undefined },
      null,
      (msg) => { hostSent.push(msg); return true; },
    );
    const guest = new RoomGuestWebRTCManager(
      (msg) => { guestSent.push(msg); return true; },
      async () => null,
      { onStream: () => undefined, onState: (s) => guestStates.push(s), onRtt: () => undefined },
    );

    guest.ensureConnected();
    const sessionId = guestSent[0].peerSessionId!;

    await host.handleSignal({
      type: "peer_connect_request",
      targetUserId: "guest-1",
      peerSessionId: sessionId,
      role: "player",
    });
    const firstOffer = hostSent.find((m) => m.type === "rtc_offer")!;
    await guest.handleSignal({ ...firstOffer, fromUserId: "host-1" });
    const firstAnswer = guestSent.find((m) => m.type === "rtc_answer")!;
    await host.handleSignal({ ...firstAnswer, fromUserId: "guest-1" });

    expect(createdPCs).toHaveLength(2);
    const oldGuestPc = createdPCs[1];

    // Switch codec preference -> must reconnect the existing peer exactly once (not infinite loop!)
    host.setCodecPreference("vp9");
    await Promise.resolve();
    await Promise.resolve();

    const offers = hostSent.filter((m) => m.type === "rtc_offer");
    expect(offers).toHaveLength(2);
    expect(createdPCs).toHaveLength(3);

    // Guest accepts replacement offer cleanly; closing oldGuestPc must not trigger reconnecting state
    guestStates.length = 0;
    await guest.handleSignal({ ...offers[1], fromUserId: "host-1" });
    oldGuestPc.dispatchEvent(new Event("iceconnectionstatechange"));
    oldGuestPc.dispatchEvent(new Event("connectionstatechange"));

    expect(createdPCs).toHaveLength(4);
    expect(guestSent.filter((m) => m.type === "rtc_answer")).toHaveLength(2);
    expect(guestStates).not.toContain("reconnecting");

    host.dispose();
    guest.dispose();
  });

  it("keeps contentHint cleared while preserving maintain-resolution for pixelated streams and maintain-framerate for smooth low preset", async () => {
    const videoTrack = { kind: "video", contentHint: "detail" } as unknown as MediaStreamTrack;
    const host = new RoomHostWebRTCManager(
      { stream: new FakeMediaStream([videoTrack]) as unknown as MediaStream, stop: () => undefined },
      null,
      () => true,
    );

    await host.handleSignal({
      type: "peer_connect_request",
      targetUserId: "guest-1",
      peerSessionId: "sess-preset",
      role: "player",
    });
    await Promise.resolve();

    const sender = createdPCs[0].senders[0];
    expect((videoTrack as MediaStreamTrack & { contentHint: string }).contentHint).toBe("");
    expect(sender.params.degradationPreference).toBe("maintain-resolution");
    expect(sender.params.encodings[0].maxBitrate).toBe(10_000_000);
    expect(sender.params.encodings[0].scaleResolutionDownBy).toBe(1);
    expect(sender.params.encodings[0].maxFramerate).toBeUndefined();

    // Pixelated low preset keeps maintain-resolution and scale=1 to protect sharp pixel grids.
    host.setBitratePreset("low");
    await vi.waitFor(() => {
      expect(sender.params.encodings[0].maxBitrate).toBe(4_000_000);
    });
    expect(sender.params.degradationPreference).toBe("maintain-resolution");
    expect(sender.params.encodings[0].scaleResolutionDownBy).toBe(1);

    // Non-pixelated (smooth/3D) low preset uses maintain-framerate + 1.5x downscale and keeps contentHint cleared.
    host.setVideoPixelated(false);
    await vi.waitFor(() => {
      expect(sender.params.degradationPreference).toBe("maintain-framerate");
    });
    expect((videoTrack as MediaStreamTrack & { contentHint: string }).contentHint).toBe("");
    expect(sender.params.encodings[0].maxBitrate).toBe(4_000_000);
    expect(sender.params.encodings[0].scaleResolutionDownBy).toBe(1.5);
    expect(sender.params.encodings[0].maxFramerate).toBeUndefined();

    host.setBitratePreset("high");
    await vi.waitFor(() => {
      expect(sender.params.encodings[0].maxBitrate).toBe(20_000_000);
    });
    expect(sender.params.degradationPreference).toBe("maintain-resolution");
    expect(sender.params.encodings[0].scaleResolutionDownBy).toBe(1);

    host.dispose();
  });

  it("resets sequence tracking and releases old port when a 2P guest receives 1P handoff", async () => {
    const setPortGamepadState = vi.fn();
    const releasePort = vi.fn();
    const releaseAll = vi.fn();
    const host = new RoomHostWebRTCManager(
      { stream: new FakeMediaStream() as unknown as MediaStream, stop: () => undefined },
      { setPortGamepadState, releasePort, releaseAll },
      () => true,
    );

    const makeRoom = (p1HandoffUserId: string | null) => ({
      id: "room-1",
      hostUserId: "host-1",
      seats: {
        ports: [
          { port: 0, userId: "host-1", displayName: "Host", assignedAtMs: 1, online: true, reconnecting: false },
          { port: 1, userId: "guest-1", displayName: "Guest", assignedAtMs: 2, online: true, reconnecting: false },
        ],
        p1HandoffUserId,
      },
      members: [],
    }) as unknown as Schema<"Room">;

    host.updateRoom(makeRoom(null));
    await host.handleSignal({
      type: "peer_connect_request",
      targetUserId: "guest-1",
      peerSessionId: "sess-handoff",
      role: "player",
    });

    const inputChannel = createdPCs[0].dataChannels.input;
    const sendPacket = (seq: number, buttonsMask: number) => {
      const data = encodeRemoteInputPacket(INPUT_MSG_GAMEPAD, seq, { buttonsMask, axes: [0, 0, 0, 0] }, 1000);
      inputChannel.dispatchEvent(new MessageEvent("message", { data }));
    };

    // Guest plays on 2P for a while -> seq climbs to 500
    sendPacket(500, 1);
    expect(setPortGamepadState).toHaveBeenLastCalledWith(1, { buttonsMask: 1, axes: [0, 0, 0, 0] });

    // Host hands off 1P to guest-1 -> port 1 released, lastSeq reset, immediate low/high seq reaches port 0
    host.updateRoom(makeRoom("guest-1"));
    expect(releasePort).toHaveBeenCalledWith(1);

    sendPacket(1, 2);
    expect(setPortGamepadState).toHaveBeenLastCalledWith(0, { buttonsMask: 2, axes: [0, 0, 0, 0] });
    sendPacket(501, 4);
    expect(setPortGamepadState).toHaveBeenLastCalledWith(0, { buttonsMask: 4, axes: [0, 0, 0, 0] });

    host.dispose();
  });

  it("syncs pixelated video style (with displayAspect and chromaAligned2x) and keeps <=480p streams unscaled on low preset", async () => {
    const videoTrack = {
      kind: "video",
      getSettings: () => ({ width: 512, height: 448 }),
    } as unknown as MediaStreamTrack;
    const host = new RoomHostWebRTCManager(
      {
        stream: new FakeMediaStream([videoTrack]) as unknown as MediaStream,
        getVideoMetadata: () => ({ displayAspect: 4 / 3, chromaAligned2x: true }),
        stop: () => undefined,
      },
      null,
      () => true,
    );
    host.setVideoPixelated(true);
    await host.handleSignal({
      type: "peer_connect_request",
      targetUserId: "guest-1",
      peerSessionId: "sess-pixel",
      role: "player",
    });
    await Promise.resolve();

    // Low preset must not shrink an already 480p stream below 480p.
    host.setBitratePreset("low");
    await Promise.resolve();
    expect(createdPCs[0].senders[0].params.encodings[0].scaleResolutionDownBy).toBe(1);

    const controlChannel = createdPCs[0].dataChannels.control;
    controlChannel.dispatchEvent(new Event("open"));
    expect(JSON.parse(String(controlChannel.sent[controlChannel.sent.length - 1]))).toEqual({
      type: "video_style",
      pixelated: true,
      displayAspect: 4 / 3,
      chromaAligned2x: true,
    });

    host.setVideoPixelated(false);
    expect(JSON.parse(String(controlChannel.sent[controlChannel.sent.length - 1]))).toEqual({
      type: "video_style",
      pixelated: false,
      displayAspect: 4 / 3,
      chromaAligned2x: true,
    });

    // Guest receives full RoomVideoStyle via control channel.
    const guestStyles: Array<{ pixelated: boolean; displayAspect?: number | null; chromaAligned2x?: boolean | null }> = [];
    const guestSent: RoomWSMessage[] = [];
    const guest = new RoomGuestWebRTCManager(
      (msg) => { guestSent.push(msg); return true; },
      async () => null,
      {
        onStream: () => undefined,
        onState: () => undefined,
        onRtt: () => undefined,
        onVideoStyle: (style) => guestStyles.push(style),
      },
    );
    guest.ensureConnected();
    const guestSession = guestSent.find((m) => m.type === "peer_ready")?.peerSessionId ?? "";
    await guest.handleSignal({
      type: "rtc_offer",
      fromUserId: "host-1",
      peerSessionId: guestSession,
      payload: { type: "offer", sdp: "v=0" },
    });
    const guestPc = createdPCs[1];
    const guestControl = guestPc.createDataChannel("control");
    guestPc.dispatchEvent(Object.assign(new Event("datachannel"), { channel: guestControl }));
    guestControl.dispatchEvent(new MessageEvent("message", {
      data: JSON.stringify({ type: "video_style", pixelated: true, displayAspect: 4 / 3, chromaAligned2x: true }),
    }));
    guestControl.dispatchEvent(new MessageEvent("message", {
      data: JSON.stringify({ type: "rtt_pong", t: 1, pixelated: false, displayAspect: null, chromaAligned2x: false }),
    }));
    expect(guestStyles).toEqual([
      { pixelated: true, displayAspect: 4 / 3, chromaAligned2x: true },
      { pixelated: false, displayAspect: null, chromaAligned2x: false },
    ]);

    guest.dispose();
    host.dispose();
  });
});

describe("WebRTC host bitrate scaling and resolution tracking", () => {
  const createdPCs = installFakeWebRTCGlobals();

  it("scales bitrate by resolution, tunes SDP start bitrate, sets L1T1, and tracks dynamic resolution changes", async () => {
    vi.useFakeTimers();
    try {
      let currentDims = { width: 640, height: 480 };
      const videoTrack = {
        kind: "video",
        getSettings: () => ({ ...currentDims }),
      } as unknown as MediaStreamTrack;
      const sent: RoomWSMessage[] = [];
      vi.spyOn(FakePeerConnection.prototype, "createOffer").mockImplementation(async () => ({
        type: "offer",
        sdp: [
          "v=0",
          "m=video 9 UDP/TLS/RTP/SAVPF 98",
          "a=rtpmap:98 VP9/90000",
          "a=fmtp:98 profile-id=0",
        ].join("\r\n"),
      }));

      const host = new RoomHostWebRTCManager(
        { stream: new FakeMediaStream([videoTrack]) as unknown as MediaStream, stop: () => undefined },
        null,
        (msg) => { sent.push(msg); return true; },
      );

      await host.handleSignal({
        type: "peer_connect_request",
        targetUserId: "guest-1",
        peerSessionId: "sess-res",
        role: "player",
      });
      await Promise.resolve();

      // 640x480 standard -> 3 Mbps maxBitrate, L1T1 scalabilityMode, SDP start=1500 max=25000.
      const offer = sent.find((m) => m.type === "rtc_offer")?.payload as RTCSessionDescriptionInit;
      expect(offer.sdp).toContain("x-google-start-bitrate=1500;x-google-max-bitrate=25000");

      const sender = createdPCs[0].senders[0];
      const setParamsSpy = vi.spyOn(sender, "setParameters");
      expect(sender.params.encodings[0].maxBitrate).toBe(3_000_000);
      expect((sender.params.encodings[0] as { scalabilityMode?: string }).scalabilityMode).toBe("L1T1");

      // Preset switches at 640x480: low=1.5M, high=6M, standard=3M.
      host.setBitratePreset("low");
      await vi.advanceTimersByTimeAsync(0);
      expect(sender.params.encodings[0].maxBitrate).toBe(1_500_000);
      expect(sender.params.encodings[0].scaleResolutionDownBy).toBe(1);

      host.setBitratePreset("high");
      await vi.advanceTimersByTimeAsync(0);
      expect(sender.params.encodings[0].maxBitrate).toBe(6_000_000);

      host.setBitratePreset("standard");
      await vi.advanceTimersByTimeAsync(0);
      expect(sender.params.encodings[0].maxBitrate).toBe(3_000_000);

      // Same-tier minor resize (640x480 -> 640x448): watchdog must not trigger redundant setParameters.
      setParamsSpy.mockClear();
      currentDims = { width: 640, height: 448 };
      await vi.advanceTimersByTimeAsync(600);
      expect(setParamsSpy).not.toHaveBeenCalled();

      // Cross-tier resize to 960x720: watchdog automatically raises maxBitrate to 6 Mbps.
      currentDims = { width: 960, height: 720 };
      await vi.advanceTimersByTimeAsync(600);
      expect(setParamsSpy).toHaveBeenCalledTimes(1);
      expect(sender.params.encodings[0].maxBitrate).toBe(6_000_000);

      // Cross-tier resize to 1280x720: watchdog automatically raises maxBitrate to 10 Mbps.
      currentDims = { width: 1280, height: 720 };
      await vi.advanceTimersByTimeAsync(600);
      expect(sender.params.encodings[0].maxBitrate).toBe(10_000_000);

      // Dropping back to 640x480: watchdog scales back down to 3 Mbps.
      currentDims = { width: 640, height: 480 };
      await vi.advanceTimersByTimeAsync(600);
      expect(sender.params.encodings[0].maxBitrate).toBe(3_000_000);

      // Answer SDP is also tuned with the resolution-scaled start bitrate and full ceiling.
      await host.handleSignal({
        type: "rtc_answer",
        fromUserId: "guest-1",
        peerSessionId: "sess-res",
        payload: {
          type: "answer",
          sdp: [
            "v=0",
            "m=video 9 UDP/TLS/RTP/SAVPF 98",
            "a=rtpmap:98 VP9/90000",
            "a=fmtp:98 profile-id=0",
          ].join("\r\n"),
        },
      });
      expect(createdPCs[0].remoteDescription?.sdp).toContain(
        "x-google-start-bitrate=1500;x-google-max-bitrate=25000",
      );

      host.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("serializes overlapping bitrate updates so concurrent setParameters calls never race or strip L1T1", async () => {
    const videoTrack = {
      kind: "video",
      getSettings: () => ({ width: 640, height: 480 }),
    } as unknown as MediaStreamTrack;
    const host = new RoomHostWebRTCManager(
      { stream: new FakeMediaStream([videoTrack]) as unknown as MediaStream, stop: () => undefined },
      null,
      () => true,
    );

    await host.handleSignal({
      type: "peer_connect_request",
      targetUserId: "guest-1",
      peerSessionId: "sess-race",
      role: "player",
    });
    await Promise.resolve();

    // Simulate real Chromium RTCRtpSender single-transaction semantics:
    // overlapping getParameters()/setParameters() invalidates the transaction and throws InvalidStateError.
    const sender = createdPCs[0].senders[0];
    let pendingTx: (() => void) | null = null;
    let txActive = false;
    let maxConcurrent = 0;
    let currentConcurrent = 0;
    let nextTxId = 1;
    let validTxId = 0;
    const appliedLog: Array<{ maxBitrate?: number; scalabilityMode?: string }> = [];

    sender.getParameters = () => {
      validTxId = nextTxId++;
      return {
        ...sender.params,
        transactionId: String(validTxId),
        encodings: sender.params.encodings.map((e) => ({ ...e })),
      } as RTCRtpSendParameters;
    };
    sender.setParameters = async (next: RTCRtpSendParameters) => {
      const txId = Number((next as RTCRtpSendParameters & { transactionId?: string }).transactionId ?? 0);
      if (txActive || txId !== validTxId) {
        throw new DOMException("getParameters() was never called on this sender", "InvalidStateError");
      }
      txActive = true;
      currentConcurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, currentConcurrent);
      try {
        await new Promise<void>((resolve) => {
          pendingTx = resolve;
        });
        sender.params = { ...next, encodings: next.encodings.map((e) => ({ ...e })) };
        const enc = sender.params.encodings[0] as RTCRtpEncodingParameters & { scalabilityMode?: string };
        appliedLog.push({ maxBitrate: enc.maxBitrate, scalabilityMode: enc.scalabilityMode });
      } finally {
        currentConcurrent -= 1;
        txActive = false;
      }
    };

    // Trigger rapid overlapping preset changes while the first setParameters() is still awaiting.
    host.setBitratePreset("low");
    host.setBitratePreset("high");
    expect(maxConcurrent).toBe(1);

    // Complete first transaction -> queued second pass should run cleanly with the latest "high" preset and L1T1 intact.
    const resolveFirst = pendingTx as (() => void) | null;
    pendingTx = null;
    resolveFirst?.();
    await vi.waitFor(() => {
      expect(pendingTx).not.toBeNull();
    });
    const resolveSecond = pendingTx as (() => void) | null;
    pendingTx = null;
    resolveSecond?.();
    await vi.waitFor(() => {
      expect(appliedLog).toHaveLength(2);
    });

    expect(maxConcurrent).toBe(1);
    expect(appliedLog).toEqual([
      { maxBitrate: 1_500_000, scalabilityMode: "L1T1" },
      { maxBitrate: 6_000_000, scalabilityMode: "L1T1" },
    ]);
    expect((sender.params.encodings[0] as { scalabilityMode?: string }).scalabilityMode).toBe("L1T1");
    expect(sender.params.encodings[0].maxBitrate).toBe(6_000_000);

    host.dispose();
  });
});
