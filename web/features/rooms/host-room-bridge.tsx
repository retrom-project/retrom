"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, result } from "@/lib/api/client";
import type { LaunchEnvelopeV1, PlayerRuntimeV1, RuntimeStateV1 } from "@/features/player/runtime/contract";
import type { Schema } from "@/lib/api/types";
import { useToast } from "@/components/toast-provider";
import { RoomPanel } from "./room-panel";
import { useRoomSocket } from "./use-room-socket";
import {
  RoomHostWebRTCManager,
  type BitratePreset,
  type HostPeerDiagnostics,
} from "./webrtc-host";
import type { RoomWSMessage } from "./protocol";

type Props = {
  roomId: string | null;
  currentUserId: string;
  runtime: PlayerRuntimeV1 | null;
  runtimeState: RuntimeStateV1;
  open: boolean;
  onClosePanel: () => void;
  onRoomClosed: () => void;
};

export function usePlayerHostRoom(
  run: Pick<Schema<"Run">, "id" | "purpose">,
  envelope: LaunchEnvelopeV1,
  initialRoomId: string | undefined,
  reportError: (message: string) => void,
) {
  const [roomId, setRoomId] = useState<string | null>(initialRoomId ?? null);
  const [open, setOpen] = useState(Boolean(initialRoomId));
  const supported = run.purpose === "play" && Boolean(envelope.runtime.capabilities.multiplayer?.mediaStream);
  const onRoom = supported
    ? () => {
        if (roomId) {
          setOpen((prev) => !prev);
          return;
        }
        void api
          .POST("/api/v1/rooms", { body: { runId: run.id, visibility: "friends" } })
          .then((res) => {
            const created = result(res);
            setRoomId(created.id);
            setOpen(true);
          })
          .catch((failure: unknown) => reportError(failure instanceof Error ? failure.message : "创建联机房间失败。"));
      }
    : undefined;
  return {
    roomId,
    open,
    active: Boolean(roomId),
    onRoom,
    closePanel: () => setOpen(false),
    onRoomClosed: () => {
      setOpen(false);
      setRoomId(null);
    },
  };
}

export function HostRoomBridge(props: Props) {
  const { roomId, currentUserId, runtime, runtimeState, open, onClosePanel, onRoomClosed } = props;
  const [peers, setPeers] = useState<HostPeerDiagnostics[]>([]);
  const [bitratePreset, setBitratePreset] = useState<BitratePreset>("standard");
  const managerRef = useRef<RoomHostWebRTCManager | null>(null);
  const { notify } = useToast();

  const handleSignal = useCallback((message: RoomWSMessage) => {
    void managerRef.current?.handleSignal(message);
  }, []);

  const socket = useRoomSocket(roomId, handleSignal);

  useEffect(() => {
    if (socket.iceConfig) {
      managerRef.current?.setIceConfig(socket.iceConfig);
    }
  }, [socket.iceConfig]);

  useEffect(() => {
    if (socket.room) {
      managerRef.current?.updateRoom(socket.room);
    }
  }, [socket.room]);

  useEffect(() => {
    if (socket.closedReason) {
      notify({ tone: "warn", message: "联机房间已关闭。" });
      onRoomClosed();
    }
  }, [socket.closedReason, notify, onRoomClosed]);

  useEffect(() => {
    const ready = runtimeState === "RUNNING" || runtimeState === "PAUSED";
    if (!roomId || !runtime || !ready || managerRef.current) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const handle = await runtime.captureMediaStream?.({ fps: 60 });
        if (cancelled) {
          handle?.stop();
          return;
        }
        if (!handle) {
          notify({ tone: "bad", message: "当前游戏核心不支持画面推流。" });
          return;
        }
        const input = runtime.getMultiplayerInput?.() ?? null;
        const manager = new RoomHostWebRTCManager(handle, input, socket.sendSignal, setPeers);
        manager.setIceConfig(socket.iceConfig);
        if (socket.room) {
          manager.updateRoom(socket.room);
        }
        managerRef.current = manager;
      } catch {
        notify({ tone: "bad", message: "初始化联机推流失败。" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [roomId, runtime, runtimeState, socket.sendSignal, socket.iceConfig, socket.room, notify]);

  useEffect(() => {
    return () => {
      managerRef.current?.dispose();
      managerRef.current = null;
    };
  }, []);

  const handleBitrateChange = useCallback((preset: BitratePreset) => {
    setBitratePreset(preset);
    managerRef.current?.setBitratePreset(preset);
  }, []);

  const handleCloseRoom = useCallback(async () => {
    if (roomId) {
      try {
        await api.DELETE("/api/v1/rooms/{roomId}", { params: { path: { roomId } } });
      } catch { /* Best-effort close. */ }
    }
    managerRef.current?.dispose();
    managerRef.current = null;
    onRoomClosed();
  }, [roomId, onRoomClosed]);

  if (!roomId || !open || !socket.room) {
    return null;
  }

  return (
    <div className="room-panel-overlay">
      <button className="room-panel-backdrop" aria-label="关闭联机面板" onClick={onClosePanel} />
      <RoomPanel
        room={socket.room}
        currentUserId={currentUserId}
        isHost
        peers={peers}
        bitratePreset={bitratePreset}
        onBitrateChange={handleBitrateChange}
        onRoomUpdated={socket.setRoom}
        onCloseRoom={handleCloseRoom}
        onClosePanel={onClosePanel}
      />
    </div>
  );
}
