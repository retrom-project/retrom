"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/features/auth/auth-provider";
import { api } from "@/lib/api/client";
import { AppIcon } from "@/components/app-icon";
import { RoomPanel } from "./room-panel";
import { useRoomSocket } from "./use-room-socket";
import { RoomGuestWebRTCManager, type GuestDiagnostics, type GuestMediaState } from "./webrtc-guest";
import { RemoteInputSampler } from "./remote-input-sampler";
import { resolveEffectivePort, type RoomWSMessage } from "./protocol";

export function RemotePlayerShell({ roomId }: { roomId: string }) {
  const { context } = useAuth();
  const userId = context?.user?.id ?? "";
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const managerRef = useRef<RoomGuestWebRTCManager | null>(null);
  const samplerRef = useRef<RemoteInputSampler | null>(null);

  const [mediaState, setMediaState] = useState<GuestMediaState>("connecting");
  const [diagnostics, setDiagnostics] = useState<GuestDiagnostics | null>(null);
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const videoControls = useRemoteVideoControls(videoRef);

  const handleSignal = useCallback((message: RoomWSMessage) => {
    void managerRef.current?.handleSignal(message);
  }, []);

  const socket = useRoomSocket(roomId, handleSignal);
  const isHost = isRoomHost(socket.room, userId);
  const effectivePort = resolveUserPort(socket.room, userId);

  useEffect(() => {
    const manager = new RoomGuestWebRTCManager(socket.sendSignal, socket.refreshIceConfig, {
      onStream: videoControls.attachStream,
      onState: setMediaState,
      onRtt: setRttMs,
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

  useEffect(() => {
    if (effectivePort === null || mediaState !== "connected" || isHost) {
      samplerRef.current?.stop();
      samplerRef.current = null;
      return;
    }
    const sampler = new RemoteInputSampler((bytes) => {
      managerRef.current?.sendInputPacket(bytes);
    });
    sampler.setSuppressed(panelOpen);
    sampler.start();
    samplerRef.current = sampler;
    return () => {
      sampler.stop();
      samplerRef.current = null;
    };
  }, [effectivePort, mediaState, panelOpen, isHost]);

  useEffect(() => {
    samplerRef.current?.setSuppressed(panelOpen);
  }, [panelOpen]);

  const handleCloseAsHost = useCallback(async () => {
    try {
      await api.DELETE("/api/v1/rooms/{roomId}", { params: { path: { roomId } } });
    } catch { /* Best-effort close. */ }
    router.push("/rooms");
  }, [roomId, router]);

  const roleBadge = isHost ? "房主" : formatGuestRole(effectivePort);
  const statusLine = formatGuestStatus(roleBadge, rttMs, socket.reconnecting);

  return (
    <main className="remote-player-page">
      <header className="remote-player-bar">
        <div className="remote-player-left">
          <button className="button ghost icon-only" aria-label="返回联机大厅" onClick={() => router.push("/rooms")}>
            <AppIcon name="arrow-left" />
          </button>
          <div className="remote-player-title">
            <strong>{socket.room?.gameTitle ?? "正在加入联机房间…"}</strong>
            <small>{statusLine}</small>
          </div>
        </div>
        <div className="remote-player-actions">
          <button className="button secondary" onClick={videoControls.toggleMute} aria-label={videoControls.muted ? "取消静音" : "静音"}>
            <AppIcon name={videoControls.muted ? "volume-x" : "volume-2"} />
            <span className="remote-btn-label">{videoControls.muted ? "已静音" : "声音"}</span>
          </button>
          <button className="button secondary" onClick={videoControls.toggleFullscreen} aria-label="全屏">
            <AppIcon name="maximize" />
          </button>
          <button className="button" onClick={() => setPanelOpen((prev) => !prev)} aria-label="房间与座位">
            <AppIcon name="gamepad-2" />
            <span className="remote-btn-label">房间与座位</span>
          </button>
        </div>
      </header>

      <div className="remote-player-stage">
        <video
          ref={videoRef}
          className="remote-player-video"
          autoPlay
          playsInline
          muted={videoControls.muted}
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

function useRemoteVideoControls(videoRef: React.RefObject<HTMLVideoElement | null>) {
  const [muted, setMuted] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);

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

  return { muted, autoplayBlocked, attachStream, toggleMute, unlockPlayback, toggleFullscreen };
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
    return (
      <div className="remote-player-overlay" role="alert">
        <h2>联机房间已关闭</h2>
        <p>房主已结束本局联机，或房间因超时关闭。</p>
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
