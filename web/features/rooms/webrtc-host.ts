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
  type RoomControlMessage,
  type RoomWSMessage,
} from "./protocol";

const WATCHDOG_INTERVAL_MS = 500;
const INPUT_SILENCE_RELEASE_MS = 1500;

export type BitratePreset = "low" | "standard" | "high";

const PLAYER_BITRATE_BPS: Record<BitratePreset, number> = {
  low: 1_500_000,
  standard: 3_500_000,
  high: 6_000_000,
};

const SPECTATOR_BITRATE_BPS = 1_800_000;

export type HostPeerDiagnostics = {
  userId: string;
  role: "player" | "spectator";
  state: RTCIceConnectionState;
  rttMs: number | null;
};

type HostPeerEntry = {
  userId: string;
  peerSessionId: string;
  role: "player" | "spectator";
  pc: RTCPeerConnection;
  inputChannel: RTCDataChannel | null;
  controlChannel: RTCDataChannel | null;
  offerSent: boolean;
  remoteDescriptionSet: boolean;
  outgoingIceCandidates: RTCIceCandidateInit[];
  pendingIceCandidates: RTCIceCandidateInit[];
  lastSeq: number | null;
  lastInputAtMs: number;
  hasActiveInput: boolean;
  assignedPort: number | null;
  rttMs: number | null;
};

export class RoomHostWebRTCManager {
  private readonly peers = new Map<string, HostPeerEntry>();
  private room: Schema<"Room"> | null = null;
  private iceServers: RTCIceServer[] = [];
  private bitratePreset: BitratePreset = "standard";
  private watchdogTimer: number | null = null;
  private disposed = false;

  constructor(
    private readonly mediaHandle: RuntimeMediaStreamHandleV1,
    private readonly multiplayerInput: RuntimeMultiplayerInputV1 | null,
    private readonly sendSignal: (message: RoomWSMessage) => boolean,
    private readonly onPeersChanged?: (peers: HostPeerDiagnostics[]) => void,
  ) {
    this.watchdogTimer = window.setInterval(this.runWatchdog, WATCHDOG_INTERVAL_MS);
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

  updateRoom(room: Schema<"Room">) {
    this.room = room;
    for (const entry of this.peers.values()) {
      const nextPort = resolveEffectivePort(room, entry.userId);
      const nextRole: "player" | "spectator" = nextPort !== null ? "player" : "spectator";
      if (entry.assignedPort !== null && entry.assignedPort !== nextPort) {
        this.multiplayerInput?.releasePort(entry.assignedPort);
        entry.hasActiveInput = false;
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
      await entry.pc.setRemoteDescription(message.payload as RTCSessionDescriptionInit);
      if (this.peers.get(entry.userId) !== entry) {
        return;
      }
      entry.remoteDescriptionSet = true;
      await this.flushPendingIce(entry);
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
      inputChannel: null,
      controlChannel: null,
      offerSent: false,
      remoteDescriptionSet: false,
      outgoingIceCandidates: [],
      pendingIceCandidates: [],
      lastSeq: null,
      lastInputAtMs: performance.now(),
      hasActiveInput: false,
      assignedPort,
      rttMs: null,
    };
    this.peers.set(userId, entry);

    for (const track of this.mediaHandle.stream.getTracks()) {
      pc.addTrack(track, this.mediaHandle.stream);
    }

    const inputChannel = pc.createDataChannel("input", { ordered: false, maxRetransmits: 0 });
    inputChannel.binaryType = "arraybuffer";
    entry.inputChannel = inputChannel;
    inputChannel.addEventListener("message", (event) => {
      if (event.data instanceof ArrayBuffer) {
        this.handleInputPacket(entry, event.data);
      }
    });
    inputChannel.addEventListener("close", () => this.releaseEntryPort(entry));

    const controlChannel = pc.createDataChannel("control", { ordered: true });
    entry.controlChannel = controlChannel;
    controlChannel.addEventListener("message", (event) => {
      if (typeof event.data === "string") {
        this.handleControlMessage(entry, event.data);
      }
    });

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

    try {
      const offer = await pc.createOffer();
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
        entry.controlChannel.send(JSON.stringify({ type: "rtt_pong", t: msg.t }));
      }
    } catch { /* Ignore malformed control messages. */ }
  }

  private async applyBitrate(entry: HostPeerEntry) {
    const maxBitrate = entry.role === "player" ? PLAYER_BITRATE_BPS[this.bitratePreset] : SPECTATOR_BITRATE_BPS;
    const maxFramerate = entry.role === "player" ? 60 : 30;
    for (const sender of entry.pc.getSenders()) {
      if (sender.track?.kind !== "video") {
        continue;
      }
      try {
        const params = sender.getParameters();
        if (!params.encodings || params.encodings.length === 0) {
          params.encodings = [{}];
        }
        params.encodings[0].maxBitrate = maxBitrate;
        params.encodings[0].maxFramerate = maxFramerate;
        await sender.setParameters(params);
      } catch { /* Browser may restrict setParameters before negotiation completes. */ }
    }
  }

  private readonly runWatchdog = () => {
    const now = performance.now();
    for (const entry of this.peers.values()) {
      if (entry.hasActiveInput && now - entry.lastInputAtMs > INPUT_SILENCE_RELEASE_MS) {
        this.releaseEntryPort(entry);
      }
    }
  };

  private releaseEntryPort(entry: HostPeerEntry) {
    if (entry.assignedPort !== null) {
      this.multiplayerInput?.releasePort(entry.assignedPort);
    }
    entry.hasActiveInput = false;
  }

  private closePeer(userId: string) {
    const entry = this.peers.get(userId);
    if (!entry) {
      return;
    }
    this.peers.delete(userId);
    this.releaseEntryPort(entry);
    try { entry.inputChannel?.close(); } catch { /* ignore */ }
    try { entry.controlChannel?.close(); } catch { /* ignore */ }
    try { entry.pc.close(); } catch { /* ignore */ }
    this.emitPeers();
  }

  private emitPeers() {
    if (!this.onPeersChanged) {
      return;
    }
    const list: HostPeerDiagnostics[] = [];
    for (const entry of this.peers.values()) {
      list.push({
        userId: entry.userId,
        role: entry.role,
        state: entry.pc.iceConnectionState,
        rttMs: entry.rttMs,
      });
    }
    this.onPeersChanged(list);
  }
}
