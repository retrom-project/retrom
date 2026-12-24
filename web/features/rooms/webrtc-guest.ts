import type { Schema } from "@/lib/api/types";
import {
  createPeerSessionId,
  toRTCIceServers,
  type PeerRouteHint,
  type RoomControlMessage,
  type RoomVideoStyle,
  type RoomWSMessage,
} from "./protocol";
import {
  collectPeerStreamStats,
  readPeerRouteHint,
  type AudioTrackHealth,
  type RoomStreamStats,
  type StatsSampleSnapshot,
} from "./webrtc-stats";

const CONNECT_TIMEOUT_MS = 12_000;
const RTT_PING_INTERVAL_MS = 3_000;
const RETRY_DELAY_MS = 1_500;

export type GuestMediaState = "connecting" | "connected" | "reconnecting" | "disconnected";

export type GuestDiagnostics = {
  phase: string;
  iceState: RTCIceConnectionState | "none";
  connState: RTCPeerConnectionState | "none";
  localCandidates: number;
  remoteCandidates: number;
  mdnsCandidates: number;
};

type LowLatencyReceiver = RTCRtpReceiver & {
  playoutDelayHint?: number;
  jitterBufferTarget?: number;
};

export class RoomGuestWebRTCManager {
  private pc: RTCPeerConnection | null = null;
  private inputChannel: RTCDataChannel | null = null;
  private controlChannel: RTCDataChannel | null = null;
  private peerSessionId: string | null = null;
  private hostUserId: string | null = null;
  private iceServers: RTCIceServer[] = [];
  private remoteDescriptionSet = false;
  private pendingIceCandidates: RTCIceCandidateInit[] = [];
  private diagnostics: GuestDiagnostics = emptyGuestDiagnostics();
  private lastStatsSnapshot: StatsSampleSnapshot | null = null;
  private lastRttMs: number | null = null;
  private lastHostEncodeMs: number | null = null;
  private localRouteHint: PeerRouteHint | null = null;
  private hostRouteHint: PeerRouteHint | null = null;
  private hasRemoteAudioTrack = false;
  private connectTimer: number | null = null;
  private rttTimer: number | null = null;
  private retryTimer: number | null = null;
  private disposed = false;

  constructor(
    private readonly sendSignal: (message: RoomWSMessage) => boolean,
    private readonly refreshIceConfig: () => Promise<Schema<"RoomIceConfig"> | null>,
    private readonly callbacks: {
      onStream: (stream: MediaStream | null) => void;
      onState: (state: GuestMediaState) => void;
      onRtt: (rttMs: number) => void;
      onVideoStyle?: (style: RoomVideoStyle) => void;
      onDiagnostics?: (diag: GuestDiagnostics) => void;
    },
  ) {}

  setIceConfig(config: Schema<"RoomIceConfig"> | null) {
    this.iceServers = toRTCIceServers(config);
  }

  /**
   * Starts negotiation only when no healthy or in-flight WebRTC session exists.
   * Deliberately preserves an active handshake or connected peer across room/WS updates.
   */
  ensureConnected() {
    if (this.disposed) {
      return;
    }
    if (this.pc) {
      const state = this.pc.iceConnectionState;
      if (state === "new" || state === "checking" || state === "connected" || state === "completed") {
        return;
      }
    }
    if (this.peerSessionId && this.connectTimer !== null) {
      return;
    }
    this.initiate(false);
  }

  async reconnectFresh() {
    if (this.disposed) {
      return;
    }
    const fresh = await this.refreshIceConfig();
    if (fresh) {
      this.setIceConfig(fresh);
    }
    this.initiate(true);
  }

  async collectStats(audioHint: AudioTrackHealth): Promise<RoomStreamStats | null> {
    if (this.disposed || !this.pc) {
      return null;
    }
    const fallback: AudioTrackHealth =
      audioHint === "muted" || audioHint === "blocked"
        ? audioHint
        : this.hasRemoteAudioTrack ? "active" : "no_track";
    try {
      const result = await collectPeerStreamStats(this.pc, {
        id: "guest-inbound",
        direction: "inbound",
        label: "接收画面",
        previous: this.lastStatsSnapshot,
        audioFallbackState: fallback,
        measuredRttMs: this.lastRttMs,
        hostEncodeMs: this.lastHostEncodeMs,
        peerRouteHint: this.hostRouteHint,
      });
      this.lastStatsSnapshot = result.snapshot;
      this.localRouteHint = result.localRouteHint;
      return result.stats;
    } catch {
      return null;
    }
  }

  sendInputPacket(bytes: ArrayBuffer): boolean {
    const channel = this.inputChannel;
    if (!channel || channel.readyState !== "open") {
      return false;
    }
    try {
      channel.send(bytes);
      return true;
    } catch {
      return false;
    }
  }

  async handleSignal(message: RoomWSMessage) {
    if (this.disposed) {
      return;
    }
    if (message.type === "rtc_offer" && message.fromUserId && message.peerSessionId && message.payload) {
      if (message.peerSessionId !== this.peerSessionId) {
        return;
      }
      this.hostUserId = message.fromUserId;
      await this.acceptOffer(message.fromUserId, message.peerSessionId, message.payload as RTCSessionDescriptionInit);
      return;
    }
    if (message.type === "rtc_ice" && message.peerSessionId && message.payload) {
      if (message.peerSessionId !== this.peerSessionId) {
        return;
      }
      const candidate = message.payload as RTCIceCandidateInit;
      this.recordCandidate("remote", candidate);
      if (!this.pc || !this.remoteDescriptionSet) {
        this.pendingIceCandidates.push(candidate);
        return;
      }
      try {
        await this.pc.addIceCandidate(candidate);
      } catch { /* Ignore stale candidates. */ }
    }
  }

  dispose() {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.teardownPeer();
    this.callbacks.onStream(null);
    this.callbacks.onState("disconnected");
  }

  private initiate(isReconnect: boolean) {
    this.teardownPeer();
    const sessionId = createPeerSessionId();
    this.peerSessionId = sessionId;
    this.callbacks.onState(isReconnect ? "reconnecting" : "connecting");

    const sent = this.sendSignal({ type: "peer_ready", peerSessionId: sessionId });
    this.updateDiagnostics({ phase: sent ? "等待房主发 Offer" : "信令未就绪" });
    if (!sent) {
      this.scheduleRetry();
      return;
    }
    this.connectTimer = window.setTimeout(() => {
      if (!this.disposed && this.peerSessionId === sessionId) {
        void this.reconnectFresh();
      }
    }, CONNECT_TIMEOUT_MS);
  }

  private async acceptOffer(
    hostUserId: string,
    peerSessionId: string,
    offer: RTCSessionDescriptionInit,
  ) {
    if (this.pc) {
      this.clearRttTimer();
      try { this.inputChannel?.close(); } catch { /* ignore */ }
      try { this.controlChannel?.close(); } catch { /* ignore */ }
      try { this.pc.close(); } catch { /* ignore */ }
      this.inputChannel = null;
      this.controlChannel = null;
      this.pendingIceCandidates = [];
      this.lastStatsSnapshot = null;
      this.hasRemoteAudioTrack = false;
    }
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    this.pc = pc;
    this.remoteDescriptionSet = false;
    const remoteStream = new MediaStream();
    let answerSent = false;
    const outgoingIceCandidates: RTCIceCandidateInit[] = [];

    pc.addEventListener("track", (event) => {
      if (this.peerSessionId !== peerSessionId || this.pc !== pc) {
        return;
      }
      const receiver = event.receiver as LowLatencyReceiver;
      const isVideo = event.track.kind === "video";
      try {
        // Keep ~10ms video jitter buffer (enough for steady 60fps RTP pacing without dropping frames).
        if ("playoutDelayHint" in receiver) {
          receiver.playoutDelayHint = isVideo ? 0.01 : 0.02;
        }
        if ("jitterBufferTarget" in receiver) {
          receiver.jitterBufferTarget = isVideo ? 10 : 20;
        }
      } catch { /* Optional browser latency hints. */ }
      if (!remoteStream.getTracks().includes(event.track)) {
        remoteStream.addTrack(event.track);
      }
      if (event.track.kind === "audio") {
        this.hasRemoteAudioTrack = true;
      }
      this.callbacks.onStream(remoteStream);
    });

    pc.addEventListener("datachannel", (event) => {
      if (this.peerSessionId !== peerSessionId || this.pc !== pc) {
        return;
      }
      const channel = event.channel;
      if (channel.label === "input") {
        channel.binaryType = "arraybuffer";
        this.inputChannel = channel;
      } else if (channel.label === "control") {
        this.controlChannel = channel;
        this.bindControlChannel(channel);
      }
    });

    pc.addEventListener("icecandidate", (event) => {
      if (!event.candidate || this.peerSessionId !== peerSessionId || this.pc !== pc) {
        return;
      }
      const payload = event.candidate.toJSON();
      this.recordCandidate("local", payload);
      if (!answerSent) {
        outgoingIceCandidates.push(payload);
        return;
      }
      this.sendSignal({ type: "rtc_ice", toUserId: hostUserId, peerSessionId, payload });
    });

    const handleConnectionState = () => {
      if (this.peerSessionId !== peerSessionId || this.pc !== pc) {
        return;
      }
      const iceState = pc.iceConnectionState;
      const connState = pc.connectionState;
      this.updateDiagnostics({ iceState, connState });
      if (iceState === "connected" || iceState === "completed" || connState === "connected") {
        this.clearConnectTimer();
        this.callbacks.onState("connected");
      } else if (iceState === "disconnected" || connState === "disconnected") {
        this.callbacks.onState("reconnecting");
      } else if (iceState === "failed" || iceState === "closed" || connState === "failed") {
        this.callbacks.onState("reconnecting");
        this.scheduleRetry();
      }
    };
    pc.addEventListener("iceconnectionstatechange", handleConnectionState);
    pc.addEventListener("connectionstatechange", handleConnectionState);

    try {
      this.updateDiagnostics({ phase: "已收 Offer，正在应答", iceState: pc.iceConnectionState, connState: pc.connectionState });
      await pc.setRemoteDescription(offer);
      if (this.peerSessionId !== peerSessionId || this.pc !== pc) {
        return;
      }
      this.remoteDescriptionSet = true;
      await this.flushPendingIce(pc, peerSessionId);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      if (this.peerSessionId === peerSessionId && this.pc === pc) {
        this.sendSignal({
          type: "rtc_answer",
          toUserId: hostUserId,
          peerSessionId,
          payload: answer,
        });
        this.updateDiagnostics({ phase: "已发 Answer，等待 ICE 连通", iceState: pc.iceConnectionState, connState: pc.connectionState });
        answerSent = true;
        for (const candidate of outgoingIceCandidates.splice(0)) {
          this.sendSignal({ type: "rtc_ice", toUserId: hostUserId, peerSessionId, payload: candidate });
        }
      }
    } catch {
      this.updateDiagnostics({ phase: "Offer/Answer 协商失败" });
      this.scheduleRetry();
    }
  }

  private async flushPendingIce(pc: RTCPeerConnection, peerSessionId: string) {
    const queued = this.pendingIceCandidates.splice(0);
    for (const candidate of queued) {
      if (this.peerSessionId !== peerSessionId || this.pc !== pc) {
        return;
      }
      try {
        await pc.addIceCandidate(candidate);
      } catch { /* Ignore stale candidates. */ }
    }
  }

  private bindControlChannel(channel: RTCDataChannel) {
    const sendPing = () => {
      if (this.controlChannel !== channel || channel.readyState !== "open") {
        return;
      }
      const pc = this.pc;
      const emit = (routeHint: PeerRouteHint | null) => {
        if (this.controlChannel === channel && channel.readyState === "open") {
          const ping: RoomControlMessage = {
            type: "rtt_ping",
            t: performance.now(),
            ...(routeHint ? { routeHint } : {}),
          };
          channel.send(JSON.stringify(ping));
        }
      };
      if (pc && !this.localRouteHint) {
        void readPeerRouteHint(pc).then((hint) => {
          if (this.pc === pc && hint) {
            this.localRouteHint = hint;
          }
          emit(this.localRouteHint);
        });
        return;
      }
      emit(this.localRouteHint);
    };
    channel.addEventListener("open", () => {
      if (this.controlChannel !== channel) {
        return;
      }
      this.clearRttTimer();
      sendPing();
      this.rttTimer = window.setInterval(sendPing, RTT_PING_INTERVAL_MS);
    });
    channel.addEventListener("message", (event) => {
      if (this.controlChannel === channel && typeof event.data === "string") {
        this.handleControlMessage(event.data);
      }
    });
    channel.addEventListener("close", () => {
      if (this.controlChannel === channel) {
        this.clearRttTimer();
      }
    });
  }

  private handleControlMessage(raw: string) {
    try {
      const msg = JSON.parse(raw) as RoomControlMessage;
      if (msg.type === "video_style" && typeof msg.pixelated === "boolean") {
        this.emitVideoStyle(msg);
        return;
      }
      if (msg.type === "rtt_pong" && Number.isFinite(msg.t)) {
        const measured = Math.max(0, Math.round(performance.now() - msg.t));
        this.lastRttMs = measured;
        if (typeof msg.encMs === "number" && Number.isFinite(msg.encMs)) {
          this.lastHostEncodeMs = msg.encMs;
        }
        if (msg.routeHint !== undefined) {
          this.hostRouteHint = msg.routeHint ?? null;
        }
        if (typeof msg.pixelated === "boolean") {
          this.emitVideoStyle({ pixelated: msg.pixelated, displayAspect: msg.displayAspect, chromaAligned2x: msg.chromaAligned2x });
        }
        this.callbacks.onRtt(measured);
      }
    } catch { /* ignore */ }
  }

  private emitVideoStyle(style: RoomVideoStyle) {
    this.callbacks.onVideoStyle?.({
      pixelated: style.pixelated,
      displayAspect: style.displayAspect ?? null,
      chromaAligned2x: style.chromaAligned2x ?? null,
    });
  }

  private scheduleRetry() {
    if (this.disposed || this.retryTimer !== null) {
      return;
    }
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      void this.reconnectFresh();
    }, RETRY_DELAY_MS);
  }

  private teardownPeer() {
    this.clearConnectTimer();
    this.clearRttTimer();
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.peerSessionId = null;
    this.hostUserId = null;
    this.remoteDescriptionSet = false;
    this.pendingIceCandidates = [];
    this.lastStatsSnapshot = null;
    this.lastRttMs = null;
    this.lastHostEncodeMs = null;
    this.localRouteHint = null;
    this.hostRouteHint = null;
    this.hasRemoteAudioTrack = false;
    this.diagnostics = emptyGuestDiagnostics();
    try { this.inputChannel?.close(); } catch { /* ignore */ }
    try { this.controlChannel?.close(); } catch { /* ignore */ }
    try { this.pc?.close(); } catch { /* ignore */ }
    this.inputChannel = null;
    this.controlChannel = null;
    this.pc = null;
  }

  private clearConnectTimer() {
    if (this.connectTimer !== null) {
      window.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private clearRttTimer() {
    if (this.rttTimer !== null) {
      window.clearInterval(this.rttTimer);
      this.rttTimer = null;
    }
  }

  private recordCandidate(side: "local" | "remote", candidate: RTCIceCandidateInit) {
    const isMdns = typeof candidate.candidate === "string" && candidate.candidate.includes(".local");
    this.updateDiagnostics({
      localCandidates: this.diagnostics.localCandidates + (side === "local" ? 1 : 0),
      remoteCandidates: this.diagnostics.remoteCandidates + (side === "remote" ? 1 : 0),
      mdnsCandidates: this.diagnostics.mdnsCandidates + (isMdns ? 1 : 0),
    });
  }

  private updateDiagnostics(patch: Partial<GuestDiagnostics>) {
    this.diagnostics = { ...this.diagnostics, ...patch };
    this.callbacks.onDiagnostics?.(this.diagnostics);
  }
}

function emptyGuestDiagnostics(): GuestDiagnostics {
  return {
    phase: "初始化",
    iceState: "none",
    connState: "none",
    localCandidates: 0,
    remoteCandidates: 0,
    mdnsCandidates: 0,
  };
}
