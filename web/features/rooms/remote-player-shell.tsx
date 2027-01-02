"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/features/auth/auth-provider";
import { api, result } from "@/lib/api/client";
import { resolveRemoteKeyMap } from "@/lib/control-guide";
import { loadRuntimeCatalog, resolveCoreDisplayName } from "@/lib/runtime-catalog";
import { useInputProfileEditable } from "@/features/input-profiles/use-input-editable";
import { patchInputProfileExtInfo } from "@/features/input-profiles/api";
import { resolveTouchWriteTarget } from "@/features/input-profiles/touch-controls";
import type { RuntimePortInputMappingV1 } from "@/features/input-profiles/types";
import { RemoteControlSheets, useGuestInputConfig } from "./remote-control-sheets";
import { useResource } from "@/lib/use-resource";
import { useWakeLock } from "@/lib/use-wake-lock";
import { useToast } from "@/components/toast-provider";
import { RoomPanel } from "./room-panel";
import { RoomStatsOverlay } from "./room-stats-overlay";
import { useRoomSocket } from "./use-room-socket";
import { RoomGuestWebRTCManager, type GuestDiagnostics, type GuestMediaState } from "./webrtc-guest";
import type { AudioTrackHealth, RoomStreamStats } from "./webrtc-stats";
import { RemoteInputSampler } from "./remote-input-sampler";
import { RemoteVideoSurface } from "./remote-video-canvas";
import { UnseatedSeatNotice } from "./unseated-seat-notice";
import { RemoteTouchGamepad } from "./remote-touch-gamepad";
import { RemotePlayerBar, RemotePlayerOverlay } from "./remote-player-chrome";
import { resolveEffectivePort, type RoomVideoStyle, type RoomWSMessage } from "./protocol";

export function RemotePlayerShell({ roomId }: { roomId: string }) {
  const { context } = useAuth();
  const userId = context?.user?.id ?? "";
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const managerRef = useRef<RoomGuestWebRTCManager | null>(null);
  const inputMappingButtonRef = useRef<HTMLButtonElement | null>(null);

  const [mediaState, setMediaState] = useState<GuestMediaState>("connecting");
  const [diagnostics, setDiagnostics] = useState<GuestDiagnostics | null>(null);
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [videoStyle, setVideoStyle] = useState<RoomVideoStyle>({ pixelated: false, displayAspect: null, chromaAligned2x: null });
  const [panelOpen, setPanelOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [mappingOpen, setMappingOpen] = useState(false);
  const inputEditable = useInputProfileEditable();
  const videoControls = useRemoteVideoControls(videoRef);
  const { notify } = useToast();
  const catalog = useResource(loadRuntimeCatalog);

  const handleSignal = useCallback((message: RoomWSMessage) => {
    void managerRef.current?.handleSignal(message);
  }, []);

  const socket = useRoomSocket(roomId, handleSignal);
  const derived = deriveGuestRoomState(socket, catalog.data, userId, mediaState, rttMs);
  const guestInput = useGuestInputConfig(catalog.data, socket.room, derived.isHost, inputEditable);
  const { coarsePointer, touchEnabled, toggleTouch } = useGuestTouchPreference(
    socket.room,
    guestInput.profiles,
    notify,
  );
  useWakeLock(!socket.closedReason && !derived.isHost && mediaState === "connected");

  useEffect(() => {
    const manager = new RoomGuestWebRTCManager(socket.sendSignal, socket.refreshIceConfig, {
      onStream: videoControls.attachStream,
      onState: setMediaState,
      onRtt: setRttMs,
      onVideoStyle: setVideoStyle,
      onDiagnostics: setDiagnostics,
    });
    managerRef.current = manager;
    return () => {
      manager.dispose();
      managerRef.current = null;
    };
  }, [socket.sendSignal, socket.refreshIceConfig, videoControls.attachStream]);

  useEffect(() => {
    if (socket.iceConfig) {
      managerRef.current?.setIceConfig(socket.iceConfig);
    }
  }, [socket.iceConfig]);

  useEffect(() => {
    if (shouldConnectGuest(socket, derived.isHost)) {
      managerRef.current?.ensureConnected();
    }
  }, [socket, derived.isHost]);

  const inputSuppressed = panelOpen || mappingOpen;
  const setVirtualButton = useRemoteInputSampler(managerRef, {
    enabled: derived.isSeatedGuest,
    suppressed: inputSuppressed,
    remoteKeyMap: derived.remoteKeyMap,
    portMapping: guestInput.portMapping,
  });

  const streamStats = useGuestStreamStats(managerRef, statsOpen && !derived.isHost, videoControls);
  const { joiningSeat, joinSeat } = useQuickJoinSeat(socket, derived.nextFreePort, guestInput.canEdit, notify);

  async function handleCloseAsHost() {
    try {
      await api.DELETE("/api/v1/rooms/{roomId}", { params: { path: { roomId } } });
    } catch { /* Best-effort close. */ }
    router.push("/rooms");
  }

  return (
    <main className={`remote-player-page${videoControls.isFullscreen ? " is-fullscreen" : ""}`}>
      <RemotePlayerBar
        gameTitle={derived.barLabels.title}
        statusLine={derived.barLabels.status}
        nextFreePort={derived.nextFreePort}
        joiningSeat={joiningSeat}
        muted={videoControls.muted}
        statsOpen={statsOpen}
        inputMappingAvailable={guestInput.canEdit}
        inputMappingOpen={mappingOpen}
        inputMappingButtonRef={inputMappingButtonRef}
        touchAvailable={coarsePointer && derived.isSeatedGuest}
        touchEnabled={touchEnabled}
        onBack={() => router.push("/rooms")}
        onQuickJoin={() => void joinSeat()}
        onToggleInputMapping={() => { setMappingOpen((prev) => !prev); blurActiveButton(); }}
        onToggleTouch={() => { toggleTouch(); blurActiveButton(); }}
        onToggleStats={() => { setStatsOpen((prev) => !prev); blurActiveButton(); }}
        onToggleMute={() => { videoControls.toggleMute(); blurActiveButton(); }}
        onToggleFullscreen={() => { videoControls.toggleFullscreen(); blurActiveButton(); }}
        onTogglePanel={() => { setPanelOpen((prev) => !prev); blurActiveButton(); }}
      />

      <RoomStatsOverlay
        visible={!derived.isHost && !socket.closedReason}
        open={statsOpen}
        title="联机串流监测"
        items={streamStats}
        emptyMessage="等待 WebRTC 串流建立后显示实时分辨率、帧率、码率与声音信息。"
        onOpen={() => setStatsOpen(true)}
        onClose={() => setStatsOpen(false)}
      />

      <div className="remote-player-stage" onClick={blurActiveButton}>
        <RemoteVideoSurface
          videoRef={videoRef}
          muted={videoControls.muted}
          pixelated={videoStyle.pixelated && !derived.isHost}
          displayAspect={videoStyle.displayAspect}
          chromaAligned2x={videoStyle.chromaAligned2x}
        />

        <RemoteTouchGamepad
          visible={coarsePointer && touchEnabled && derived.touchRenderable}
          suppressed={inputSuppressed}
          onButtonChange={setVirtualButton}
        />

        <RemoteUnseatedBanner
          socket={socket}
          isHost={derived.isHost}
          mediaState={mediaState}
          effectivePort={derived.effectivePort}
          panelOpen={panelOpen}
          nextFreePort={derived.nextFreePort}
          joiningSeat={joiningSeat}
          onQuickJoin={() => void joinSeat()}
          onOpenPanel={() => { setPanelOpen(true); blurActiveButton(); }}
        />

        <RemotePlayerOverlay
          closedReason={socket.closedReason}
          isHost={derived.isHost}
          hostRunId={derived.hostRunId}
          roomId={roomId}
          mediaState={mediaState}
          diagnostics={diagnostics}
          autoplayBlocked={videoControls.autoplayBlocked}
          onBack={() => router.push("/rooms")}
          onReturnHost={(runId) => router.push(`/play/${runId}?returnTo=%2Frooms&roomId=${roomId}`)}
          onCloseAsHost={() => void handleCloseAsHost()}
          onReconnect={() => void managerRef.current?.reconnectFresh()}
          onUnlock={videoControls.unlockPlayback}
        />
      </div>

      <RemoteControlSheets
        mappingOpen={mappingOpen}
        inputMappingButtonRef={inputMappingButtonRef}
        coreName={derived.coreName}
        room={socket.room}
        guestInput={guestInput}
        onCloseMapping={() => setMappingOpen(false)}
      />

      <RemoteRoomPanelModal
        open={panelOpen}
        socket={socket}
        userId={userId}
        onClose={() => setPanelOpen(false)}
      />
    </main>
  );
}

function RemoteRoomPanelModal({
  open,
  socket,
  userId,
  onClose,
}: {
  open: boolean;
  socket: ReturnType<typeof useRoomSocket>;
  userId: string;
  onClose: () => void;
}) {
  if (!open || !socket.room) {
    return null;
  }
  return (
    <div className="room-panel-overlay">
      <button className="room-panel-backdrop" aria-label="关闭联机面板" onClick={onClose} />
      <RoomPanel
        room={socket.room}
        currentUserId={userId}
        isHost={socket.room.hostUserId === userId}
        onRoomUpdated={socket.setRoom}
        onClosePanel={onClose}
      />
    </div>
  );
}

function deriveGuestRoomState(
  socket: ReturnType<typeof useRoomSocket>,
  catalogData: ReturnType<typeof useResource<Awaited<ReturnType<typeof loadRuntimeCatalog>>>>["data"],
  userId: string,
  mediaState: GuestMediaState,
  rttMs: number | null,
) {
  const isHost = isRoomHost(socket.room, userId);
  const effectivePort = resolveUserPort(socket.room, userId);
  const nextFreePort = findNextFreePort(socket.room, isHost, effectivePort);
  const target = resolveSamplerTarget(socket.room);
  const remoteKeyMap = resolveRemoteKeyMap(catalogData, {
    coreId: socket.room?.coreId ?? "",
    targetId: socket.room?.frozenContext.targetId,
  });
  const coreName = resolveCoreDisplayName(catalogData, socket.room?.coreId ?? "");
  const isSeatedGuest = effectivePort !== null && mediaState === "connected" && !isHost;
  return {
    isHost,
    effectivePort,
    nextFreePort,
    target,
    remoteKeyMap,
    coreName,
    isSeatedGuest,
    touchRenderable: isSeatedGuest && !socket.closedReason,
    hostRunId: socket.room?.hostRunId ?? null,
    barLabels: resolveBarLabels(socket, isHost, effectivePort, rttMs),
  };
}

function useGuestTouchPreference(
  room: ReturnType<typeof useRoomSocket>["room"],
  profiles: ReturnType<typeof useGuestInputConfig>["profiles"],
  notify: ReturnType<typeof useToast>["notify"],
) {
  const coreId = room?.coreId ?? "";
  const gameId = room?.gameId;
  const effective = profiles.effective;
  const defaultEnabled = profiles.touchControls.gamepadEnabled;
  const onEffectiveChange = profiles.setEffective;
  const [coarsePointer, setCoarsePointer] = useState(false);
  const [override, setOverride] = useState<{ key: string; enabled: boolean } | null>(null);
  const scopeKey = `${coreId}:${gameId ?? ""}`;
  const touchEnabled = override?.key === scopeKey ? override.enabled : defaultEnabled;

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const query = window.matchMedia("(any-pointer: coarse)");
    const sync = () => setCoarsePointer(query.matches);
    sync();
    query.addEventListener?.("change", sync);
    return () => query.removeEventListener?.("change", sync);
  }, []);

  const toggleTouch = useCallback(() => {
    const next = !touchEnabled;
    setOverride({ key: scopeKey, enabled: next });
    if (!coreId) { return; }
    const target = resolveTouchWriteTarget(effective, coreId, gameId, "gamepadEnabled");
    void patchInputProfileExtInfo(target.scope, target.scopeKey, { touch: { gamepadEnabled: next } })
      .then((saved) => {
        onEffectiveChange({ ...(effective ?? {}), [saved.scope]: saved });
      })
      .catch(() => {
        notify({ tone: "bad", message: "虚拟手柄偏好已在本局生效，但同步到云端失败，请稍后重试。" });
      });
  }, [touchEnabled, scopeKey, coreId, gameId, effective, onEffectiveChange, notify]);

  return { coarsePointer, touchEnabled, toggleTouch };
}

function resolveSamplerTarget(room: ReturnType<typeof useRoomSocket>["room"]) {
  return {
    providerId: room?.frozenContext.providerId,
    coreId: room?.frozenContext.targetId ?? room?.coreId,
  };
}

function useGuestStreamStats(
  managerRef: React.RefObject<RoomGuestWebRTCManager | null>,
  active: boolean,
  videoControls: { muted: boolean; autoplayBlocked: boolean },
) {
  const [streamStats, setStreamStats] = useState<RoomStreamStats[]>([]);
  useEffect(() => {
    if (!active) { return; }
    let cancelled = false;
    const poll = () => {
      const audioHint: AudioTrackHealth = videoControls.muted
        ? "muted"
        : videoControls.autoplayBlocked ? "blocked" : "active";
      void managerRef.current?.collectStats(audioHint).then((next) => {
        if (!cancelled) { setStreamStats(next ? [next] : []); }
      });
    };
    poll();
    const timer = window.setInterval(poll, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [active, managerRef, videoControls.muted, videoControls.autoplayBlocked]);
  return streamStats;
}

function useQuickJoinSeat(
  socket: ReturnType<typeof useRoomSocket>,
  nextFreePort: number | null,
  canEditInput: boolean,
  notify: ReturnType<typeof useToast>["notify"],
) {
  const [joiningSeat, setJoiningSeat] = useState(false);
  async function joinSeat() {
    if (!socket.room || nextFreePort === null || joiningSeat) { return; }
    setJoiningSeat(true);
    try {
      const updated = result(
        await api.PATCH("/api/v1/rooms/{roomId}", {
          params: { path: { roomId: socket.room.id } },
          body: { version: socket.room.version, action: "claim_seat", port: nextFreePort },
        }),
      );
      socket.setRoom(updated);
      notify({
        tone: "good",
        message: canEditInput
          ? `已入座 ${nextFreePort + 1}P，可点击右上角「自定义按键」查看或调整键位`
          : `已入座 ${nextFreePort + 1}P，现在可以开始操控游戏`,
      });
    } catch (error) {
      notify({ tone: "bad", message: error instanceof Error ? error.message : "入座失败。" });
    } finally {
      setJoiningSeat(false);
      blurActiveButton();
    }
  }
  return { joiningSeat, joinSeat };
}

function useRemoteInputSampler(
  managerRef: React.RefObject<RoomGuestWebRTCManager | null>,
  options: {
    enabled: boolean;
    suppressed: boolean;
    remoteKeyMap?: Readonly<Record<string, number>>;
    portMapping?: RuntimePortInputMappingV1 | null;
  },
) {
  const { enabled, suppressed, remoteKeyMap, portMapping = null } = options;
  const samplerRef = useRef<RemoteInputSampler | null>(null);
  const seqRef = useRef(0);
  const suppressedRef = useRef(suppressed);
  const portMappingRef = useRef<RuntimePortInputMappingV1 | null>(portMapping);

  useEffect(() => {
    if (!enabled) {
      if (samplerRef.current) {
        samplerRef.current.stop();
        seqRef.current = samplerRef.current.getSequence();
        samplerRef.current = null;
      }
      return;
    }
    const sampler = new RemoteInputSampler(
      (bytes) => { managerRef.current?.sendInputPacket(bytes); },
      { remoteKeyMap, portMapping: portMappingRef.current, initialSeq: seqRef.current },
    );
    sampler.setSuppressed(suppressedRef.current);
    sampler.start();
    samplerRef.current = sampler;
    return () => {
      sampler.stop();
      seqRef.current = sampler.getSequence();
      samplerRef.current = null;
    };
  }, [enabled, remoteKeyMap, managerRef]);

  useEffect(() => {
    portMappingRef.current = portMapping;
    samplerRef.current?.setPortMapping(portMapping);
  }, [portMapping]);

  useEffect(() => {
    suppressedRef.current = suppressed;
    samplerRef.current?.setSuppressed(suppressed);
  }, [suppressed]);

  return useCallback((bit: number, pressed: boolean) => {
    samplerRef.current?.setVirtualButton(bit, pressed);
  }, []);
}

function useRemoteVideoControls(videoRef: React.RefObject<HTMLVideoElement | null>) {
  const [muted, setMuted] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const sync = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  const attachStream = useCallback((stream: MediaStream | null) => {
    const video = videoRef.current;
    if (!video) { return; }
    video.srcObject = stream;
    if (stream) {
      void video.play().then(
        () => setAutoplayBlocked(false),
        () => setAutoplayBlocked(true),
      );
    }
  }, [videoRef]);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) { return; }
    video.muted = !video.muted;
    setMuted(video.muted);
    if (!video.muted) {
      void video.play().then(() => setAutoplayBlocked(false), () => undefined);
    }
  }, [videoRef]);

  const unlockPlayback = useCallback(() => {
    const video = videoRef.current;
    if (!video) { return; }
    video.muted = false;
    setMuted(false);
    void video.play().then(() => setAutoplayBlocked(false), () => undefined);
  }, [videoRef]);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void document.documentElement.requestFullscreen?.();
    }
  }, []);

  return { muted, autoplayBlocked, isFullscreen, attachStream, toggleMute, unlockPlayback, toggleFullscreen };
}

function findNextFreePort(
  room: ReturnType<typeof useRoomSocket>["room"],
  isHost: boolean,
  effectivePort: number | null,
): number | null {
  if (!room || isHost || effectivePort !== null) { return null; }
  const occupied = new Set(room.seats.ports.map((seat) => seat.port));
  for (let port = 1; port < room.maxPlayers; port++) {
    if (!occupied.has(port)) { return port; }
  }
  return null;
}

function blurActiveButton() {
  if (document.activeElement instanceof HTMLButtonElement) {
    document.activeElement.blur();
  }
}

function isRoomHost(room: ReturnType<typeof useRoomSocket>["room"], userId: string) {
  return Boolean(room && userId && room.hostUserId === userId);
}

function resolveUserPort(room: ReturnType<typeof useRoomSocket>["room"], userId: string) {
  return room && userId ? resolveEffectivePort(room, userId) : null;
}

function shouldConnectGuest(socket: ReturnType<typeof useRoomSocket>, isHost: boolean) {
  return Boolean(socket.connected && socket.room && !socket.closedReason && !isHost);
}

function RemoteUnseatedBanner({
  socket,
  isHost,
  mediaState,
  effectivePort,
  panelOpen,
  nextFreePort,
  joiningSeat,
  onQuickJoin,
  onOpenPanel,
}: {
  socket: ReturnType<typeof useRoomSocket>;
  isHost: boolean;
  mediaState: GuestMediaState;
  effectivePort: number | null;
  panelOpen: boolean;
  nextFreePort: number | null;
  joiningSeat: boolean;
  onQuickJoin: () => void;
  onOpenPanel: () => void;
}) {
  if (isHost || !socket.room || socket.closedReason || mediaState !== "connected" || effectivePort !== null) {
    return null;
  }
  return (
    <UnseatedSeatNotice
      panelOpen={panelOpen}
      maxPlayers={socket.room.maxPlayers}
      nextFreePort={nextFreePort}
      joiningSeat={joiningSeat}
      onQuickJoin={onQuickJoin}
      onOpenPanel={onOpenPanel}
    />
  );
}

function resolveBarLabels(
  socket: ReturnType<typeof useRoomSocket>,
  isHost: boolean,
  effectivePort: number | null,
  rttMs: number | null,
) {
  if (socket.closedReason) {
    return { title: socket.room?.gameTitle ?? "联机房间已结束", status: "房间已关闭" };
  }
  const roleBadge = isHost ? "房主" : formatGuestRole(effectivePort);
  return {
    title: socket.room?.gameTitle ?? "正在加入联机房间…",
    status: formatGuestStatus(roleBadge, rttMs, socket.reconnecting),
  };
}

function formatGuestRole(port: number | null) {
  if (port === 0) { return "1P 接力操控"; }
  return port !== null ? `${port + 1}P 操控中` : "观战中";
}

function formatGuestStatus(role: string, rttMs: number | null, reconnecting: boolean) {
  const parts = [role];
  if (rttMs !== null) { parts.push(`${rttMs} ms`); }
  if (reconnecting) { parts.push("信令重连中"); }
  return parts.join(" · ");
}
