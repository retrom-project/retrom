"use client";
import { useEffect, useRef, useState } from "react";
import { AppIcon } from "@/components/app-icon";
import type { ConnectionRouteKind, RoomStreamStats } from "./webrtc-stats";

type Props = {
  visible?: boolean;
  open: boolean;
  title: string;
  items: RoomStreamStats[];
  emptyMessage: string;
  onOpen: () => void;
  onClose: () => void;
};

type Position = { x: number; y: number };
type Size = { width: number; height: number };

const DEFAULT_POSITION: Position = { x: 16, y: 68 };
const FAB_SIZE = 40;
const PANEL_WIDTH_ESTIMATE = 312;
const PANEL_HEIGHT_ESTIMATE = 280;
const DRAG_THRESHOLD_PX = 5;

export function RoomStatsOverlay({
  visible = true,
  open,
  title,
  items,
  emptyMessage,
  onOpen,
  onClose,
}: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const { position, startDrag, moveDrag, endDrag, consumeSuppressedClick } = useFloatingPosition(
    visible,
    open,
    panelRef,
  );

  if (!visible) {
    return null;
  }

  if (!open) {
    return (
      <button
        type="button"
        className="room-stats-fab"
        data-player-no-pause=""
        style={{ transform: `translate3d(${position.x}px, ${position.y}px, 0)` }}
        aria-label={`展开${title}`}
        aria-expanded={false}
        title={`${title}（点击展开，拖动可移动）`}
        onPointerDown={(event) => startDrag(event, true)}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClick={(event) => {
          event.currentTarget.blur();
          if (consumeSuppressedClick()) {
            return;
          }
          onOpen();
        }}
      >
        <AppIcon name="chip" />
      </button>
    );
  }

  const active = items.find((item) => item.id === selectedId) ?? items[0] ?? null;

  return (
    <aside
      ref={panelRef}
      className="room-stats-hud"
      data-player-no-pause=""
      style={{ transform: `translate3d(${position.x}px, ${position.y}px, 0)` }}
      aria-label="联机串流实时监测面板"
    >
      <header
        className="room-stats-head"
        onPointerDown={(event) => startDrag(event, false)}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <div className="room-stats-title">
          <AppIcon name="grip" />
          <strong>{title}</strong>
        </div>
        <button
          type="button"
          className="button ghost icon-only"
          data-player-no-pause=""
          aria-label="收起为悬浮球"
          title="收起为悬浮球"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.currentTarget.blur();
            onClose();
          }}
        >
          <AppIcon name="minimize" />
        </button>
      </header>

      {items.length > 1 ? (
        <div className="room-stats-tabs" role="tablist" aria-label="切换监测对象">
          {items.map((item) => (
            <button
              key={item.id}
              role="tab"
              aria-selected={active?.id === item.id}
              className={`room-stats-tab${active?.id === item.id ? " is-active" : ""}`}
              onClick={() => setSelectedId(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}

      {active ? <StatsMetricsBody stats={active} /> : <p className="room-stats-empty">{emptyMessage}</p>}
    </aside>
  );
}

function StatsMetricsBody({ stats }: { stats: RoomStreamStats }) {
  const audioRate = stats.audioBitrateKbps !== null ? `${stats.audioBitrateKbps} kbps` : "—";
  const audioSpec = formatAudioSpec(stats);
  const levelPercent = stats.audioLevel !== null ? Math.min(100, Math.round(stats.audioLevel * 100)) : 0;

  return (
    <div className="room-stats-body">
      <StatsVideoGroup stats={stats} />

      <div className="room-stats-group">
        <span className="room-stats-section-label">声音</span>
        <dl className="room-stats-grid">
          <dt>音轨状态</dt>
          <dd>{formatAudioHealth(stats.audioState)}</dd>
          <dt>音频码率</dt>
          <dd>{audioRate}</dd>
          <dt>音频规格</dt>
          <dd>{audioSpec}</dd>
          <dt>实时电平</dt>
          <dd className="room-stats-meter-cell">
            <span className="room-stats-meter" aria-hidden="true">
              <span className="room-stats-meter-fill" style={{ width: `${levelPercent}%` }} />
            </span>
            <span>{stats.audioLevel !== null ? `${levelPercent}%` : "—"}</span>
          </dd>
        </dl>
      </div>

      <StatsNetworkGroup stats={stats} />
    </div>
  );
}

function StatsNetworkGroup({ stats }: { stats: RoomStreamStats }) {
  const isInbound = stats.direction === "inbound";
  const decodeLabel = formatPairMs(stats.jitterBufferMs, stats.decodeMs);
  const route = formatConnectionRoute(stats.connectionRoute);
  return (
    <div className="room-stats-group">
      <span className="room-stats-section-label">网络与延迟</span>
      <dl className="room-stats-grid">
        {isInbound ? (
          <>
            <dt>串流延迟（估）</dt>
            <dd className="room-stats-highlight">
              {stats.streamLatencyMs !== null ? `${stats.streamLatencyMs.toFixed(1)} ms` : "—"}
            </dd>
            <dt>缓冲 / 解码</dt>
            <dd>{decodeLabel}</dd>
            {stats.hostEncodeMs !== null ? (
              <>
                <dt>房主编码耗时</dt>
                <dd>{`${stats.hostEncodeMs.toFixed(1)} ms`}</dd>
              </>
            ) : null}
          </>
        ) : null}
        <dt>网络往返 RTT</dt>
        <dd>{stats.rttMs !== null ? `${stats.rttMs} ms` : "—"}</dd>
        <dt>网络抖动</dt>
        <dd>{stats.jitterMs !== null ? `${stats.jitterMs} ms` : "—"}</dd>
        <dt>连接方式</dt>
        <dd className={route.className}>{route.label}</dd>
        <dt>传输路径</dt>
        <dd>{stats.candidatePair ?? "—"}</dd>
      </dl>
    </div>
  );
}

function formatConnectionRoute(route: ConnectionRouteKind | null): { label: string; className?: string } {
  if (route === "lan_direct") {
    return { label: "局域网直连", className: "room-stats-highlight" };
  }
  if (route === "p2p_direct") {
    return { label: "P2P 打洞直连", className: "room-stats-highlight" };
  }
  if (route === "relay") {
    return { label: "TURN 中转", className: "room-stats-warn" };
  }
  return { label: "—" };
}

function formatPairMs(a: number | null, b: number | null): string {
  const left = a !== null ? `${a.toFixed(1)} ms` : "—";
  const right = b !== null ? `${b.toFixed(1)} ms` : "—";
  return `${left} / ${right}`;
}

function StatsVideoGroup({ stats }: { stats: RoomStreamStats }) {
  const resolution = stats.videoWidth && stats.videoHeight ? `${stats.videoWidth}×${stats.videoHeight}` : "—";
  const isOutbound = stats.direction === "outbound";
  const displayFps = isOutbound ? (stats.videoEncodedFps ?? stats.fps) : stats.fps;
  const encoderDropping = isOutbound && stats.encoderDropFps !== null && stats.encoderDropFps > 0;
  return (
    <div className="room-stats-group">
      <span className="room-stats-section-label">画面（{isOutbound ? "推流" : "接收"}）</span>
      <dl className="room-stats-grid">
        <dt>分辨率</dt>
        <dd>{resolution}</dd>
        {isOutbound ? <OutboundSourceRows stats={stats} /> : null}
        <dt>{isOutbound ? "推流帧率" : "接收帧率"}</dt>
        <dd className={encoderDropping ? "room-stats-warn" : undefined}>{formatFps(displayFps)}</dd>
        <dt>视频码率</dt>
        <dd>{formatBitrate(stats.videoBitrateKbps)}</dd>
        <dt>视频编码</dt>
        <dd>{formatCodecLabel(stats.videoCodec, stats.encoderImpl)}</dd>
        {stats.codecNote ? (
          <>
            <dt>编码回落</dt>
            <dd>{stats.codecNote}</dd>
          </>
        ) : null}
        {isOutbound ? (
          <OutboundEncodeRows stats={stats} />
        ) : (
          <>
            <dt>丢帧 / 丢包</dt>
            <dd>{`${stats.framesDropped ?? 0} / ${stats.videoPacketsLost ?? 0}`}</dd>
          </>
        )}
      </dl>
    </div>
  );
}

function OutboundSourceRows({ stats }: { stats: RoomStreamStats }) {
  return (
    <>
      {stats.nativeEmuFps !== null ? (
        <>
          <dt>模拟器帧率</dt>
          <dd>{formatFps(stats.nativeEmuFps)}</dd>
        </>
      ) : null}
      {stats.videoSourceFps !== null ? (
        <>
          <dt>采集帧率</dt>
          <dd>{formatFps(stats.videoSourceFps)}</dd>
        </>
      ) : null}
    </>
  );
}

function OutboundEncodeRows({ stats }: { stats: RoomStreamStats }) {
  const limitation = formatOutboundLimitation(stats.qualityLimitation, stats.encoderDropFps);
  return (
    <>
      <dt>编码耗时</dt>
      <dd>{stats.avgEncodeMs !== null ? `${stats.avgEncodeMs.toFixed(1)} ms/帧` : "—"}</dd>
      <dt>质量受限</dt>
      <dd className={limitation.className}>{limitation.label}</dd>
    </>
  );
}

function useFloatingPosition(
  visible: boolean,
  open: boolean,
  panelRef: React.RefObject<HTMLElement | null>,
) {
  const [anchor, setAnchor] = useState<Position>(DEFAULT_POSITION);
  const [viewport, setViewport] = useState<Size | null>(readViewportSize);
  const [panelSize, setPanelSize] = useState<Size | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
    requireThreshold: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);

  useEffect(() => {
    const onResize = () => setViewport(readViewportSize());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (!visible || !open || !panelRef.current || typeof ResizeObserver === "undefined") {
      return;
    }
    const element = panelRef.current;
    const observer = new ResizeObserver(() => {
      if (element.offsetWidth > 0 && element.offsetHeight > 0) {
        setPanelSize({ width: element.offsetWidth, height: element.offsetHeight });
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [visible, open, panelRef]);

  const currentSize: Size = open
    ? (panelSize ?? { width: PANEL_WIDTH_ESTIMATE, height: PANEL_HEIGHT_ESTIMATE })
    : { width: FAB_SIZE, height: FAB_SIZE };
  const position = clampPosition(anchor, currentSize, viewport);

  const startDrag = (event: React.PointerEvent<HTMLElement>, requireThreshold: boolean) => {
    if (event.button !== 0) {
      return;
    }
    if (!requireThreshold && event.target instanceof Element && event.target.closest("button")) {
      return;
    }
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: position.x,
      originY: position.y,
      moved: false,
      requireThreshold,
    };
  };

  const moveDrag = (event: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (drag.requireThreshold && !drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) {
      return;
    }
    drag.moved = true;
    setAnchor(clampPosition({ x: drag.originX + dx, y: drag.originY + dy }, currentSize, viewport));
  };

  const endDrag = (event: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    if (drag.requireThreshold && drag.moved) {
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    }
    dragRef.current = null;
  };

  const consumeSuppressedClick = () => {
    if (!suppressClickRef.current) {
      return false;
    }
    suppressClickRef.current = false;
    return true;
  };

  return { position, startDrag, moveDrag, endDrag, consumeSuppressedClick };
}

function readViewportSize(): Size | null {
  if (typeof window === "undefined") { return null; }
  return { width: window.innerWidth, height: window.innerHeight };
}

function clampPosition(pos: Position, size: Size, viewport: Size | null): Position {
  if (!viewport) { return pos; }
  const maxX = Math.max(8, viewport.width - size.width - 8);
  const maxY = Math.max(8, viewport.height - size.height - 8);
  return {
    x: Math.max(8, Math.min(maxX, Math.round(pos.x))),
    y: Math.max(8, Math.min(maxY, Math.round(pos.y))),
  };
}

function formatBitrate(kbps: number | null): string {
  if (kbps === null) { return "—"; }
  return kbps >= 1000 ? `${(kbps / 1000).toFixed(2)} Mbps` : `${kbps} kbps`;
}

function formatAudioSpec(stats: RoomStreamStats): string {
  const parts: string[] = [];
  if (stats.audioCodec) { parts.push(stats.audioCodec); }
  if (stats.audioSampleRate) { parts.push(`${Math.round(stats.audioSampleRate / 1000)}kHz`); }
  if (stats.audioChannels) { parts.push(`${stats.audioChannels}ch`); }
  return parts.length > 0 ? parts.join(" · ") : "—";
}

function formatAudioHealth(state: RoomStreamStats["audioState"]): string {
  if (state === "active") { return "正常"; }
  if (state === "muted") { return "已静音"; }
  if (state === "blocked") { return "等待交互解锁"; }
  return "无音轨";
}

function formatCodecLabel(codec: string | null, impl: string | null): string {
  if (!codec) { return "—"; }
  if (!impl) { return codec; }
  const shortImpl = impl.length > 16 ? `${impl.slice(0, 15)}…` : impl;
  return `${codec} (${shortImpl})`;
}

function formatFps(fps: number | null): string {
  return fps !== null ? `${fps.toFixed(1)} fps` : "—";
}

function formatOutboundLimitation(
  reason: string | null,
  encoderDropFps: number | null,
): { label: string; className?: string } {
  const dropping = encoderDropFps !== null && encoderDropFps > 0;
  const suffix = dropping ? `（-${encoderDropFps.toFixed(1)} fps）` : "";
  if (!reason || reason === "none") {
    return dropping
      ? { label: `编码器丢帧${suffix}`, className: "room-stats-warn" }
      : { label: "无（满血）" };
  }
  if (reason === "bandwidth") {
    return { label: `带宽受限${suffix}`, className: "room-stats-warn" };
  }
  if (reason === "cpu") {
    return { label: `CPU 受限${suffix}`, className: "room-stats-warn" };
  }
  return { label: `${reason}${suffix}`, className: dropping ? "room-stats-warn" : undefined };
}
