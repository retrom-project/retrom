"use client";
import { useMemo, useState } from "react";
import { api, result } from "@/lib/api/client";
import type { Schema } from "@/lib/api/types";
import { AppIcon } from "@/components/app-icon";
import { useToast } from "@/components/toast-provider";
import type { BitratePreset, HostPeerDiagnostics } from "./webrtc-host";
import {
  getSupportedVideoCodecs,
  type ExplicitVideoCodec,
  type VideoCodecPreference,
} from "./webrtc-stats";

type Props = {
  room: Schema<"Room">;
  currentUserId: string;
  isHost: boolean;
  peers?: HostPeerDiagnostics[];
  bitratePreset?: BitratePreset;
  codecPreference?: VideoCodecPreference;
  statsOpen?: boolean;
  onToggleStats?: () => void;
  onBitrateChange?: (preset: BitratePreset) => void;
  onCodecChange?: (preference: VideoCodecPreference) => void;
  onRoomUpdated: (room: Schema<"Room">) => void;
  onCloseRoom?: () => Promise<void>;
  onClosePanel: () => void;
};

export function RoomPanel(props: Props) {
  const { room, currentUserId, isHost, onRoomUpdated, onCloseRoom, onClosePanel } = props;
  const [busy, setBusy] = useState(false);
  const { notify } = useToast();

  async function mutate(body: Schema<"UpdateRoomRequest">) {
    if (busy) { return; }
    setBusy(true);
    try {
      const updated = result(
        await api.PATCH("/api/v1/rooms/{roomId}", {
          params: { path: { roomId: room.id } },
          body,
        }),
      );
      onRoomUpdated(updated);
    } catch (error) {
      notify({ tone: "bad", message: error instanceof Error ? error.message : "房间操作失败。" });
    } finally {
      setBusy(false);
    }
  }

  async function copyInvite(kind: "code" | "link") {
    const value = kind === "code" ? room.inviteCode : `${window.location.origin}/rooms/${room.id}`;
    try {
      await navigator.clipboard.writeText(value);
      notify({ tone: "good", message: kind === "code" ? "已复制邀请码。" : "已复制房间链接。" });
    } catch {
      notify({ tone: "warn", message: `请手动复制：${value}` });
    }
  }

  const seats = Array.from({ length: room.maxPlayers }, (_, port) => ({
    port,
    seat: room.seats.ports.find((item) => item.port === port) ?? null,
  }));
  const spectators = room.members.filter((m) => m.role === "spectator");
  const p1HandoffName = resolveP1HandoffName(room);

  return (
    <aside className="room-panel" aria-label="联机房间面板">
      <header className="room-panel-head">
        <div>
          <small>远程同乐房间</small>
          <strong>{room.gameTitle}</strong>
        </div>
        <button className="button ghost icon-only" aria-label="关闭房间面板" onClick={onClosePanel}>
          <AppIcon name="x" />
        </button>
      </header>

      <section className="room-panel-section">
        <div className="room-invite-row">
          <span className="room-invite-code">
            <small>邀请码</small>
            <code>{room.inviteCode}</code>
          </span>
          <div className="room-invite-actions">
            <button className="button secondary" onClick={() => void copyInvite("code")}>复制邀请码</button>
            <button className="button secondary" onClick={() => void copyInvite("link")}>复制链接</button>
          </div>
        </div>
        {isHost ? (
          <RoomHostControls
            room={room}
            busy={busy}
            peers={props.peers}
            bitratePreset={props.bitratePreset}
            codecPreference={props.codecPreference}
            statsOpen={props.statsOpen}
            onBitrateChange={props.onBitrateChange}
            onCodecChange={props.onCodecChange}
            onToggleStats={props.onToggleStats}
            onMutate={mutate}
          />
        ) : null}
      </section>

      <section className="room-panel-section">
        <h3 className="room-panel-subtitle">操作座位（1–{room.maxPlayers}P）</h3>
        <ul className="room-seat-list">
          {seats.map(({ port, seat }) => (
            <RoomSeatRow
              key={port}
              port={port}
              seat={seat}
              roomVersion={room.version}
              currentUserId={currentUserId}
              isHost={isHost}
              busy={busy}
              peer={seat ? props.peers?.find((p) => p.userId === seat.userId) : undefined}
              p1HandoffName={port === 0 ? p1HandoffName : null}
              onMutate={mutate}
            />
          ))}
        </ul>
      </section>

      {isHost && room.members.some((m) => m.userId !== room.hostUserId) ? (
        <section className="room-panel-section">
          <h3 className="room-panel-subtitle">P1 接力控制</h3>
          <div className="room-handoff-row">
            <select
              aria-label="P1 接力控制者"
              disabled={busy}
              value={room.seats.p1HandoffUserId ?? ""}
              onChange={(e) =>
                void mutate({
                  version: room.version,
                  action: "set_p1_handoff",
                  targetUserId: e.target.value || null,
                })
              }
            >
              <option value="">房主自己操控 1P</option>
              {room.members
                .filter((m) => m.userId !== room.hostUserId)
                .map((m) => (
                  <option key={m.userId} value={m.userId}>
                    移交 1P 给 {m.displayName}
                  </option>
                ))}
            </select>
          </div>
        </section>
      ) : null}

      <section className="room-panel-section">
        <h3 className="room-panel-subtitle">观战成员（{spectators.length}）</h3>
        {spectators.length === 0 ? (
          <p className="room-empty-hint">暂无其他观战成员。</p>
        ) : (
          <ul className="room-spectator-list">
            {spectators.map((member) => (
              <li key={member.userId} className="room-spectator-item">
                <span>{member.displayName}</span>
                {isHost ? (
                  <button
                    className="button secondary"
                    disabled={busy}
                    onClick={() =>
                      void mutate({
                        version: room.version,
                        action: "kick_user",
                        targetUserId: member.userId,
                      })
                    }
                  >
                    踢出
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {!isHost && room.seats.p1HandoffUserId === currentUserId ? (
        <p className="room-handoff-notice">房主已将 1P 控制权临时移交给你。</p>
      ) : null}

      {!isHost ? (
        <section className="room-panel-section">
          <h3 className="room-panel-subtitle">客机默认操控键位</h3>
          <p className="room-controls-hint">
            方向：WASD / 方向键 · 动作：J / K / L / I（或 Z / X / U / C）· 投币/Select：5 / 6 / Shift · 开始/Start：1 / 2 / Enter · 支持外接手柄
          </p>
        </section>
      ) : null}

      {isHost && onCloseRoom ? (
        <footer className="room-panel-foot">
          <button className="button danger" disabled={busy} onClick={() => void onCloseRoom()}>
            关闭联机房间
          </button>
        </footer>
      ) : null}
    </aside>
  );
}

function RoomHostControls({
  room,
  busy,
  peers,
  bitratePreset,
  codecPreference,
  statsOpen,
  onBitrateChange,
  onCodecChange,
  onToggleStats,
  onMutate,
}: {
  room: Schema<"Room">;
  busy: boolean;
  peers?: HostPeerDiagnostics[];
  bitratePreset?: BitratePreset;
  codecPreference?: VideoCodecPreference;
  statsOpen?: boolean;
  onBitrateChange?: (preset: BitratePreset) => void;
  onCodecChange?: (preference: VideoCodecPreference) => void;
  onToggleStats?: () => void;
  onMutate: (body: Schema<"UpdateRoomRequest">) => Promise<void>;
}) {
  const supportedCodecs = useMemo(() => getSupportedVideoCodecs(), []);
  const codecNotice = peers?.find((peer) => peer.codecNotice)?.codecNotice ?? null;
  const codecOption = (value: ExplicitVideoCodec, label: string) => {
    const unsupported = supportedCodecs !== null && !supportedCodecs.has(value);
    return (
      <option key={value} value={value} disabled={unsupported}>
        {unsupported ? `${label}（当前端不支持）` : label}
      </option>
    );
  };

  return (
    <div className="room-host-controls">
      <label className="field">
        房间可见性
        <select
          aria-label="房间可见性"
          disabled={busy}
          value={room.visibility}
          onChange={(e) =>
            void onMutate({
              version: room.version,
              action: "set_visibility",
              visibility: e.target.value as Schema<"Room">["visibility"],
            })
          }
        >
          <option value="friends">站内可见（大厅可进）</option>
          <option value="invite_only">仅邀请码可进</option>
        </select>
      </label>
      {bitratePreset && onBitrateChange ? (
        <label className="field">
          推流画质
          <select
            aria-label="推流画质"
            value={bitratePreset}
            onChange={(e) => onBitrateChange(e.target.value as BitratePreset)}
          >
            <option value="low">省流（1.5–4 Mbps · 保 60 帧）</option>
            <option value="standard">标准（3–10 Mbps · 按分辨率自适应）</option>
            <option value="high">超清（6–20 Mbps · 按分辨率自适应）</option>
          </select>
        </label>
      ) : null}
      {codecPreference && onCodecChange ? (
        <label className="field">
          视频编码
          <select
            aria-label="视频编码"
            value={codecPreference}
            onChange={(e) => onCodecChange(e.target.value as VideoCodecPreference)}
          >
            <option value="auto">自动（优先 VP9 / H.264）</option>
            {codecOption("vp9", "VP9（像素锐利）")}
            {codecOption("h265", "H.265（硬编高压缩）")}
            {codecOption("av1", "AV1（极致压缩）")}
            {codecOption("h264", "H.264（硬编低延迟）")}
            {codecOption("vp8", "VP8（极速兼容）")}
          </select>
        </label>
      ) : null}
      {codecNotice ? <p className="room-controls-hint" role="status">{codecNotice}</p> : null}
      {onToggleStats ? (
        <button className="button secondary" onClick={onToggleStats}>
          <AppIcon name="chip" />
          {statsOpen ? "收起串流监测浮窗" : "展开串流监测浮窗"}
        </button>
      ) : null}
    </div>
  );
}

function resolveP1HandoffName(room: Schema<"Room">): string | null {
  const userId = room.seats.p1HandoffUserId;
  if (!userId) { return null; }
  return (
    room.members.find((m) => m.userId === userId)?.displayName ??
    room.seats.ports.find((s) => s.userId === userId)?.displayName ??
    "玩家"
  );
}

function seatStatusLabel(
  port: number,
  seat: Schema<"RoomSeat"> | null,
  peer?: HostPeerDiagnostics,
  p1HandoffName?: string | null,
) {
  if (port === 0 && p1HandoffName) { return `已临时移交 1P 给 ${p1HandoffName}`; }
  if (!seat) { return "可入座操控"; }
  if (seat.reconnecting) { return "断线重连中（保留座位）"; }
  if (!seat.online) { return "等待连接"; }
  return peer?.state === "connected" ? "已连接" : "在线";
}

function RoomSeatRow({
  port,
  seat,
  roomVersion,
  currentUserId,
  isHost,
  busy,
  peer,
  p1HandoffName,
  onMutate,
}: {
  port: number;
  seat: Schema<"RoomSeat"> | null;
  roomVersion: number;
  currentUserId: string;
  isHost: boolean;
  busy: boolean;
  peer?: HostPeerDiagnostics;
  p1HandoffName?: string | null;
  onMutate: (body: Schema<"UpdateRoomRequest">) => Promise<void>;
}) {
  const isMe = seat?.userId === currentUserId;
  return (
    <li className="room-seat-item">
      <div className="room-seat-info">
        <span className="room-port-badge">{port + 1}P</span>
        <div className="room-seat-meta">
          <strong>{seat ? (seat.displayName || "玩家") : "空位"}</strong>
          <small>{seatStatusLabel(port, seat, peer, p1HandoffName)}</small>
        </div>
      </div>
      <div className="room-seat-actions">
        {!seat && !isHost && port > 0 ? (
          <button className="button secondary" disabled={busy} onClick={() => void onMutate({ version: roomVersion, action: "claim_seat", port })}>
            入座
          </button>
        ) : null}
        {seat && isMe && !isHost ? (
          <button className="button secondary" disabled={busy} onClick={() => void onMutate({ version: roomVersion, action: "leave_seat" })}>
            下座观战
          </button>
        ) : null}
        {seat && isHost && port > 0 ? (
          <>
            <button className="button secondary" disabled={busy} onClick={() => void onMutate({ version: roomVersion, action: "clear_seat", port })}>
              清座
            </button>
            <button className="button secondary" disabled={busy} onClick={() => void onMutate({ version: roomVersion, action: "kick_user", targetUserId: seat.userId })}>
              踢出
            </button>
          </>
        ) : null}
      </div>
    </li>
  );
}
