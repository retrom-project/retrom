"use client";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useRouter } from "next/navigation";
import { api, result, ApiError } from "@/lib/api/client";
import { useResource } from "@/lib/use-resource";
import { ResourceState } from "@/components/resource-state";
import { useAuth } from "@/features/auth/auth-provider";
import type { Schema } from "@/lib/api/types";
import type {
  PlayerRuntimeV1,
  RuntimeFinalSnapshotV1,
} from "./runtime/contract";
import { validateLaunchEnvelopeBoundary } from "./runtime/envelope";
import { usePlayerSession } from "./use-player-session";
import { usePlayerControls } from "./use-player-controls";
import { useRuntimeShortcuts } from "./use-runtime-shortcuts";
import { useSaveSession } from "./use-save-session";
import { PlayerToolbar } from "./player-toolbar";
import { PlayerSaveChoice } from "./player-save-choice";
import { focusPlayerMenu } from "./player-menu-navigation";
import { PlayerExitDialog } from "./player-exit-dialog";
import { usePlayerExit } from "./use-player-exit";
import { usePlayerSelfExit } from "./use-player-self-exit";
import { useToast } from "@/components/toast-provider";
import { PlayerFeedback } from "./player-feedback";
import { useReviewCover } from "./use-review-cover";
import type { ContentLoading } from "./content-loading";
import { usePlayerVolume } from "./use-player-volume";
import { usePlayerHud } from "./use-player-hud";
import {PlayerHudDismiss} from "./player-hud-dismiss";
import { usePlayerEditor } from "./use-player-editor";
import { GameEditorPanel } from "./game-editor-panel";
import { usePlayerSettings } from "./use-player-settings";
import { EmulatorSettingsLayer, type EmulatorSettingsCapabilities } from "./player-settings";
import { useMobilePlayerLayout, usePlayerDebugState, useDesktopPlayerPointer } from "./player-layout";
import { usePlayerSurfacePause } from "./use-player-surface-pause";
import { PlayerDebugPanel } from "./player-debug-panel";
import { createPlayerHostNetworkTracker, type PlayerHostNetworkTracker } from "./player-network-debug";
import { AppIcon } from "@/components/app-icon";
import { ControlGuideSheet } from "@/components/control-guide-sheet";
import { usePlayerControlGuide } from "./use-player-control-guide";
import { usePlayerOrientation, useOrientationPause } from "./use-player-orientation";
import { markImmersivePlayerReturn } from "@/features/immersive/active-gamepad";
import {usePlayerPresentation} from "./use-player-presentation";
import {usePlayerTouchGamepad} from "./use-player-touch-gamepad";
import {usePlayerMenu} from "./use-player-menu";
import {PlayerStickRestartDialog, usePlayerStickRestart} from "./player-stick-restart";
import { usePlayerGameFocus } from "./player-focus";
import { useWakeLock } from "@/lib/use-wake-lock";
import { HostRoomBridge, usePlayerHostRoom } from "@/features/rooms/host-room-bridge";
export function PlayerShell({
  runId,
  returnTo,
  roomId,
  contentLoading,
  defaultDebugOpen = false,
}: {
  runId: string;
  returnTo: string;
  roomId?: string;
  contentLoading: ContentLoading;
  defaultDebugOpen?: boolean;
}) {
  const { context } = useAuth();
  const ownerId = context?.user?.id ?? "";
  const hostNetwork = useHostNetworkTracker(runId);
  const loader = useCallback(async () => {
    if (!ownerId) {
      throw new Error("请登录后运行游戏。");
    }
    const data = result(
      await api.GET("/api/v1/runs/{runId}", { params: { path: { runId } } }),
    );
    validateLaunchEnvelopeBoundary(data.envelope);
    return data;
  }, [runId, ownerId]);
  const run = useResource(loader);
  const orientation = usePlayerOrientation();
  const presentation = usePlayerPresentation(orientation);
  // Portrait and a lost fullscreen share one gate: the same instance pauses until the display is restored.
  const gate = {...orientation, portrait: orientation.blocked, blocked: orientation.blocked || presentation.lost};
  return (
    <ResourceState resource={run}>
      {(data) => (
        <PlayerContent
          run={data}
          ownerId={ownerId}
          returnTo={returnTo}
          initialRoomId={roomId}
          contentLoading={contentLoading}
          defaultDebugOpen={defaultDebugOpen}
          orientation={gate}
          presentation={presentation}
          hostNetwork={hostNetwork}
        />
      )}
    </ResourceState>
  );
}
function PlayerContent({
  run,
  ownerId,
  returnTo,
  initialRoomId,
  contentLoading,
  defaultDebugOpen,
  orientation,
  presentation,
  hostNetwork,
}: {
  run: Schema<"Run">;
  orientation: ReturnType<typeof usePlayerOrientation> & {portrait: boolean};
  presentation: ReturnType<typeof usePlayerPresentation>;
  ownerId: string;
  returnTo: string;
  initialRoomId?: string;
  contentLoading: ContentLoading;
  defaultDebugOpen: boolean;
  hostNetwork: RefObject<PlayerHostNetworkTracker | null>;
}) {
  const router = useRouter();
  const envelope = validateLaunchEnvelopeBoundary(run.envelope);
  useRegisterHostNetworkEnvelope(hostNetwork, envelope);
  const native = envelope.runtime.checkpoint?.semantics === "GAME_SAVE";
  const saves = useSaveSession(run, ownerId, native);
  const reviewCover = useReviewCover(run);
  const mobile = useMobilePlayerLayout();
  const desktopPointer = useDesktopPlayerPointer();
  const immersive = returnTo.startsWith("/immersive");
  const [debugOpen, setDebugOpen] = usePlayerDebugState(defaultDebugOpen, immersive);
  const { notify } = useToast();
  const reportError = useCallback((message: string) => notify({ tone: "bad", message }), [notify]);
  const exitRequest = useRef<() => void>(() => {});
  const exitDismiss = useRef<() => boolean>(() => false);
  const [saveChoice, setSaveChoice] = useState(false);
  const controlGuide = usePlayerControlGuide(envelope);
  const [restore, setRestore] = useState<RuntimeFinalSnapshotV1 | null>(null);
  const [restartKey, setRestartKey] = useState(0);
  const hostRoom = usePlayerHostRoom(run, envelope, initialRoomId, reportError);
  const { commit, settle } = saves;
  const openExitMenu = useCallback(() => exitRequest.current(), []);
  const dismissExitMenu = useCallback(() => exitDismiss.current(), []);
  const restartSession = useCallback((snapshot: RuntimeFinalSnapshotV1 | null) => {
    setRestore(snapshot);
    setRestartKey((value) => value + 1);
  }, []);
  const selfExit = usePlayerSelfExit({
    native,
    review: run.purpose === "review",
    hasDraft: Boolean(saves.draft),
    lastSyncedSnapshot: saves.lastSyncedSnapshot,
    commit,
    settle,
    openExitMenu,
    dismissExitMenu,
    onRestartSession: restartSession,
    reportError,
  });
  const unmountSnapshot = useCallback(
    async (snapshot: RuntimeFinalSnapshotV1) => {
      if (!await commit(snapshot, null)) { throw new Error("退出存档尚未同步，草稿已保留，请在我的存档中重试或导出。"); }
    },
    [commit],
  );
  const { mount, runtime, state, error, availability, step, tasks, startupTransfer, networkWaiting, startupInteraction } = usePlayerSession(
    run,
    saves.nativeChanged,
    selfExit.requestExit,
    restore,
    unmountSnapshot,
    ownerId,
    contentLoading,
    saves.settle,
    !orientation.blocked,
    restartKey,
  );
  const { menu, setMenu, toggle: toggleMenu, pauseForTouch } = usePlayerMenu({ immersive, desktopPointer, running: () => runtime.current?.getState() === "RUNNING",
    onImmersive: () => requestExitMenu(), onPause: () => command(pause()) });
  const volume = usePlayerVolume(runtime, state, returnTo.startsWith("/immersive"), reportError);
  const toggleMute = usePlayerMute(volume);
  const settings = usePlayerSettings(runtime, state, envelope.runtime.coreId, envelope.runtime.capabilities, reportError);
  const editor = usePlayerEditor(runtime, state, reportError);
  const touchGamepad = usePlayerTouchGamepad(runtime, state, envelope.runtime.coreId, reportError);
  const stick = usePlayerStickRestart({runtime, state, envelope, availability, onOpen: () => setMenu(false), onRestore: setRestore, onError: reportError});
  useWakeLock(shouldHoldPlayerWakeLock(state, error, orientation.blocked));

  async function pause() {
    if (orientation.blocked) { return; }
    orientationPause.manualPause();
    const instance = readyRuntime(runtime.current);
    if (!instance || !instance.getCapabilities().pause) {
      return;
    }
    if (instance.getState() === "PAUSED") {
      await instance.resume();
      restoreGameFocus();
    } else {
      await instance.pause();
    }
  }
  function command(action: Promise<void> | undefined) {
    void action?.catch((failure: unknown) => reportError(failure instanceof Error ? failure.message : "运行操作失败。"));
  }
  async function leave() {
    presentation.stop();
    try {await runtime.current?.exit();}
    finally {await presentation.restore();}
    if (!saves.draft) {
      const response = await api.DELETE("/api/v1/runs/{runId}", { params: { path: { runId: run.id } } });
      if (response.error) { throw new ApiError(response.error.code, response.error.message, response.response.status); }
    }
    if (immersive) { markImmersivePlayerReturn(); }
    router.replace(
      returnTo.startsWith("/") && !returnTo.startsWith("//")
        ? returnTo
        : "/library",
    );
  }
  const exit = usePlayerExit({ runtime, immersive, native, hasDraft: !!saves.draft, saving: saves.busy, retry: saves.retry, capture: saves.capture, leave, reportError });
  useEffect(() => {
    exitRequest.current = () => void exit.request();
    exitDismiss.current = exit.dismiss;
  }, [exit]);
  const overlays = playerOverlayState({ exit, menu, saveChoice, controlsOpen: controlGuide.open, stickNotice: stick.dialog.open, settings, debugOpen, editor, orientationBlocked: orientation.blocked });
  const orientationPause = useOrientationPause(runtime, state, orientation.blocked, overlays.pinned || saves.busy, reportError);
  const surface = usePlayerSurfacePause(runtime, !desktopPointer || orientation.blocked, orientationPause.manualPause, reportError);
  const hud = usePlayerHud(state, playerHudPinned(desktopPointer, overlays, settings.open, menu), desktopPointer);
  const restoreGameFocus = usePlayerGameFocus({ runtime, mount, state, suppressInput: overlays.suppressInput, hudVisible: hud.visible });
  function resumeFromSurface() {
    setMenu(false);
    hud.hide();
    presentation.retry();
    if (desktopPointer) {command(surface.resume().then(() => restoreGameFocus()));}
    else if (runtime.current?.getState() === "PAUSED") {command(pause());}
    restoreGameFocus();
  }
  function requestExitMenu() { setMenu(false); void exit.request(); }
  const ended = selfExit.resolveEnded(state);
  function showMenu() { hud.show(); if (immersive) { requestExitMenu(); } else { setMenu((value) => !value); } }
  const inputSuppressed = overlays.suppressInput;
  useRuntimeShortcuts({ runtime, state, immersive, suppressed: inputSuppressed, onMenu: showMenu, onPause: () => command(pause()), onError: reportError });
  usePlayerControls(runtime, showMenu, () => command(pause()), {
    suppressInput: inputSuppressed,
    state,
    menuOpen: immersive ? exit.open : menu,
    immersive,
    dialogOpen: overlays.dialogOpen,
    onCancel: () => cancelPlayerOverlay({ editor, controlGuide, exit, allowExitCancel: state !== "EXITED" || Boolean(saves.draft), closeSaveChoice: () => setSaveChoice(false) }),
    onFailure: reportError,
  });
  useEffect(() => { if (menu) { focusPlayerMenu(); } }, [menu]);
  useBeforeUnloadGuard(hasPendingSaveWork(saves));
  return (
    <div className={`player-shell${immersive ? " is-immersive" : ""}`}>
      <div className="player-stage" inert={orientation.blocked}>
        <div className="player-runtime-mount" ref={mount} />
        <PlayerNetworkNotice waiting={networkWaiting} state={state} />
      </div>
      {!orientation.blocked ? <PlayerToolbar immersive={immersive}
        envelope={envelope}
        state={state}
        availability={availability}
        busy={saves.busy || reviewCover.busy}
        status={saves.status}
        visible={hud.visible}
        desktopPointer={desktopPointer}
        touchGamepad={touchGamepad}
        touchStick={stick.touchStick}
        menu={!immersive && menu}
        onMenu={toggleMenu}
        onControlError={reportError}
        onInteract={surface.pause}
        onReveal={() => { hud.show(); pauseForTouch(); }}
        onHover={hud.onHover}
        onFocus={hud.onFocus}
        onSurfaceClick={resumeFromSurface}
        onPause={() => command(pause())}
        onSave={() => { command(surface.pause().then(() => {
          const instance = readyRuntime(runtime.current);
          if (!instance) {
            return;
          }
          if (!native && run.purpose === "play" && saves.currentSave) {
            setSaveChoice(true);
          } else {
            void saves.capture(instance, native ? "EXPORT" : "CAPTURE");
          }
        })); }}
        onExit={() => command(surface.pause().then(requestExitMenu))}
        onControls={controlGuideAction(controlGuide.guide, () => { setMenu(false); command(surface.pause().then(controlGuide.show)); })}
        onSettings={() => { setMenu(false); command(surface.pause().then(settings.show)); }}
        moreButtonRef={controlGuide.triggerRef}
        onGameEditor={editor.editor ? () => { setMenu(false); command(surface.pause().then(editor.show)); } : undefined}
        debugOpen={debugOpen}
        onDebug={() => setDebugOpen(!debugOpen)}
        roomActive={hostRoom.active}
        onRoom={hostRoom.onRoom}
        onUseCover={
          run.purpose === "review"
            ? () => void reviewCover.save(readyRuntime(runtime.current))
            : undefined
        }
      /> : null}
      <PlayerHudDismiss visible={hud.visible} enabled={overlays.surfaceDismissible} state={state} immersive={immersive} onDismiss={resumeFromSurface} />
      <PlayerOrientationLayer blocked={orientation.blocked} portrait={orientation.portrait} known={orientation.known} presentation={presentation} exitActive={exit.active} title={envelope.session.title} state={state} immersive={immersive} settingsOpen={settings.open} onReturn={requestExitMenu} onResume={resumeFromSurface} />
      <PlayerDebugPanel open={debugOpen} runtime={runtime} envelope={envelope} state={state} volume={volume.volume} hostNetwork={hostNetwork} networkWaiting={networkWaiting} saveDiagnostics={saveDiagnosticsProps(native, run.purpose, contentLoading, availability, saves)} />
      <EmulatorSettingsLayer open={settings.open} mobile={mobile} capabilities={envelope.runtime.capabilities} volume={volume.volume} muted={volume.volume === 0} renderingMode={settings.mode} renderResolution={settings.renderResolution} onHold={hud.show}
        onVolume={volume.change} onMute={toggleMute}
        onRenderingMode={(value) => void settings.changeVideo(value)} onRenderResolution={(value) => void settings.changeRenderResolution(value)} onOpenPanel={settings.navigate} onClose={() => settings.navigate("close")} />
      <PlayerSaveChoice open={saveChoice} save={saves.currentSave} onClose={() => setSaveChoice(false)}
        onSelect={(save) => {
          setSaveChoice(false);
          const instance = readyRuntime(runtime.current);
          if (instance) { void saves.capture(instance, "CAPTURE", save); }
        }} />
      <PlayerControlGuideLayer controlGuide={controlGuide} envelope={envelope} mobile={mobile} />

      <PlayerFeedback
        startupInteraction={startupInteraction}
        onStartupChoice={choiceId => {
          if (!startupInteraction) {return;}
          void runtime.current?.respondToStartupInteraction?.(startupInteraction.id, choiceId).catch(failure => reportError(failure.message));
        }}
        onCancelStartup={() => {void runtime.current?.exit().then(() => leave()).catch(failure => reportError(failure.message));}}
        error={error}
        state={state}
        step={step}
        tasks={tasks}
        startupTransfer={startupTransfer}
        networkWaiting={networkWaiting}
        draft={saves.draft}
        status={saves.status}
        busy={saves.busy}
        background={saves.background}
        preview={saves.preview}
        review={run.purpose === "review"}
        onRetry={() => void saves.retry(runtime.current)}
        onRestore={() => setRestore(saves.preview)}
        onReturn={requestExitMenu}
      />

      <PlayerStickRestartDialog {...stick.dialog} onContinue={() => {stick.dialog.onContinue(); resumeFromSurface();}} />
      {!editor.open ? <PlayerExitDialog immersive={immersive} native={native} available={availability.available} draft={!!saves.draft} ended={state === "EXITED"} endedMessage={ended.endedMessage} controller={exit} onGameEditor={editor.editor ? () => void editor.show() : undefined} emulatorSettings={immersiveEmulatorSettings(immersive, envelope.runtime.capabilities, volume.volume, settings, volume.change, toggleMute)} onRestart={ended.onRestart} /> : null}
      {editor.open && editor.editor ? <GameEditorPanel editor={editor.editor} immersive={immersive} native={native} onClose={editor.close} /> : null}
      <HostRoomBridge roomId={hostRoom.roomId} currentUserId={ownerId} runtime={runtime.current} runtimeState={state} videoMode={settings.mode} open={hostRoom.open} onClosePanel={() => { hostRoom.closePanel(); restoreGameFocus(); }} onRoomClosed={hostRoom.onRoomClosed} />
    </div>
  );
}

function cancelPlayerOverlay({ editor, controlGuide, exit, allowExitCancel, closeSaveChoice }: {
  editor: { open: boolean; close: () => void };
  controlGuide: { open: boolean; close: () => void };
  exit: { open: boolean; cancel: () => Promise<void> };
  allowExitCancel: boolean;
  closeSaveChoice: () => void;
}) {
  if (editor.open) { editor.close(); }
  else if (controlGuide.open) { controlGuide.close(); }
  else if (exit.open) { if (allowExitCancel) { void exit.cancel(); } }
  else { closeSaveChoice(); }
}

function controlGuideAction(guide: ReturnType<typeof usePlayerControlGuide>["guide"], action: () => void) {
  return guide ? action : undefined;
}

function PlayerControlGuideLayer({ controlGuide, envelope, mobile }: {
  controlGuide: ReturnType<typeof usePlayerControlGuide>;
  envelope: ReturnType<typeof validateLaunchEnvelopeBoundary>;
  mobile: boolean;
}) {
  return (
    <ControlGuideSheet
      open={controlGuide.open}
      onClose={controlGuide.close}
      guide={controlGuide.guide}
      coreName={controlGuide.coreName}
      platformName={envelope.session.platformName}
      placement={mobile ? "bottom" : "right"}
      defaultDevice={mobile ? "touch" : "keyboard"}
      returnFocusRef={controlGuide.triggerRef}
    />
  );
}

function saveDiagnosticsProps(
  native: boolean,
  purpose: Schema<"Run">["purpose"],
  contentLoading: ContentLoading,
  availability: ReturnType<typeof usePlayerSession>["availability"],
  saves: ReturnType<typeof useSaveSession>,
) {
  return {
    native,
    purpose: purpose === "review" ? ("review" as const) : ("play" as const),
    contentLoading,
    availability,
    busy: saves.busy,
    background: saves.background,
    scheduled: saves.scheduled,
    hasDraft: Boolean(saves.draft),
    statusText: saves.status,
    syncMetrics: saves.syncMetrics,
  };
}

function useHostNetworkTracker(runId: string): RefObject<PlayerHostNetworkTracker | null> {
  const trackerRef = useRef<PlayerHostNetworkTracker | null>(null);
  useEffect(() => {
    const startMs = typeof performance !== "undefined" ? performance.now() : 0;
    const next = createPlayerHostNetworkTracker(window, startMs);
    trackerRef.current = next;
    return () => {
      next.dispose();
      if (trackerRef.current === next) {
        trackerRef.current = null;
      }
    };
  }, [runId]);
  return trackerRef;
}

function useRegisterHostNetworkEnvelope(
  hostNetwork: RefObject<PlayerHostNetworkTracker | null>,
  envelope: ReturnType<typeof validateLaunchEnvelopeBoundary>,
) {
  useEffect(() => {
    hostNetwork.current?.registerEnvelope(envelope);
  }, [hostNetwork, envelope]);
}

function usePlayerMute(volume: { volume: number; change: (value: number) => void }) {
  const remembered = useRef(1);
  return () => {
    if (volume.volume) { remembered.current = volume.volume; volume.change(0); }
    else { volume.change(remembered.current); }
  };
}

function hasPendingSaveWork(saves: { draft: unknown; busy: boolean; scheduled: boolean }) {
  return Boolean(saves.draft || saves.busy || saves.scheduled);
}

function useBeforeUnloadGuard(active: boolean) {
  useEffect(() => {
    if (!active) { return; }
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [active]);
}

function readyRuntime(instance: PlayerRuntimeV1 | null) {
  return instance && ["RUNNING", "PAUSED"].includes(instance.getState())
    ? instance
    : null;
}

function immersiveEmulatorSettings(
  immersive: boolean,
  capabilities: EmulatorSettingsCapabilities,
  volume: number,
  settings: ReturnType<typeof usePlayerSettings>,
  onVolume: (value: number) => void,
  onMute: () => void,
) {
  if (!immersive) { return undefined; }
  return {
    capabilities,
    volume,
    muted: volume === 0,
    renderingMode: settings.mode,
    renderResolution: settings.renderResolution,
    onVolume,
    onMute,
    onRenderingMode: (value: Parameters<typeof settings.changeVideo>[0]) => void settings.changeVideo(value),
    onRenderResolution: (value: Parameters<typeof settings.changeRenderResolution>[0]) => void settings.changeRenderResolution(value),
  };
}

function playerHudPinned(desktopPointer: boolean, overlays: {dialogOpen: boolean; pinned: boolean}, settingsOpen: boolean, menuOpen: boolean) {
  return desktopPointer ? overlays.dialogOpen || settingsOpen || menuOpen : overlays.pinned;
}

/** Non-blocking: input still reaches the game, which continues once the network returns. */
function PlayerNetworkNotice({ waiting, state }: { waiting: boolean; state: string }) {
  const visible = waiting && ["RUNNING", "PAUSED", "CHECKPOINTING"].includes(state);
  return <div className="player-network-notice" role="status" aria-live="polite">
    {visible ? <span className="player-network-pill"><AppIcon name="warning" /><strong>网络连接中断，正在重新连接…</strong><small>恢复后会从这里继续，也可以退出游戏。</small></span> : null}
  </div>;
}

function PlayerPauseOverlay({ state, immersive, settingsOpen, onResume }: { state: string; immersive: boolean; settingsOpen: boolean; onResume: () => void }) {
  if (state !== "PAUSED" || immersive) { return null; }
  return <button className={`player-pause-overlay is-visible${settingsOpen ? " is-settings-passthrough" : ""}`} onClick={onResume}><span className="player-pause-pill"><AppIcon name="pause" /><strong>已暂停</strong><small>点击游戏画面继续</small></span></button>;
}

type OverlayInput = {
  exit: { open: boolean; active: boolean }; menu: boolean; saveChoice: boolean; controlsOpen: boolean; stickNotice: boolean;
  settings: { open: boolean }; orientationBlocked: boolean; debugOpen: boolean; editor: { open: boolean; pending: boolean };
};
function playerOverlayState(input: OverlayInput) {
  const { exit, menu, settings, debugOpen, editor, orientationBlocked } = input;
  const prompt = input.saveChoice || input.controlsOpen || input.stickNotice;
  const dialogOpen = exit.active || prompt || editor.open;
  return {
    dialogOpen,
    suppressInput: orientationBlocked || dialogOpen || menu || settings.open || editor.pending,
    pinned: overlayPinned(input, prompt),
    surfaceDismissible: !dialogOpen && !settings.open && !debugOpen && !orientationBlocked,
  };
}
/** Overlays that keep the toolbar shown while open. */
function overlayPinned({ exit, menu, settings, debugOpen, editor }: OverlayInput, prompt: boolean) {
  return exit.open || menu || prompt || settings.open || debugOpen || editor.open;
}

function PlayerOrientationLayer({blocked, portrait, known, presentation, exitActive, title, state, immersive, settingsOpen, onReturn, onResume}: {
  blocked: boolean; portrait: boolean; known: boolean; presentation: ReturnType<typeof usePlayerPresentation>; exitActive: boolean; title: string;
  state: string; immersive: boolean; settingsOpen: boolean; onReturn: () => void; onResume: () => void;
}) {
  if (!blocked) {return <PlayerPauseOverlay state={state} immersive={immersive} settingsOpen={settingsOpen} onResume={onResume} />;}
  if (exitActive) {return null;}
  const {attempting, lockable} = presentation;
  if (!portrait) {
    return <section className="player-orientation-gate" aria-label="恢复全屏提示">
        <p>已退出全屏</p>
        <h1>游戏已暂停</h1>
        <strong>{title}</strong>
        <small>全屏显示被手势、切换应用或系统提示中断。恢复全屏后继续游戏，也可以保持当前显示继续。</small>
        <div className="player-orientation-actions">
          <button className="button" onClick={presentation.enter}>恢复全屏并继续</button>
          <button className="button secondary" onClick={presentation.decline}>不全屏继续</button>
          <button className="button secondary" onClick={onReturn}>返回并退出游戏</button>
        </div>
      </section>;
  }
  return <section className="player-orientation-gate" aria-label="横屏游玩提示">
        <div className="player-rotate-mark" aria-hidden="true"><span>↻</span></div>
        <p>横屏游玩</p>
        <h1>{!known ? "正在确认屏幕方向…" : attempting ? "正在尝试横屏全屏…" : "请将手机横屏后开始游戏"}</h1>
        <strong>{title}</strong>
        <small>{attempting ? "正在调整显示方向，请稍候。" : lockable ? "竖屏时游戏暂停并禁用操作。点击下方按钮自动横屏，或关闭手机的旋转锁定后将手机横放。"
          : "竖屏时游戏暂停并禁用操作。关闭手机的旋转锁定，再将手机横放即可继续。"}</small>
        <div className="player-orientation-actions">
          {lockable && !attempting ? <button className="button" onClick={presentation.enter}>进入横屏全屏</button> : null}
          <button className="button secondary" onClick={onReturn}>返回并退出游戏</button>
        </div>
      </section>;
}

function shouldHoldPlayerWakeLock(state: string, error: string, blocked: boolean): boolean {
  return !blocked && (state === "RUNNING" || (state === "MOUNTING" && !error));
}
