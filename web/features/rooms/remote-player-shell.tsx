"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/features/auth/auth-provider";
import { api, result } from "@/lib/api/client";
import { AppIcon } from "@/components/app-icon";
import { useToast } from "@/components/toast-provider";
import { RoomPanel } from "./room-panel";
import { RoomStatsOverlay } from "./room-stats-overlay";
import { useRoomSocket } from "./use-room-socket";
import { RoomGuestWebRTCManager, type GuestDiagnostics, type GuestMediaState } from "./webrtc-guest";
import type { AudioTrackHealth, RoomStreamStats } from "./webrtc-stats";
import { RemoteInputSampler } from "./remote-input-sampler";
import { RemoteVideoSurface } from "./remote-video-canvas";
import { UnseatedSeatNotice } from "./unseated-seat-notice";
import { resolveEffectivePort, type RoomVideoStyle, type RoomWSMessage } from "./protocol";

export function RemotePlayerShell({ roomId }: { roomId: string }) {
  const { context } = useAuth();
  const userId = context?.user?.id ?? "";
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const managerRef = useRef<RoomGuestWebRTCManager | null>(null);

  const [mediaState, setMediaState] = useState<GuestMediaState>("connecting");
  const [diagnostics, setDiagnostics] = useState<GuestDiagnostics | null>(null);
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [videoStyle, setVideoStyle] = useState<RoomVideoStyle>({ pixelated: false, displayAspect: null, chromaAligned2x: null });
  const [panelOpen, setPanelOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const videoControls = useRemoteVideoControls(videoRef);
  const { notify } = useToast();

  const handleSignal = useCallback((message: RoomWSMessage) => {
    void managerRef.current?.handleSignal(message);
  }, []);

  const socket = useRoomSocket(roomId, handleSignal);
  const isHost = isRoomHost(socket.room, userId);
  const effectivePort = resolveUserPort(socket.room, userId);
  const nextFreePort = findNextFreePort(socket.room, isHost, effectivePort);
  const target = resolveSamplerTarget(socket.room);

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
    if (shouldConnectGuest(socket, isHost)) {
      managerRef.current?.ensureConnected();
    }
  }, [socket, isHost]);

  useRemoteInputSampler(managerRef, {
    enabled: effectivePort !== null && mediaState === "connected" && !isHost,
    suppressed: panelOpen,
    providerId: target.providerId,
    coreId: target.coreId,
  });

  const streamStats = useGuestStreamStats(managerRef, statsOpen && !isHost, videoControls);
  const { joiningSeat, joinSeat } = useQuickJoinSeat(socket, nextFreePort, notify);

  async function handleCloseAsHost() {
    try {
      await api.DELETE("/api/v1/rooms/{roomId}", { params: { path: { roomId } } });
    } catch { /* Best-effort close. */ }
    router.push("/rooms");
  }

  const barLabels = resolveBarLabels(socket, isHost, effectivePort, rttMs);

  return (
    <main className={`remote-player-page${videoControls.isFullscreen ? " is-fullscreen" : ""}`}>
      <RemotePlayerBar
        gameTitle={barLabels.title}
        statusLine={barLabels.status}
        nextFreePort={nextFreePort}
        joiningSeat={joiningSeat}
        muted={videoControls.muted}
        statsOpen={statsOpen}
        onBack={() => router.push("/rooms")}
        onQuickJoin={() => void joinSeat()}
        onToggleStats={() => { setStatsOpen((prev) => !prev); blurActiveButton(); }}
        onToggleMute={() => { videoControls.toggleMute(); blurActiveButton(); }}
        onToggleFullscreen={() => { videoControls.toggleFullscreen(); blurActiveButton(); }}
        onTogglePanel={() => { setPanelOpen((prev) => !prev); blurActiveButton(); }}
      />

      <RoomStatsOverlay
        visible={!isHost && !socket.closedReason}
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
          pixelated={videoStyle.pixelated && !isHost}
          displayAspect={videoStyle.displayAspect}
          chromaAligned2x={videoStyle.chromaAligned2x}
        />

        <RemoteUnseatedBanner
          socket={socket}
          isHost={isHost}
          mediaState={mediaState}
          effectivePort={effectivePort}
          panelOpen={panelOpen}
          nextFreePort={nextFreePort}
          joiningSeat={joiningSeat}
          onQuickJoin={() => void joinSeat()}
          onOpenPanel={() => { setPanelOpen(true); blurActiveButton(); }}
        />

        <RemotePlayerOverlay
          closedReason={socket.closedReason}
          isHost={isHost}
          hostRunId={socket.room?.hostRunId ?? null}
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

      {panelOpen && socket.room ? (
        <div className="room-panel-overlay">
          <button className="room-panel-backdrop" aria-label="关闭联机面板" onClick={() => setPanelOpen(false)} />
          <RoomPanel
            room={socket.room}
            currentUserId={userId}
            isHost={socket.room.hostUserId === userId}
            onRoomUpdated={socket.setRoom}
            onClosePanel={() => setPanelOpen(false)}
          />
        </div>
      ) : null}
    </main>
  );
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
      notify({ tone: "good", message: `已入座 ${nextFreePort + 1}P（WASD/方向键 · J/K/L/I · 5 投币 · 1/Enter 开始）` });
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
  options: { enabled: boolean; suppressed: boolean; providerId?: string; coreId?: string },
) {
  const { enabled, suppressed, providerId, coreId } = options;
  const samplerRef = useRef<RemoteInputSampler | null>(null);
  const seqRef = useRef(0);
  const suppressedRef = useRef(suppressed);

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
      { providerId, coreId, initialSeq: seqRef.current },
    );
    sampler.setSuppressed(suppressedRef.current);
    sampler.start();
    samplerRef.current = sampler;
    return () => {
      sampler.stop();
      seqRef.current = sampler.getSequence();
      samplerRef.current = null;
    };
  }, [enabled, providerId, coreId, managerRef]);

  useEffect(() => {
    suppressedRef.current = suppressed;
    samplerRef.current?.setSuppressed(suppressed);
  }, [suppressed]);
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

function RemotePlayerBar({
  gameTitle,
  statusLine,
  nextFreePort,
  joiningSeat,
  muted,
  statsOpen,
  onBack,
  onQuickJoin,
  onToggleStats,
  onToggleMute,
  onToggleFullscreen,
  onTogglePanel,
}: {
  gameTitle: string;
  statusLine: string;
  nextFreePort: number | null;
  joiningSeat: boolean;
  muted: boolean;
  statsOpen: boolean;
  onBack: () => void;
  onQuickJoin: () => void;
  onToggleStats: () => void;
  onToggleMute: () => void;
  onToggleFullscreen: () => void;
  onTogglePanel: () => void;
}) {
  return (
    <header className="remote-player-bar">
      <div className="remote-player-left">
        <button className="button ghost icon-only" aria-label="返回联机大厅" onClick={onBack}>
          <AppIcon name="arrow-left" />
        </button>
        <div
          className="remote-player-title"
          title="默认键位与 1P 一致：WASD/方向键移动 · J/K/L/I 动作 · 5/Shift 投币(Select) · 1/Enter 开始(Start) · 支持手柄"
        >
          <strong>{gameTitle}</strong>
          <small>{statusLine}</small>
        </div>
      </div>
      <div className="remote-player-actions">
        {nextFreePort !== null ? (
          <button
            className="button"
            disabled={joiningSeat}
            onClick={onQuickJoin}
            aria-label={`加入 ${nextFreePort + 1}P 操控`}
          >
            <AppIcon name="gamepad-2" />
            <span className="remote-btn-label">{joiningSeat ? "入座中…" : `加入 ${nextFreePort + 1}P`}</span>
          </button>
        ) : null}
        <button
          className="button secondary"
          aria-pressed={statsOpen}
          onClick={onToggleStats}
          aria-label="串流监测"
        >
          <AppIcon name="chip" />
          <span className="remote-btn-label">监测</span>
        </button>
        <button className="button secondary" onClick={onToggleMute} aria-label={muted ? "取消静音" : "静音"}>
          <AppIcon name={muted ? "volume-x" : "volume-2"} />
          <span className="remote-btn-label">{muted ? "已静音" : "声音"}</span>
        </button>
        <button className="button secondary" onClick={onToggleFullscreen} aria-label="全屏">
          <AppIcon name="maximize" />
        </button>
        <button
          className={nextFreePort === null ? "button" : "button secondary"}
          onClick={onTogglePanel}
          aria-label="房间与座位"
        >
          <AppIcon name="gamepad-2" />
          <span className="remote-btn-label">房间与座位</span>
        </button>
      </div>
    </header>
  );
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

function RemotePlayerOverlay({
  closedReason,
  isHost,
  hostRunId,
  roomId,
  mediaState,
  diagnostics,
  autoplayBlocked,
  onBack,
  onReturnHost,
  onCloseAsHost,
  onReconnect,
  onUnlock,
}: {
  closedReason: string | null;
  isHost: boolean;
  hostRunId: string | null;
  roomId: string;
  mediaState: GuestMediaState;
  diagnostics: GuestDiagnostics | null;
  autoplayBlocked: boolean;
  onBack: () => void;
  onReturnHost: (runId: string) => void;
  onCloseAsHost: () => void;
  onReconnect: () => void;
  onUnlock: () => void;
}) {
  if (closedReason) {
    const notice = describeClosedReason(closedReason);
    return (
      <div className="remote-player-overlay" role="alert">
        <h2>{notice.title}</h2>
        <p>{notice.description}</p>
        <button className="button" onClick={onBack}>返回联机大厅</button>
      </div>
    );
  }
  if (isHost) {
    return (
      <div className="remote-player-overlay" role="status" data-room-id={roomId}>
        <h2>你是当前房间的房主</h2>
        <p>请返回房主游玩页继续推流，或直接关闭本局联机房间以开启新房间。</p>
        <div className="remote-player-overlay-actions">
          {hostRunId ? (
            <button className="button" onClick={() => onReturnHost(hostRunId)}>回到房主游玩页</button>
          ) : null}
          <button className="button danger" onClick={onCloseAsHost}>关闭联机房间</button>
        </div>
      </div>
    );
  }
  if (mediaState !== "connected") {
    return (
      <div className="remote-player-overlay" role="status">
        <h2>{mediaState === "reconnecting" ? "画面重连中…" : "正在连接房主画面…"}</h2>
        <p>WebRTC 通道建立后将立即显示画面；如长时间未出画可点击手动重连。</p>
        {diagnostics ? (
          <code className="remote-player-diag">
            {`${diagnostics.phase} · ICE:${diagnostics.iceState} · Conn:${diagnostics.connState} · 候选(本地 ${diagnostics.localCandidates} / 远端 ${diagnostics.remoteCandidates}${diagnostics.mdnsCandidates > 0 ? ` / mDNS ${diagnostics.mdnsCandidates}` : ""})`}
          </code>
        ) : null}
        <button className="button secondary" onClick={onReconnect}>重新连接画面</button>
      </div>
    );
  }
  if (autoplayBlocked) {
    return (
      <div className="remote-player-overlay">
        <h2>点击恢复画面与声音</h2>
        <button className="button" onClick={onUnlock}>开始观看</button>
      </div>
    );
  }
  return null;
}

function describeClosedReason(reason: string): { title: string; description: string } {
  if (reason === "KICKED") {
    return { title: "已被移出房间", description: "房主已将你移出本局联机房间。" };
  }
  if (reason === "REPLACED") {
    return { title: "已在其他页面加入", description: "当前账号已在其他标签页或窗口打开了这个房间。" };
  }
  if (reason === "FORBIDDEN") {
    return { title: "无法访问该房间", description: "你没有该联机房间的访问权限，请联系房主获取邀请码。" };
  }
  return { title: "联机房间已关闭", description: "房主已结束本局联机，或房间因超时关闭。" };
}
