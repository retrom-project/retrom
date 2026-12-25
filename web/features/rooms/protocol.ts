import type { Schema } from "@/lib/api/types";
import type { RuntimeStandardGamepadStateV1 } from "@/features/player/runtime/contract";

export const INPUT_PROTOCOL_VERSION = 1;
export const INPUT_MSG_GAMEPAD = 1;
export const INPUT_MSG_RELEASE = 2;
export const INPUT_MSG_HEARTBEAT = 3;
export const INPUT_PACKET_BYTES = 20;

export type DecodedRemoteInputPacket = {
  type: number;
  seq: number;
  state: RuntimeStandardGamepadStateV1;
  sentAtMs: number;
};

export type RoomWSMessage = {
  type:
    | "ping"
    | "pong"
    | "room_snapshot"
    | "room_updated"
    | "room_closed"
    | "peer_ready"
    | "peer_connect_request"
    | "rtc_offer"
    | "rtc_answer"
    | "rtc_ice";
  room?: Schema<"Room">;
  iceConfig?: Schema<"RoomIceConfig">;
  fromUserId?: string;
  toUserId?: string;
  targetUserId?: string;
  peerSessionId?: string;
  role?: "player" | "spectator";
  payload?: unknown;
  reason?: string;
};

export type RoomVideoStyle = {
  pixelated: boolean;
  displayAspect?: number | null;
  chromaAligned2x?: boolean | null;
};

export type PeerRouteHint = {
  localType: string | null;
  remoteType: string | null;
  route: "lan_direct" | "p2p_direct" | "relay" | null;
};

export type RoomControlMessage =
  | { type: "rtt_ping"; t: number; routeHint?: PeerRouteHint | null }
  | {
      type: "rtt_pong";
      t: number;
      encMs?: number;
      pixelated?: boolean;
      displayAspect?: number | null;
      chromaAligned2x?: boolean | null;
      routeHint?: PeerRouteHint | null;
    }
  | ({ type: "video_style" } & RoomVideoStyle);

export function createPeerSessionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function roomWebSocketURL(roomId: string): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/api/v1/rooms/${encodeURIComponent(roomId)}/ws`;
}

export function encodeRemoteInputPacket(
  type: number,
  seq: number,
  state: RuntimeStandardGamepadStateV1,
  sentAtMs: number,
): ArrayBuffer {
  const buffer = new ArrayBuffer(INPUT_PACKET_BYTES);
  const view = new DataView(buffer);
  view.setUint8(0, INPUT_PROTOCOL_VERSION);
  view.setUint8(1, type & 0xff);
  view.setUint16(2, seq & 0xffff, true);
  view.setUint32(4, state.buttonsMask >>> 0, true);
  for (let i = 0; i < 4; i++) {
    const raw = state.axes[i] ?? 0;
    const clamped = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
    view.setInt16(8 + i * 2, Math.round(clamped * 32767), true);
  }
  view.setUint32(16, Math.trunc(sentAtMs) >>> 0, true);
  return buffer;
}

export function decodeRemoteInputPacket(buffer: ArrayBuffer): DecodedRemoteInputPacket | null {
  if (buffer.byteLength !== INPUT_PACKET_BYTES) {
    return null;
  }
  const view = new DataView(buffer);
  if (view.getUint8(0) !== INPUT_PROTOCOL_VERSION) {
    return null;
  }
  const type = view.getUint8(1);
  const seq = view.getUint16(2, true);
  const buttonsMask = view.getUint32(4, true);
  const axes: [number, number, number, number] = [
    view.getInt16(8, true) / 32767,
    view.getInt16(10, true) / 32767,
    view.getInt16(12, true) / 32767,
    view.getInt16(14, true) / 32767,
  ];
  const sentAtMs = view.getUint32(16, true);
  return { type, seq, state: { buttonsMask, axes }, sentAtMs };
}

/** Returns true when `next` is strictly newer than `prev` in uint16 modular space. */
export function isNewerSequence(next: number, prev: number | null): boolean {
  if (prev === null) {
    return true;
  }
  const diff = (next - prev) & 0xffff;
  return diff > 0 && diff < 0x8000;
}

export function resolveEffectivePort(room: Schema<"Room">, userId: string): number | null {
  if (room.seats.p1HandoffUserId === userId) {
    return 0;
  }
  const seat = room.seats.ports.find((entry) => entry.userId === userId);
  return seat ? seat.port : null;
}

export function toRTCIceServers(config: Schema<"RoomIceConfig"> | null): RTCIceServer[] {
  if (!config) {
    return [];
  }
  return config.iceServers.map((item) => ({
    urls: item.urls,
    ...(item.username ? { username: item.username } : {}),
    ...(item.credential ? { credential: item.credential } : {}),
  }));
}
