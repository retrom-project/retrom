import type { Schema } from "@/lib/api/types";
import type {
  RuntimeMediaStreamHandleV1,
  RuntimeMultiplayerInputV1,
} from "@/features/player/runtime/contract";
import {
  decodeRemoteInputPacket,
  INPUT_MSG_GAMEPAD,
  INPUT_MSG_RELEASE,
  isNewerSequence,
  resolveEffectivePort,
  toRTCIceServers,
  type PeerRouteHint,
  type RoomControlMessage,
  type RoomVideoStyle,
  type RoomWSMessage,
} from "./protocol";
import {
  applyVideoTrackContentHint,
  collectPeerStreamStats,
  createPeerBitrateController,
  describeCodecFallback,
  extractSdpVideoCodecs,
  preferSharpVideoCodecs,
  readPeerRouteHint,
  readVideoTrackDimensions,
  resolveVideoEncodingTarget,
  tuneSessionSdp,
  type BitratePreset,
  type PeerBitrateController,
  type RoomStreamStats,
  type StatsSampleSnapshot,
  type VideoCodecPreference,
  type VideoEncodingTarget,
} from "./webrtc-stats";

const WATCHDOG_INTERVAL_MS = 500;
const INPUT_SILENCE_RELEASE_MS = 1500;

export type { BitratePreset };

const SPECTATOR_MAX_BITRATE_BPS = 8_000_000;
const SDP_VIDEO_CEILING_KBPS = 25_000;

export type HostPeerDiagnostics = {
  userId: string;
  role: "player" | "spectator";
  state: RTCIceConnectionState;
  rttMs: number | null;
  codecNotice?: string | null;
};

type HostPeerEntry = {
  userId: string;
  peerSessionId: string;
  role: "player" | "spectator";
  pc: RTCPeerConnection;
  audioSender: RTCRtpSender | null;
  inputChannel: RTCDataChannel | null;
  controlChannel: RTCDataChannel | null;
  offerSent: boolean;
  remoteDescriptionSet: boolean;
  outgoingIceCandidates: RTCIceCandidateInit[];
  pendingIceCandidates: RTCIceCandidateInit[];
  lastStatsSnapshot: StatsSampleSnapshot | null;
  lastEncodeMs: number | null;
  localRouteHint: PeerRouteHint | null;
  peerRouteHint: PeerRouteHint | null;
  offerVideoCodecs: string[];
  answerVideoCodecs: string[];
  codecNotice: string | null;
  lastSeq: number | null;
  lastInputAtMs: number;
  hasActiveInput: boolean;
  assignedPort: number | null;
  rttMs: number | null;
  bitrate: PeerBitrateController;
};

export class RoomHostWebRTCManager {
  private readonly peers = new Map<string, HostPeerEntry>();
  private room: Schema<"Room"> | null = null;
  private iceServers: RTCIceServer[] = [];
  private bitratePreset: BitratePreset = "standard";
  private codecPreference: VideoCodecPreference = "auto";
  private videoPixelated = true;
  private lastVideoStyleSig = "";
  private watchdogTimer: number | null = null;
  private disposed = false;

  constructor(
    private readonly mediaHandle: RuntimeMediaStreamHandleV1,
    private readonly multiplayerInput: RuntimeMultiplayerInputV1 | null,
    private readonly sendSignal: (message: RoomWSMessage) => boolean,
    private readonly onPeersChanged?: (peers: HostPeerDiagnostics[]) => void,
  ) {
    applyVideoTrackContentHint(this.mediaHandle.stream, this.videoPixelated);
    this.watchdogTimer = window.setInterval(this.runWatchdog, WATCHDOG_INTERVAL_MS);
    if (typeof this.mediaHandle.stream.addEventListener === "function") {
      this.mediaHandle.stream.addEventListener("addtrack", this.onLateStreamTrack);
    }
  }

  async collectStats(nativeEmuFps: number | null = null): Promise<RoomStreamStats[]> {
    if (this.disposed) {
      return [];
    }
    const audioTracks = this.mediaHandle.stream.getTracks().filter((t) => t.kind === "audio");
    const hasAudio = audioTracks.length > 0;
    const out: RoomStreamStats[] = [];
    for (const entry of [...this.peers.values()]) {
      const label = this.describePeerLabel(entry);
      try {
        const result = await collectPeerStreamStats(entry.pc, {
          id: entry.userId,
          direction: "outbound",
          label,
          previous: entry.lastStatsSnapshot,
          audioFallbackState: hasAudio ? "active" : "no_track",
          measuredRttMs: entry.rttMs,
          nativeEmuFps,
          peerRouteHint: entry.peerRouteHint,
        });
        entry.lastStatsSnapshot = result.snapshot;
        entry.localRouteHint = result.localRouteHint;
        if (result.stats.avgEncodeMs !== null) {
          entry.lastEncodeMs = result.stats.avgEncodeMs;
        }
        const codecNote = describeCodecFallback(
          this.codecPreference,
          entry.offerVideoCodecs,
          entry.answerVideoCodecs,
          result.stats.videoCodec,
        );
        if (entry.codecNotice !== codecNote) {
          entry.codecNotice = codecNote;
          this.emitPeers();
        }
        out.push({ ...result.stats, codecNote });
      } catch { /* Ignore peer closed mid-poll. */ }
    }
    return out;
  }

  setIceConfig(config: Schema<"RoomIceConfig"> | null) {
    this.iceServers = toRTCIceServers(config);
  }

  setBitratePreset(preset: BitratePreset) {
    this.bitratePreset = preset;
    for (const entry of this.peers.values()) {
      void this.applyBitrate(entry);
    }
  }

  setCodecPreference(preference: VideoCodecPreference) {
    if (this.codecPreference === preference) {
      return;
    }
    this.codecPreference = preference;
    for (const entry of [...this.peers.values()]) {
      void this.connectPeer(entry.userId, entry.peerSessionId, entry.role);
    }
  }

  setVideoPixelated(pixelated: boolean) {
    if (this.videoPixelated === pixelated) {
      return;
    }
    this.videoPixelated = pixelated;
    applyVideoTrackContentHint(this.mediaHandle.stream, pixelated);
    this.broadcastVideoStyle();
    for (const entry of this.peers.values()) {
      void this.applyBitrate(entry);
    }
  }

  updateRoom(room: Schema<"Room">) {
    this.room = room;
    for (const entry of this.peers.values()) {
      const nextPort = resolveEffectivePort(room, entry.userId);
      const nextRole: "player" | "spectator" = nextPort !== null ? "player" : "spectator";
      if (entry.assignedPort !== nextPort) {
        if (entry.assignedPort !== null) {
          this.multiplayerInput?.releasePort(entry.assignedPort);
        }
        entry.hasActiveInput = false;
        entry.lastSeq = null;
      }
      entry.assignedPort = nextPort;
      if (entry.role !== nextRole) {
        entry.role = nextRole;
        void this.applyBitrate(entry);
      }
    }
    this.emitPeers();
  }

  async handleSignal(message: RoomWSMessage) {
    if (this.disposed) {
      return;
    }
    if (message.type === "peer_connect_request" && message.targetUserId && message.peerSessionId) {
      await this.connectPeer(message.targetUserId, message.peerSessionId, message.role ?? "spectator");
    } else if (message.type === "rtc_answer") {
      await this.handleAnswer(message);
    } else if (message.type === "rtc_ice") {
      await this.handleIce(message);
    }
  }

  private async handleAnswer(message: RoomWSMessage) {
    const entry = this.matchingPeer(message);
    if (!entry || !message.payload) {
      return;
    }
    try {
      const rawAnswer = message.payload as RTCSessionDescriptionInit;
      const targetKbps = Math.round(this.targetBitrateBps(entry) / 1000);
      // Chromium reads x-google-start/min/max-bitrate from the remote SDP to set
      // the sender's initial BWE (otherwise it starts at ~300 kbps and downscales).
      const answer: RTCSessionDescriptionInit = rawAnswer.sdp
        ? { type: rawAnswer.type, sdp: tuneSessionSdp(rawAnswer.sdp, targetKbps, SDP_VIDEO_CEILING_KBPS) }
        : rawAnswer;
      await entry.pc.setRemoteDescription(answer);
      if (this.peers.get(entry.userId) !== entry) {
        return;
      }
      entry.remoteDescriptionSet = true;
      entry.answerVideoCodecs = rawAnswer.sdp ? extractSdpVideoCodecs(rawAnswer.sdp) : [];
      entry.codecNotice = describeCodecFallback(
        this.codecPreference,
        entry.offerVideoCodecs,
        entry.answerVideoCodecs,
      );
      await this.flushPendingIce(entry);
      void this.applyBitrate(entry);
      this.emitPeers();
    } catch { /* Ignore stale answer races. */ }
  }

  private async handleIce(message: RoomWSMessage) {
    const entry = this.matchingPeer(message);
    if (!entry || !message.payload) {
      return;
    }
    const candidate = message.payload as RTCIceCandidateInit;
    if (!entry.remoteDescriptionSet) {
      entry.pendingIceCandidates.push(candidate);
      return;
    }
    try {
      await entry.pc.addIceCandidate(candidate);
    } catch { /* Ignore invalid/late ICE candidates. */ }
  }

  private async flushPendingIce(entry: HostPeerEntry) {
    const queued = entry.pendingIceCandidates.splice(0);
    for (const candidate of queued) {
      if (this.peers.get(entry.userId) !== entry) {
        return;
      }
      try {
        await entry.pc.addIceCandidate(candidate);
      } catch { /* Ignore invalid/late ICE candidates. */ }
    }
  }

  private matchingPeer(message: RoomWSMessage) {
    if (!message.fromUserId || !message.peerSessionId) {
      return null;
    }
    const entry = this.peers.get(message.fromUserId);
    return entry && entry.peerSessionId === message.peerSessionId ? entry : null;
  }

  dispose() {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.watchdogTimer !== null) {
      window.clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (typeof this.mediaHandle.stream.removeEventListener === "function") {
      this.mediaHandle.stream.removeEventListener("addtrack", this.onLateStreamTrack);
    }
    for (const userId of [...this.peers.keys()]) {
      this.closePeer(userId);
    }
    this.multiplayerInput?.releaseAll();
    this.mediaHandle.stop();
  }

  private async connectPeer(userId: string, peerSessionId: string, role: "player" | "spectator") {
    this.closePeer(userId);
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const assignedPort = this.room ? resolveEffectivePort(this.room, userId) : null;
    const entry: HostPeerEntry = {
      userId,
      peerSessionId,
      role: assignedPort !== null ? "player" : role,
      pc,
      audioSender: null,
      inputChannel: null,
      controlChannel: null,
      offerSent: false,
      remoteDescriptionSet: false,
      outgoingIceCandidates: [],
      pendingIceCandidates: [],
      lastStatsSnapshot: null,
      lastEncodeMs: null,
      localRouteHint: null,
      peerRouteHint: null,
      offerVideoCodecs: [],
      answerVideoCodecs: [],
      codecNotice: null,
      lastSeq: null,
      lastInputAtMs: performance.now(),
      hasActiveInput: false,
      assignedPort,
      rttMs: null,
      bitrate: createPeerBitrateController(),
    };
    this.peers.set(userId, entry);
    this.attachStreamTracks(entry);
    this.attachDataChannels(entry);
    this.bindPeerEvents(entry);

    try {
      const rawOffer = await pc.createOffer();
      entry.offerVideoCodecs = rawOffer.sdp ? extractSdpVideoCodecs(rawOffer.sdp) : [];
      const targetKbps = Math.round(this.targetBitrateBps(entry) / 1000);
      const offer: RTCSessionDescriptionInit = rawOffer.sdp
        ? { type: rawOffer.type, sdp: tuneSessionSdp(rawOffer.sdp, targetKbps, SDP_VIDEO_CEILING_KBPS) }
        : rawOffer;
      await pc.setLocalDescription(offer);
      if (this.peers.get(userId) !== entry) {
        return;
      }
      this.sendSignal({
        type: "rtc_offer",
        toUserId: userId,
        peerSessionId,
        payload: offer,
      });
      entry.offerSent = true;
      for (const candidate of entry.outgoingIceCandidates.splice(0)) {
        this.sendSignal({ type: "rtc_ice", toUserId: userId, peerSessionId, payload: candidate });
      }
      void this.applyBitrate(entry);
    } catch {
      this.closePeer(userId);
    }
    this.emitPeers();
  }

  private attachStreamTracks(entry: HostPeerEntry) {
    const tracks = this.mediaHandle.stream.getTracks();
    for (const track of tracks) {
      // Pass tracks without a shared MediaStream ID so Chromium does not force
      // video playout to wait on the NetEQ audio jitter buffer (cuts 20-50ms delay).
      // Use sendonly transceivers so setCodecPreferences validates strictly against
      // RTCRtpSender capabilities (essential for H.265/AV1 whose sender/receiver
      // profiles differ) and Guest answers recvonly without needing an encoder.
      const sender = typeof entry.pc.addTransceiver === "function"
        ? entry.pc.addTransceiver(track, { direction: "sendonly" }).sender
        : entry.pc.addTrack(track);
      if (track.kind === "audio" && !entry.audioSender) {
        entry.audioSender = sender;
      }
    }
    if (!entry.audioSender && typeof entry.pc.addTransceiver === "function") {
      try {
        entry.audioSender = entry.pc.addTransceiver("audio", { direction: "sendonly" }).sender;
      } catch { /* Fallback if browser rejects empty transceiver. */ }
    }
    if (typeof entry.pc.getTransceivers === "function") {
      preferSharpVideoCodecs(entry.pc, this.codecPreference);
    }
  }

  private attachDataChannels(entry: HostPeerEntry) {
    const inputChannel = entry.pc.createDataChannel("input", { ordered: false, maxRetransmits: 0 });
    inputChannel.binaryType = "arraybuffer";
    entry.inputChannel = inputChannel;
    inputChannel.addEventListener("message", (event) => {
      if (event.data instanceof ArrayBuffer) {
        this.handleInputPacket(entry, event.data);
      }
    });
    inputChannel.addEventListener("close", () => this.releaseEntryPort(entry));

    const controlChannel = entry.pc.createDataChannel("control", { ordered: true });
    entry.controlChannel = controlChannel;
    controlChannel.addEventListener("open", () => {
      if (entry.controlChannel === controlChannel && controlChannel.readyState === "open") {
        controlChannel.send(JSON.stringify({ type: "video_style", ...this.currentVideoStyle() } satisfies RoomControlMessage));
      }
    });
    controlChannel.addEventListener("message", (event) => {
      if (typeof event.data === "string") {
        this.handleControlMessage(entry, event.data);
      }
    });
  }

  private bindPeerEvents(entry: HostPeerEntry) {
    const { userId, peerSessionId, pc } = entry;
    pc.addEventListener("icecandidate", (event) => {
      if (!event.candidate || this.peers.get(userId) !== entry) {
        return;
      }
      const payload = event.candidate.toJSON();
      if (!entry.offerSent) {
        entry.outgoingIceCandidates.push(payload);
        return;
      }
      this.sendSignal({ type: "rtc_ice", toUserId: userId, peerSessionId, payload });
    });

    pc.addEventListener("iceconnectionstatechange", () => {
      if (this.peers.get(userId) !== entry) {
        return;
      }
      if (pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed") {
        void this.applyBitrate(entry);
      } else if (pc.iceConnectionState === "disconnected" || pc.iceConnectionState === "failed" || pc.iceConnectionState === "closed") {
        this.releaseEntryPort(entry);
      }
      this.emitPeers();
    });
  }

  private handleInputPacket(entry: HostPeerEntry, buffer: ArrayBuffer) {
    const packet = decodeRemoteInputPacket(buffer);
    if (!packet || !isNewerSequence(packet.seq, entry.lastSeq)) {
      return;
    }
    entry.lastSeq = packet.seq;
    entry.lastInputAtMs = performance.now();
    const port = this.room ? resolveEffectivePort(this.room, entry.userId) : entry.assignedPort;
    entry.assignedPort = port;
    if (port === null || !this.multiplayerInput) {
      return;
    }
    if (packet.type === INPUT_MSG_RELEASE) {
      this.releaseEntryPort(entry);
      return;
    }
    if (packet.type === INPUT_MSG_GAMEPAD) {
      entry.hasActiveInput = packet.state.buttonsMask !== 0 || packet.state.axes.some((a) => Math.abs(a) > 0.05);
      this.multiplayerInput.setPortGamepadState(port, packet.state);
    }
  }

  private handleControlMessage(entry: HostPeerEntry, raw: string) {
    try {
      const msg = JSON.parse(raw) as RoomControlMessage;
      if (msg.type === "rtt_ping" && entry.controlChannel?.readyState === "open") {
        if (msg.routeHint !== undefined) {
          entry.peerRouteHint = msg.routeHint ?? null;
        }
        const style = this.currentVideoStyle();
        const reply: RoomControlMessage = {
          type: "rtt_pong",
          t: msg.t,
          ...style,
          ...(entry.lastEncodeMs !== null ? { encMs: entry.lastEncodeMs } : {}),
          ...(entry.localRouteHint ? { routeHint: entry.localRouteHint } : {}),
        };
        entry.controlChannel.send(JSON.stringify(reply));
        if (entry.lastEncodeMs === null || entry.localRouteHint === null) {
          void this.refreshPeerMetrics(entry);
        }
      }
    } catch { /* Ignore malformed control messages. */ }
  }

  private async refreshPeerMetrics(entry: HostPeerEntry) {
    if (this.disposed || this.peers.get(entry.userId) !== entry) { return; }
    try {
      const [report, routeHint] = await Promise.all([entry.pc.getStats(), readPeerRouteHint(entry.pc)]);
      if (routeHint) { entry.localRouteHint = routeHint; }
      report.forEach((item: Record<string, unknown>) => {
        if (item.type !== "outbound-rtp" || item.kind !== "video") { return; }
        const frames = typeof item.framesEncoded === "number" ? item.framesEncoded : 0;
        const totalSec = typeof item.totalEncodeTime === "number" ? item.totalEncodeTime : 0;
        if (frames > 0 && totalSec > 0) {
          entry.lastEncodeMs = Number(((totalSec / frames) * 1000).toFixed(1));
        }
      });
    } catch { /* Ignore peer closed. */ }
  }

  private currentVideoStyle(): RoomVideoStyle {
    const meta = this.mediaHandle.getVideoMetadata?.();
    const displayAspect =
      typeof meta?.displayAspect === "number" && Number.isFinite(meta.displayAspect) && meta.displayAspect > 0
        ? meta.displayAspect
        : null;
    return {
      pixelated: this.videoPixelated,
      displayAspect,
      chromaAligned2x: typeof meta?.chromaAligned2x === "boolean" ? meta.chromaAligned2x : null,
    };
  }

  private broadcastVideoStyle() {
    const style = this.currentVideoStyle();
    this.lastVideoStyleSig = `${style.pixelated}|${style.displayAspect ?? ""}|${style.chromaAligned2x ?? ""}`;
    const payload = JSON.stringify({ type: "video_style", ...style } satisfies RoomControlMessage);
    for (const entry of this.peers.values()) {
      if (entry.controlChannel?.readyState === "open") { entry.controlChannel.send(payload); }
    }
  }

  private resolvePeerEncoding(entry: HostPeerEntry, track?: MediaStreamTrack | null): VideoEncodingTarget {
    const videoTrack = track ?? this.mediaHandle.stream.getTracks().find((t) => t.kind === "video") ?? null;
    const { width, height } = readVideoTrackDimensions(videoTrack);
    return resolveVideoEncodingTarget(
      this.bitratePreset, entry.role, width, height, SPECTATOR_MAX_BITRATE_BPS, this.videoPixelated,
    );
  }

  private targetBitrateBps(entry: HostPeerEntry): number {
    return this.resolvePeerEncoding(entry).maxBitrate;
  }

  private applyBitrate(entry: HostPeerEntry) {
    return entry.bitrate.apply(
      entry.pc,
      (track) => this.resolvePeerEncoding(entry, track),
      () => !this.disposed && this.peers.get(entry.userId) === entry,
    );
  }

  private readonly onLateStreamTrack = (event: MediaStreamTrackEvent) => {
    if (this.disposed || event.track.kind !== "audio") { return; }
    for (const entry of this.peers.values()) {
      if (entry.audioSender && !entry.audioSender.track) {
        void entry.audioSender.replaceTrack(event.track).catch(() => undefined);
      }
    }
  };

  private describePeerLabel(entry: HostPeerEntry): string {
    const member = this.room?.members.find((m) => m.userId === entry.userId);
    const name = member?.displayName || "客机";
    return entry.assignedPort !== null ? `${entry.assignedPort + 1}P · ${name}` : `观战 · ${name}`;
  }

  private readonly runWatchdog = () => {
    const now = performance.now();
    const style = this.currentVideoStyle();
    const sig = `${style.pixelated}|${style.displayAspect ?? ""}|${style.chromaAligned2x ?? ""}`;
    if (sig !== this.lastVideoStyleSig) { this.broadcastVideoStyle(); }
    for (const entry of this.peers.values()) {
      if (entry.hasActiveInput && now - entry.lastInputAtMs > INPUT_SILENCE_RELEASE_MS) {
        this.releaseEntryPort(entry);
      }
      entry.bitrate.syncIfChanged(
        entry.pc,
        entry.remoteDescriptionSet,
        (track) => this.resolvePeerEncoding(entry, track),
        () => !this.disposed && this.peers.get(entry.userId) === entry,
      );
    }
  };

  private releaseEntryPort(entry: HostPeerEntry) {
    if (entry.assignedPort !== null) { this.multiplayerInput?.releasePort(entry.assignedPort); }
    entry.hasActiveInput = false;
  }

  private closePeer(userId: string) {
    const entry = this.peers.get(userId);
    if (!entry) { return; }
    this.peers.delete(userId);
    this.releaseEntryPort(entry);
    try { entry.inputChannel?.close(); } catch { /* ignore */ }
    try { entry.controlChannel?.close(); } catch { /* ignore */ }
    try { entry.pc.close(); } catch { /* ignore */ }
    this.emitPeers();
  }

  private emitPeers() {
    if (!this.onPeersChanged) { return; }
    this.onPeersChanged(
      [...this.peers.values()].map((entry) => ({
        userId: entry.userId,
        role: entry.role,
        state: entry.pc.iceConnectionState,
        rttMs: entry.rttMs,
        codecNotice: entry.codecNotice,
      })),
    );
  }
}
