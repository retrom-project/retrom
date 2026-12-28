"use client";

import type { RefObject } from "react";
import { AppIcon } from "@/components/app-icon";
import type { GuestDiagnostics, GuestMediaState } from "./webrtc-guest";

export function RemotePlayerBar({
  gameTitle,
  statusLine,
  nextFreePort,
  joiningSeat,
  muted,
  statsOpen,
  controlsAvailable,
  controlsOpen,
  controlsButtonRef,
  inputMappingAvailable,
  inputMappingOpen,
  touchAvailable,
  touchEnabled,
  onBack,
  onQuickJoin,
  onToggleControls,
  onToggleInputMapping,
  onToggleTouch,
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
  controlsAvailable: boolean;
  controlsOpen: boolean;
  controlsButtonRef: RefObject<HTMLButtonElement | null>;
  inputMappingAvailable?: boolean;
  inputMappingOpen?: boolean;
  touchAvailable: boolean;
  touchEnabled: boolean;
  onBack: () => void;
  onQuickJoin: () => void;
  onToggleControls: () => void;
  onToggleInputMapping?: () => void;
  onToggleTouch: () => void;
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
        <div className="remote-player-title">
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
        {controlsAvailable ? (
          <button
            ref={controlsButtonRef}
            className="button secondary"
            aria-pressed={controlsOpen}
            onClick={onToggleControls}
            aria-label="按键说明"
          >
            <AppIcon name="keyboard" />
            <span className="remote-btn-label">按键说明</span>
          </button>
        ) : null}
        {inputMappingAvailable && onToggleInputMapping ? (
          <button
            className="button secondary"
            aria-pressed={Boolean(inputMappingOpen)}
            onClick={onToggleInputMapping}
            aria-label="按键设置"
          >
            <AppIcon name="settings" />
            <span className="remote-btn-label">按键设置</span>
          </button>
        ) : null}
        {touchAvailable ? (
          <button
            className="button secondary"
            aria-pressed={touchEnabled}
            onClick={onToggleTouch}
            aria-label={touchEnabled ? "隐藏虚拟手柄" : "显示虚拟手柄"}
          >
            <AppIcon name={touchEnabled ? "gamepad-2" : "gamepad-2-off"} />
            <span className="remote-btn-label">{touchEnabled ? "隐藏手柄" : "显示手柄"}</span>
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

export function RemotePlayerOverlay({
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
