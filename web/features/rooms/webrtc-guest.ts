import type { Schema } from "@/lib/api/types";
import {
  createPeerSessionId,
  toRTCIceServers,
  type RoomControlMessage,
  type RoomWSMessage,
} from "./protocol";

const CONNECT_TIMEOUT_MS = 12_000;
const RTT_PING_INTERVAL_MS = 3_000;
const RETRY_DELAY_MS = 1_500;

export type GuestMediaState = "connecting" | "connected" | "reconnecting" | "disconnected";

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
    },
  ) {}

  setIceConfig(config: Schema<"RoomIceConfig"> | null) {
    this.iceServers = toRTCIceServers(config);
  }

  /**
   * Starts negotiation only when no healthy WebRTC connection exists.
   * Deliberately preserves an already-connected peer across WS reconnects.
   */
  ensureConnected() {
    if (this.disposed) {
      return;
    }
    if (this.pc && (this.pc.iceConnectionState === "connected" || this.pc.iceConnectionState === "completed")) {
      return;
    }
    if (this.peerSessionId && this.pc && this.pc.iceConnectionState === "checking") {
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
      if (message.peerSessionId !== this.peerSessionId || !this.pc) {
        return;
      }
      try {
        await this.pc.addIceCandidate(message.payload as RTCIceCandidateInit);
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
      try { this.pc.close(); } catch { /* ignore */ }
    }
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    this.pc = pc;
    const remoteStream = new MediaStream();

    pc.addEventListener("track", (event) => {
      if (this.peerSessionId !== peerSessionId) {
        return;
      }
      const receiver = event.receiver as LowLatencyReceiver;
      try {
        if ("playoutDelayHint" in receiver) {
          receiver.playoutDelayHint = 0;
        }
        if ("jitterBufferTarget" in receiver) {
          receiver.jitterBufferTarget = 0;
        }
      } catch { /* Optional browser latency hints. */ }
      if (!remoteStream.getTracks().includes(event.track)) {
        remoteStream.addTrack(event.track);
      }
      this.callbacks.onStream(remoteStream);
    });

    pc.addEventListener("datachannel", (event) => {
      if (this.peerSessionId !== peerSessionId) {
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
      if (event.candidate && this.peerSessionId === peerSessionId) {
        this.sendSignal({
          type: "rtc_ice",
          toUserId: hostUserId,
          peerSessionId,
          payload: event.candidate.toJSON(),
        });
      }
    });

    pc.addEventListener("iceconnectionstatechange", () => {
      if (this.peerSessionId !== peerSessionId) {
        return;
      }
      const state = pc.iceConnectionState;
      if (state === "connected" || state === "completed") {
        this.clearConnectTimer();
        this.callbacks.onState("connected");
      } else if (state === "disconnected") {
        this.callbacks.onState("reconnecting");
      } else if (state === "failed" || state === "closed") {
        this.callbacks.onState("reconnecting");
        this.scheduleRetry();
      }
    });

    try {
      await pc.setRemoteDescription(offer);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      if (this.peerSessionId === peerSessionId) {
        this.sendSignal({
          type: "rtc_answer",
          toUserId: hostUserId,
          peerSessionId,
          payload: answer,
        });
      }
    } catch {
      this.scheduleRetry();
    }
  }

  private bindControlChannel(channel: RTCDataChannel) {
    channel.addEventListener("open", () => {
      this.clearRttTimer();
      this.rttTimer = window.setInterval(() => {
        if (channel.readyState === "open") {
          channel.send(JSON.stringify({ type: "rtt_ping", t: performance.now() }));
        }
      }, RTT_PING_INTERVAL_MS);
    });
    channel.addEventListener("message", (event) => {
      if (typeof event.data !== "string") {
        return;
      }
      try {
        const msg = JSON.parse(event.data) as RoomControlMessage;
        if (msg.type === "rtt_pong" && Number.isFinite(msg.t)) {
          this.callbacks.onRtt(Math.max(0, Math.round(performance.now() - msg.t)));
        }
      } catch { /* ignore */ }
    });
    channel.addEventListener("close", () => this.clearRttTimer());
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
}
