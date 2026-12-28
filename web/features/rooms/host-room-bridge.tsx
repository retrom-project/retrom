"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, result } from "@/lib/api/client";
import type {
  LaunchEnvelopeV1,
  PlayerRuntimeV1,
  RuntimeStateV1,
  RuntimeVideoModeV1,
} from "@/features/player/runtime/contract";
import type { Schema } from "@/lib/api/types";
import { useToast } from "@/components/toast-provider";
import { RoomPanel } from "./room-panel";
import { RoomStatsOverlay } from "./room-stats-overlay";
import { useRoomSocket } from "./use-room-socket";
import {
  RoomHostWebRTCManager,
  type BitratePreset,
  type HostPeerDiagnostics,
} from "./webrtc-host";
import type { RoomStreamStats, VideoCodecPreference } from "./webrtc-stats";
import type { RoomWSMessage } from "./protocol";

type Props = {
  roomId: string | null;
  currentUserId: string;
  runtime: PlayerRuntimeV1 | null;
  runtimeState: RuntimeStateV1;
  videoMode: RuntimeVideoModeV1;
  open: boolean;
  onClosePanel: () => void;
  onRoomClosed: () => void;
  onRemotePortsChange?: (ports: number[]) => void;
};

function readRoomIdFromUrl(runId: string): string | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }
  try {
    const url = new URL(window.location.href);
    if (!url.pathname.endsWith(`/play/${encodeURIComponent(runId)}`)) {
      return undefined;
    }
    return url.searchParams.get("roomId") || undefined;
  } catch {
    return undefined;
  }
}

function syncRoomIdInUrl(nextRoomId: string | null) {
  if (typeof window === "undefined") {
    return;
  }
  try {
    const url = new URL(window.location.href);
    const current = url.searchParams.get("roomId");
    if (nextRoomId === current) {
      return;
    }
    if (nextRoomId) {
      url.searchParams.set("roomId", nextRoomId);
    } else {
      url.searchParams.delete("roomId");
    }
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  } catch { /* Ignore non-standard locations in tests. */ }
}

async function findOpenRoomForRun(runId: string, gameId: string): Promise<string | null> {
  try {
    const data = result(await api.GET("/api/v1/rooms", { params: { query: { gameId } } }));
    const match = data.items.find((item) => item.hostRunId === runId && item.status === "open");
    return match?.id ?? null;
  } catch {
    return null;
  }
}

async function createOrAttachRoom(runId: string, gameId: string): Promise<string> {
  try {
    const created = result(await api.POST("/api/v1/rooms", { body: { runId, visibility: "friends" } }));
    return created.id;
  } catch (failure: unknown) {
    if (failure instanceof ApiError && failure.status === 409) {
      const existingId = await findOpenRoomForRun(runId, gameId);
      if (existingId) {
        return existingId;
      }
    }
    throw failure;
  }
}

export function usePlayerHostRoom(
  run: Pick<Schema<"Run">, "id" | "gameId" | "purpose">,
  envelope: LaunchEnvelopeV1,
  initialRoomId: string | undefined,
  reportError: (message: string) => void,
) {
  const [roomId, setRoomId] = useState<string | null>(() => initialRoomId ?? readRoomIdFromUrl(run.id) ?? null);
  const [open, setOpen] = useState(Boolean(initialRoomId));
  const [closedRoomId, setClosedRoomId] = useState<string | null>(null);
  const [prevScope, setPrevScope] = useState({ runId: run.id, initialRoomId });
  if (prevScope.runId !== run.id || prevScope.initialRoomId !== initialRoomId) {
    const runChanged = prevScope.runId !== run.id;
    setPrevScope({ runId: run.id, initialRoomId });
    if (runChanged) {
      setRoomId(initialRoomId ?? readRoomIdFromUrl(run.id) ?? null);
      setOpen(Boolean(initialRoomId));
      setClosedRoomId(null);
    } else if (initialRoomId && initialRoomId !== roomId && initialRoomId !== closedRoomId) {
      setRoomId(initialRoomId);
      setOpen(true);
    }
  }

  const supported = run.purpose === "play" && Boolean(envelope.runtime.capabilities.multiplayer?.mediaStream);
  const roomIdRef = useRef<string | null>(roomId);
  const activeRunIdRef = useRef(run.id);
  const mountedRef = useRef(true);
  const mutationGenRef = useRef(0);
  const creatingRef = useRef(false);
  const recoveryPromiseRef = useRef<Promise<string | null> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    roomIdRef.current = roomId;
  }, [roomId]);

  useEffect(() => {
    if (activeRunIdRef.current !== run.id) {
      activeRunIdRef.current = run.id;
      mutationGenRef.current += 1;
      creatingRef.current = false;
    }
  }, [run.id]);

  useEffect(() => {
    if (!supported || initialRoomId || roomIdRef.current) {
      recoveryPromiseRef.current = null;
      return;
    }
    let cancelled = false;
    const gen = mutationGenRef.current;
    const targetRunId = run.id;
    const promise = findOpenRoomForRun(run.id, run.gameId);
    recoveryPromiseRef.current = promise;
    void promise.then((foundId) => {
      if (recoveryPromiseRef.current === promise) {
        recoveryPromiseRef.current = null;
      }
      if (
        cancelled ||
        !mountedRef.current ||
        activeRunIdRef.current !== targetRunId ||
        !foundId ||
        mutationGenRef.current !== gen ||
        roomIdRef.current
      ) {
        return;
      }
      roomIdRef.current = foundId;
      setRoomId(foundId);
      setClosedRoomId(null);
      syncRoomIdInUrl(foundId);
    });
    return () => {
      cancelled = true;
      if (recoveryPromiseRef.current === promise) {
        recoveryPromiseRef.current = null;
      }
    };
  }, [supported, initialRoomId, run.id, run.gameId]);

  const attachRoom = useCallback((nextRoomId: string, openPanel: boolean) => {
    mutationGenRef.current += 1;
    roomIdRef.current = nextRoomId;
    setClosedRoomId(null);
    setRoomId(nextRoomId);
    syncRoomIdInUrl(nextRoomId);
    if (openPanel) {
      setOpen(true);
    }
  }, []);

  const closePanel = useCallback(() => setOpen(false), []);
  const onRoomClosed = useCallback(() => {
    const closingId = roomIdRef.current;
    mutationGenRef.current += 1;
    roomIdRef.current = null;
    if (closingId) {
      setClosedRoomId(closingId);
    }
    setOpen(false);
    setRoomId(null);
    syncRoomIdInUrl(null);
  }, []);

  const openOrCreateRoom = useCallback(async () => {
    if (roomIdRef.current) {
      setOpen((prev) => !prev);
      return;
    }
    if (creatingRef.current) {
      return;
    }
    creatingRef.current = true;
    const targetRunId = run.id;
    const gen = mutationGenRef.current;
    const isStillActive = () => mountedRef.current && activeRunIdRef.current === targetRunId;
    try {
      const recovered = recoveryPromiseRef.current ? await recoveryPromiseRef.current : null;
      if (!isStillActive()) {
        return;
      }
      const nextRoomId =
        recovered && mutationGenRef.current === gen
          ? recovered
          : await createOrAttachRoom(targetRunId, run.gameId);
      if (isStillActive()) {
        attachRoom(nextRoomId, true);
      }
    } catch (failure: unknown) {
      if (isStillActive()) {
        reportError(failure instanceof Error ? failure.message : "创建联机房间失败。");
      }
    } finally {
      creatingRef.current = false;
    }
  }, [run.id, run.gameId, attachRoom, reportError]);

  const onRoom = supported ? () => { void openOrCreateRoom(); } : undefined;
  return {
    roomId,
    open,
    active: Boolean(roomId),
    onRoom,
    closePanel,
    onRoomClosed,
  };
}

export function HostRoomBridge(props: Props) {
  const { roomId, currentUserId, runtime, runtimeState, videoMode, open, onClosePanel, onRoomClosed, onRemotePortsChange } = props;
  const pixelated = videoMode === "pixel" || videoMode === "sharp-bilinear";
  const [peers, setPeers] = useState<HostPeerDiagnostics[]>([]);
  const [bitratePreset, setBitratePreset] = useState<BitratePreset>("standard");
  const [codecPreference, setCodecPreference] = useState<VideoCodecPreference>("auto");
  const [statsOpen, setStatsOpen] = useState(false);
  const [streamStats, setStreamStats] = useState<RoomStreamStats[]>([]);
  const managerRef = useRef<RoomHostWebRTCManager | null>(null);
  const managerScopeRef = useRef<{ roomId: string; runtime: PlayerRuntimeV1 } | null>(null);
  const emuFrameSampleRef = useRef<{ frames: number; atMs: number } | null>(null);
  const pendingConnectRequestsRef = useRef<Map<string, RoomWSMessage>>(new Map());
  const latestRoomRef = useRef<Schema<"Room"> | null>(null);
  const latestIceConfigRef = useRef<Schema<"RoomIceConfig"> | null>(null);
  const latestPixelatedRef = useRef(pixelated);
  const { notify } = useToast();

  const handleSignal = useCallback((message: RoomWSMessage) => {
    if (managerRef.current) {
      void managerRef.current.handleSignal(message);
      return;
    }
    if (message.type === "peer_connect_request" && message.targetUserId && message.peerSessionId) {
      pendingConnectRequestsRef.current.set(message.targetUserId, message);
    }
  }, []);

  const socket = useRoomSocket(roomId, handleSignal);

  useEffect(() => {
    latestIceConfigRef.current = socket.iceConfig;
    if (socket.iceConfig) {
      managerRef.current?.setIceConfig(socket.iceConfig);
    }
  }, [socket.iceConfig]);

  useEffect(() => {
    latestRoomRef.current = socket.room;
    if (socket.room) {
      managerRef.current?.updateRoom(socket.room);
    }
    if (!onRemotePortsChange) { return; }
    if (!roomId || !socket.room) {
      onRemotePortsChange([]);
      return;
    }
    const remote = new Set<number>();
    for (const seat of socket.room.seats.ports) {
      if (seat.userId && seat.userId !== currentUserId) {
        remote.add(seat.port);
      }
    }
    if (socket.room.seats.p1HandoffUserId && socket.room.seats.p1HandoffUserId !== currentUserId) {
      remote.add(0);
    }
    onRemotePortsChange([...remote].sort((a, b) => a - b));
  }, [roomId, socket.room, currentUserId, onRemotePortsChange]);

  useEffect(() => {
    latestPixelatedRef.current = pixelated;
    managerRef.current?.setVideoPixelated(pixelated);
  }, [pixelated]);

  useEffect(() => {
    if (socket.closedReason) {
      notify({ tone: "warn", message: "联机房间已关闭。" });
      onRoomClosed();
    }
  }, [socket.closedReason, notify, onRoomClosed]);

  useEffect(() => {
    if (!roomId) {
      pendingConnectRequestsRef.current.clear();
      managerRef.current?.dispose();
      managerRef.current = null;
      managerScopeRef.current = null;
      return;
    }
    const ready = runtimeState === "RUNNING" || runtimeState === "PAUSED";
    if (!runtime || !ready) {
      return;
    }
    if (
      managerRef.current &&
      managerScopeRef.current?.roomId === roomId &&
      managerScopeRef.current?.runtime === runtime
    ) {
      return;
    }
    if (managerRef.current) {
      pendingConnectRequestsRef.current.clear();
      managerRef.current.dispose();
      managerRef.current = null;
      managerScopeRef.current = null;
    }
    let cancelled = false;
    void (async () => {
      try {
        // Omit explicit fps so canvas.captureStream() captures 1:1 on each emulator frame
        // without Blink's 16.67ms timer beat-aliasing dropping jittered 60fps frames.
        const handle = await runtime.captureMediaStream?.();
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
        manager.setVideoPixelated(latestPixelatedRef.current);
        manager.setIceConfig(latestIceConfigRef.current);
        if (latestRoomRef.current) {
          manager.updateRoom(latestRoomRef.current);
        }
        managerRef.current = manager;
        managerScopeRef.current = { roomId, runtime };
        const queued = [...pendingConnectRequestsRef.current.values()];
        pendingConnectRequestsRef.current.clear();
        for (const req of queued) {
          void manager.handleSignal(req);
        }
      } catch {
        notify({ tone: "bad", message: "初始化联机推流失败。" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [roomId, runtime, runtimeState, socket.sendSignal, notify]);

  useEffect(() => {
    const pending = pendingConnectRequestsRef.current;
    return () => {
      pending.clear();
      managerRef.current?.dispose();
      managerRef.current = null;
      managerScopeRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!roomId || !statsOpen) {
      emuFrameSampleRef.current = null;
      return;
    }
    let cancelled = false;
    const poll = () => {
      const emuFps = sampleNativeEmuFps(runtime, emuFrameSampleRef);
      void managerRef.current?.collectStats(emuFps).then((next) => {
        if (!cancelled) { setStreamStats(next); }
      });
    };
    poll();
    const timer = window.setInterval(poll, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [roomId, statsOpen, runtime]);

  const handleBitrateChange = useCallback((preset: BitratePreset) => {
    setBitratePreset(preset);
    managerRef.current?.setBitratePreset(preset);
  }, []);

  const handleCodecChange = useCallback((preference: VideoCodecPreference) => {
    setCodecPreference(preference);
    managerRef.current?.setCodecPreference(preference);
  }, []);

  const handleCloseRoom = useCallback(async () => {
    if (roomId) {
      try {
        await api.DELETE("/api/v1/rooms/{roomId}", { params: { path: { roomId } } });
      } catch { /* Best-effort close. */ }
    }
    managerRef.current?.dispose();
    managerRef.current = null;
    managerScopeRef.current = null;
    onRoomClosed();
  }, [roomId, onRoomClosed]);

  if (!roomId || !socket.room) {
    return null;
  }

  return (
    <>
      <RoomStatsOverlay
        open={statsOpen}
        title="房主推流监测"
        items={streamStats}
        emptyMessage="暂无已连接的客机，客机入房后将实时显示推流码率、帧率与声音指标。"
        onOpen={() => setStatsOpen(true)}
        onClose={() => setStatsOpen(false)}
      />
      {open ? (
        <div className="room-panel-overlay">
          <button className="room-panel-backdrop" aria-label="关闭联机面板" onClick={onClosePanel} />
          <RoomPanel
            room={socket.room}
            currentUserId={currentUserId}
            isHost
            peers={peers}
            bitratePreset={bitratePreset}
            codecPreference={codecPreference}
            statsOpen={statsOpen}
            onToggleStats={() => setStatsOpen((prev) => !prev)}
            onBitrateChange={handleBitrateChange}
            onCodecChange={handleCodecChange}
            onRoomUpdated={socket.setRoom}
            onCloseRoom={handleCloseRoom}
            onClosePanel={onClosePanel}
          />
        </div>
      ) : null}
    </>
  );
}

function sampleNativeEmuFps(
  runtime: PlayerRuntimeV1 | null,
  sampleRef: React.RefObject<{ frames: number; atMs: number } | null>,
): number | null {
  const count = runtime?.getFrameCount?.();
  if (typeof count !== "number" || !Number.isFinite(count)) {
    return null;
  }
  const now = performance.now();
  const prev = sampleRef.current;
  sampleRef.current = { frames: count, atMs: now };
  if (!prev || now <= prev.atMs || count < prev.frames) {
    return null;
  }
  return Number((((count - prev.frames) * 1000) / (now - prev.atMs)).toFixed(1));
}
