"use client";
import { useRef, type RefObject } from "react";
import type { LaunchEnvelopeV1, RuntimeCheckpointAvailabilityV1, RuntimeStateV1 } from "./runtime/contract";
import { AppIcon } from "@/components/app-icon";
import { PlayerFullscreenControl } from "./player-fullscreen-control";
import { PlayerHudHandle } from "./player-hud-handle";
import { useMobilePlayerLayout } from "./player-layout";
import { hasEmulatorSettings } from "./player-settings";
import type { PlayerTouchStick } from "./use-player-touch-stick";
import type { SaveUploadProgress } from "./draft-upload";

type Props = {
  immersive?: boolean;
  envelope: LaunchEnvelopeV1;
  state: RuntimeStateV1;
  availability: RuntimeCheckpointAvailabilityV1;
  busy: boolean;
  status: string;
  uploadProgress?: SaveUploadProgress | null;
  visible: boolean;
  desktopPointer?: boolean;
  menu: boolean;
  debugOpen: boolean;
  onDebug: () => void;
  onMenu: () => void;
  onControlError: (message: string) => void;
  onInteract: () => Promise<void>;
  onReveal: () => void;
  onHover: (value: boolean) => void;
  onFocus: (value: boolean) => void;
  onPause: () => void;
  touchGamepad?: {enabled: boolean; toggle: () => void | Promise<void>} | null;
  touchStick?: PlayerTouchStick | null;
  onSave: () => void;
  onExit: () => void;
  onInputMapping?: () => void;
  onSettings: () => void;
  onSurfaceClick?: () => void;
  onGameEditor?: () => void;
  onShareLink?: () => void;
  onUseCover?: () => void;
  moreButtonRef?: RefObject<HTMLButtonElement | null>;
  roomActive?: boolean;
  onRoom?: () => void;
};
export function PlayerToolbar({ moreButtonRef, ...props }: Props) {
  const { envelope, state, availability, busy, visible, onReveal, onHover, onFocus, onPause, onSave, onExit } = props;
  const controls = controlState(envelope.runtime.capabilities, state, availability, busy);
  const toolbarRef = useRef<HTMLElement>(null);
  const mobile = useMobilePlayerLayout();
  if (props.immersive) { return null; }
  return <>
    <PlayerHudHandle visible={visible} toolbarRef={toolbarRef} onReveal={onReveal} desktopPointer={!!props.desktopPointer} onHover={onHover} onInteract={props.onInteract} />
    <header ref={toolbarRef} inert={!visible} className={`player-toolbar${visible ? " is-visible" : ""}`} onPointerEnter={() => {if (props.desktopPointer) {onHover(true);}}} onPointerLeave={() => {if (props.desktopPointer) {onHover(false);}}} onFocusCapture={(event) => onFocus(!props.desktopPointer || event.target.matches(":focus-visible"))} onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) { onFocus(false); } }}
      onClickCapture={(event) => {
        if (props.desktopPointer) {
          if (event.detail > 0) { onFocus(false); }
          const target = event.target as HTMLElement | null;
          if (!target?.closest("[data-player-no-pause]")) { void props.onInteract(); }
        }
      }}>
      <button className="player-back button ghost icon-only" aria-label="返回并退出游戏" onClick={onExit}><AppIcon name="arrow-left" /></button>
      <PlayerSyncStatus {...props} />
      <div className="player-actions">
        {props.onRoom ? <button className="player-control" data-player-no-pause="" aria-pressed={props.roomActive} onClick={props.onRoom}><AppIcon name="gamepad-2" />{props.roomActive ? "联机房间" : "开启联机"}</button> : null}
        {!mobile ? <button className="player-control player-debug-control" aria-pressed={props.debugOpen} onClick={props.onDebug}><AppIcon name="chip" />调试信息</button> : null}
        <button className="player-control player-save-button player-context-action is-primary" disabled={controls.saveDisabled} onClick={onSave}><AppIcon name="save" />{envelope.runtime.checkpoint?.semantics === "GAME_SAVE" ? "同步存档" : mobile ? "保存" : "创建存档"}</button>
        <ToolbarPauseControl state={state} disabled={controls.pauseDisabled} desktopPointer={!!props.desktopPointer} onPause={onPause} />
        {!props.desktopPointer && props.touchGamepad ? <ToolbarTouchGamepad touchGamepad={props.touchGamepad} ready={controls.ready} /> : null}
        <div className="player-menu-wrap">
          <button ref={moreButtonRef} id="player-more-button" className="player-control is-icon" data-player-no-pause={props.roomActive ? "" : undefined} aria-label="更多操作" aria-haspopup="menu" aria-expanded={props.menu} onClick={props.onMenu}><AppIcon name="more" /></button>
          {props.menu ? <PlayerMenu {...props} controls={controls} /> : null}
        </div>
      </div>
    </header>
  </>;
}
function ToolbarTouchGamepad({ touchGamepad, ready }: { touchGamepad: NonNullable<Props["touchGamepad"]>; ready: boolean }) {
  const label = touchGamepad.enabled ? "隐藏虚拟手柄" : "显示虚拟手柄";
  return (
    <button className="player-control is-icon is-toggle" aria-label={label} title={label} aria-pressed={touchGamepad.enabled} disabled={!ready} onClick={() => { void touchGamepad.toggle(); }}>
      <AppIcon name={touchGamepad.enabled ? "gamepad-2" : "gamepad-2-off"} />
    </button>
  );
}
function ToolbarPauseControl({state, disabled, desktopPointer, onPause}: {state: RuntimeStateV1; disabled: boolean; desktopPointer: boolean; onPause: () => void}) {
  const resume = state === "PAUSED" && !desktopPointer;
  return <button className="player-control is-icon" aria-label={resume ? "继续" : "暂停"} aria-pressed={state === "PAUSED"} disabled={disabled} onClick={desktopPointer ? undefined : onPause}><AppIcon name={resume ? "play" : "pause"} /></button>;
}
function PlayerMenu(props: Props & { controls: ReturnType<typeof controlState> }) {
  const { controls, onMenu, onSettings, onUseCover, onExit, onControlError } = props;
  const noPause = props.roomActive ? "" : undefined;
  return <>
    <button className="player-menu-backdrop" tabIndex={-1} data-player-no-pause={noPause} aria-label="关闭更多操作" onClick={props.roomActive ? onMenu : (props.onSurfaceClick ?? onMenu)} />
    <div className="player-menu" role="menu" aria-label="Player 更多操作">
      <header className="player-menu-head"><div><small>Retrom Player</small><strong>更多操作</strong></div><button data-player-no-pause={noPause} aria-label="关闭更多操作" onClick={onMenu}><AppIcon name="x" /></button></header>
      <div className="player-menu-runtime"><i /><span><strong>{playerStatus(props).label}</strong><small>{props.state === "PAUSED" ? "当前已暂停" : props.envelope.session.coreName}</small></span></div>
      {onUseCover ? <button role="menuitem" aria-label="选用当前截图为封面" disabled={controls.coverDisabled} onClick={onUseCover}><AppIcon name="library" /><span>选用当前截图为封面</span></button> : null}
      {props.onGameEditor ? <button role="menuitem" aria-label="游戏修改" disabled={!controls.ready} onClick={props.onGameEditor}><AppIcon name="settings" /><span>游戏修改</span></button> : null}
      {props.onInputMapping ? <button role="menuitem" data-player-no-pause={noPause} aria-label="自定义按键" onClick={props.onInputMapping}><AppIcon name="gamepad-2" /><span>自定义按键</span></button> : null}
      {controls.settingsAvailable ? <button role="menuitem" aria-label="模拟器设置" disabled={!controls.ready} onClick={onSettings}><AppIcon name="settings" /><span>模拟器设置</span></button> : null}
      {!props.desktopPointer && props.touchStick ? <TouchStickMenuItem stick={props.touchStick} /> : null}
      <PlayerFullscreenControl menu onError={onControlError} />
      {props.onShareLink ? <button role="menuitem" data-player-no-pause={noPause} aria-label="复制游戏链接" onClick={props.onShareLink}><AppIcon name="share" /><span>复制游戏链接</span></button> : null}
      <hr />
      <button role="menuitem" aria-label="退出游戏" className="is-danger" onClick={onExit}><AppIcon name="log-out" /><span>退出游戏</span></button>
    </div>
  </>;
}
/** The stick mode is fixed for a running game, so a changed choice says when it will apply. */
function TouchStickMenuItem({stick}: {stick: PlayerTouchStick}) {
  const label = stick.mode === "FLOATING" ? "浮动摇杆" : "固定摇杆";
  return <button role="menuitem" aria-label={`摇杆模式：${label}${stick.pending ? "，下次进入游戏生效" : ""}`}
    title={stick.mode === "FLOATING" ? "按下处即为摇杆中心，切换为固定摇杆" : "摇杆中心固定，切换为浮动摇杆"} onClick={stick.toggle}>
    <AppIcon name="gamepad-2" />
    <span className="player-menu-option"><span>摇杆模式：{label}</span>
      {stick.pending ? <small role="status">下次进入游戏生效</small> : null}</span>
  </button>;
}
function controlState(capabilities: LaunchEnvelopeV1["runtime"]["capabilities"], state: RuntimeStateV1, availability: RuntimeCheckpointAvailabilityV1, busy: boolean) {
  const ready = state === "RUNNING" || state === "PAUSED";
  return {
    ready,
    pauseDisabled: !ready || !capabilities.pause,
    saveDisabled: !ready || !availability.available || busy,
    coverDisabled: !ready || !capabilities.screenshot || busy,
    settingsAvailable: hasEmulatorSettings(capabilities),
  };
}
function PlayerSyncStatus(props: StatusProps) {
  const {label, pending} = playerStatus(props);
  return <div className={`player-sync-status${pending ? " is-busy" : ""}`} role="status" aria-label={label}><i /><span>{label}</span></div>;
}

type StatusProps = Pick<Props, "busy" | "status" | "uploadProgress" | "state" | "availability" | "envelope">;
function playerStatus({ busy, status, uploadProgress, state, availability, envelope }: StatusProps) {
  switch (state) {
    case "FAILED": return {label: "游戏运行失败", pending: false};
    case "EXITING": return {label: "正在退出…", pending: false};
    case "EXITED": return {label: "游戏已结束", pending: false};
  }
  const starting = state === "CREATED" || state === "MOUNTING";
  const busyLabel = uploadProgress && uploadProgress.totalBytes > 0
    ? `正在同步… ${Math.min(100, Math.round((uploadProgress.uploadedBytes / uploadProgress.totalBytes) * 100))}%`
    : "正在同步…";
  const label = busy ? busyLabel : status || (starting ? "正在连接…" : checkpointStatus(envelope, availability));
  return {label, pending: busy || starting};
}

function checkpointStatus(envelope: LaunchEnvelopeV1, availability: RuntimeCheckpointAvailabilityV1) {
  if (!availability.available) { return "游戏运行中"; }
  return envelope.runtime.checkpoint?.semantics === "GAME_SAVE" ? "有待同步的游戏数据" : "可创建存档";
}
