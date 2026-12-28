"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, result } from "@/lib/api/client";
import type { Schema } from "@/lib/api/types";
import { roomWebSocketURL, type RoomWSMessage } from "./protocol";

const HEARTBEAT_INTERVAL_MS = 25_000;
const INITIAL_RECONNECT_MS = 1000;
const MAX_RECONNECT_MS = 8000;
const TERMINAL_CLOSE_CODES = new Set([4001, 4002, 4003]);

export type RoomSocketState = {
  room: Schema<"Room"> | null;
  iceConfig: Schema<"RoomIceConfig"> | null;
  connected: boolean;
  reconnecting: boolean;
  closedReason: string | null;
  sendSignal: (message: RoomWSMessage) => boolean;
  refreshIceConfig: () => Promise<Schema<"RoomIceConfig"> | null>;
  setRoom: (room: Schema<"Room">) => void;
};

type SocketDataState = {
  ownerRoomId: string | null;
  room: Schema<"Room"> | null;
  iceConfig: Schema<"RoomIceConfig"> | null;
  connected: boolean;
  reconnecting: boolean;
  closedReason: string | null;
};

const EMPTY_SOCKET_STATE: SocketDataState = {
  ownerRoomId: null,
  room: null,
  iceConfig: null,
  connected: false,
  reconnecting: false,
  closedReason: null,
};

export function useRoomSocket(
  roomId: string | null,
  onSignal: (message: RoomWSMessage) => void,
): RoomSocketState {
  const [state, setState] = useState<SocketDataState>(EMPTY_SOCKET_STATE);

  const socketRef = useRef<WebSocket | null>(null);
  const onSignalRef = useRef(onSignal);
  useEffect(() => {
    onSignalRef.current = onSignal;
  }, [onSignal]);

  const patchForRoom = useCallback(
    (targetRoomId: string, patch: Partial<Omit<SocketDataState, "ownerRoomId">>) => {
      setState((prev) =>
        prev.ownerRoomId === targetRoomId
          ? { ...prev, ...patch }
          : { ...EMPTY_SOCKET_STATE, ownerRoomId: targetRoomId, ...patch },
      );
    },
    [],
  );

  const sendSignal = useCallback((message: RoomWSMessage): boolean => {
    const ws = socketRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    ws.send(JSON.stringify(message));
    return true;
  }, []);

  const refreshIceConfig = useCallback(async () => {
    if (!roomId) {
      return null;
    }
    try {
      const next = result(
        await api.POST("/api/v1/rooms/{roomId}/ice-config", {
          params: { path: { roomId } },
        }),
      );
      patchForRoom(roomId, { iceConfig: next });
      return next;
    } catch {
      return null;
    }
  }, [roomId, patchForRoom]);

  const setRoom = useCallback(
    (nextRoom: Schema<"Room">) => {
      if (!roomId) {
        return;
      }
      patchForRoom(roomId, { room: nextRoom });
    },
    [roomId, patchForRoom],
  );

  useEffect(() => {
    if (!roomId) {
      return;
    }
    let disposed = false;
    let backoffMs = INITIAL_RECONNECT_MS;
    let reconnectTimer: number | null = null;
    let heartbeatTimer: number | null = null;

    const clearTimers = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (heartbeatTimer !== null) {
        window.clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const scheduleReconnect = () => {
      if (disposed) {
        return;
      }
      patchForRoom(roomId, { reconnecting: true });
      const delay = backoffMs;
      backoffMs = Math.min(MAX_RECONNECT_MS, backoffMs * 2);
      reconnectTimer = window.setTimeout(() => void startSession(), delay);
    };

    const openWebSocket = () => {
      if (disposed) {
        return;
      }
      const ws = new WebSocket(roomWebSocketURL(roomId));
      socketRef.current = ws;

      ws.addEventListener("open", () => {
        if (disposed) {
          ws.close();
          return;
        }
        backoffMs = INITIAL_RECONNECT_MS;
        patchForRoom(roomId, { connected: true, reconnecting: false });
        heartbeatTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "ping" }));
          }
        }, HEARTBEAT_INTERVAL_MS);
      });

      ws.addEventListener("message", (event) => {
        if (disposed || typeof event.data !== "string") {
          return;
        }
        let parsed: RoomWSMessage;
        try {
          parsed = JSON.parse(event.data) as RoomWSMessage;
        } catch {
          return;
        }
        if (parsed.type === "room_snapshot") {
          patchForRoom(roomId, {
            ...(parsed.room ? { room: parsed.room } : {}),
            ...(parsed.iceConfig ? { iceConfig: parsed.iceConfig } : {}),
          });
        } else if (parsed.type === "room_updated" && parsed.room) {
          patchForRoom(roomId, { room: parsed.room });
        } else if (parsed.type === "room_closed") {
          patchForRoom(roomId, { closedReason: parsed.reason ?? "ROOM_CLOSED" });
        }
        onSignalRef.current(parsed);
      });

      ws.addEventListener("close", (event) => {
        clearTimers();
        if (socketRef.current === ws) {
          socketRef.current = null;
        }
        if (disposed) {
          return;
        }
        if (TERMINAL_CLOSE_CODES.has(event.code)) {
          patchForRoom(roomId, {
            connected: false,
            reconnecting: false,
            closedReason: event.reason || "ROOM_CLOSED",
          });
          return;
        }
        patchForRoom(roomId, { connected: false });
        scheduleReconnect();
      });
    };

    const startSession = async () => {
      if (disposed) {
        return;
      }
      const probe = await probeRoomAvailability(roomId);
      if (disposed) {
        return;
      }
      if (probe.kind === "closed") {
        patchForRoom(roomId, {
          connected: false,
          reconnecting: false,
          closedReason: probe.reason,
        });
        return;
      }
      if (probe.kind === "open") {
        patchForRoom(roomId, { closedReason: null, room: probe.room });
        openWebSocket();
        return;
      }
      scheduleReconnect();
    };

    void startSession();
    return () => {
      disposed = true;
      clearTimers();
      const ws = socketRef.current;
      socketRef.current = null;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close(1000, "CLIENT_UNMOUNT");
      }
      setState((prev) => (prev.ownerRoomId === roomId ? EMPTY_SOCKET_STATE : prev));
    };
  }, [roomId, patchForRoom]);

  const active = Boolean(roomId) && state.ownerRoomId === roomId;
  return {
    room: active ? state.room : null,
    iceConfig: active ? state.iceConfig : null,
    connected: active && state.connected,
    reconnecting: active && state.reconnecting,
    closedReason: active ? state.closedReason : null,
    sendSignal,
    refreshIceConfig,
    setRoom,
  };
}

type RoomProbeResult =
  | { kind: "open"; room: Schema<"Room"> }
  | { kind: "closed"; reason: string }
  | { kind: "retry" };

async function probeRoomAvailability(roomId: string): Promise<RoomProbeResult> {
  try {
    const res = await api.GET("/api/v1/rooms/{roomId}", {
      params: { path: { roomId } },
    });
    if (res.data) {
      if (res.data.status !== "open") {
        return { kind: "closed", reason: "ROOM_CLOSED" };
      }
      return { kind: "open", room: res.data };
    }
    const status = res.response.status;
    if (status === 404 || status === 410) {
      return { kind: "closed", reason: "ROOM_CLOSED" };
    }
    if (status === 403) {
      return { kind: "closed", reason: "FORBIDDEN" };
    }
    return { kind: "retry" };
  } catch {
    return { kind: "retry" };
  }
}
