"use client";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useRouter } from "next/navigation";
import { api, result } from "@/lib/api/client";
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
import { focusPlayerMenu } from "./player-menu-navigation";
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
import { usePlayerSettings } from "./use-player-settings";
import { useMobilePlayerLayout, usePlayerDebugState, useDesktopPlayerPointer } from "./player-layout";
import { usePlayerSurfacePause } from "./use-player-surface-pause";
import { createPlayerHostNetworkTracker, type PlayerHostNetworkTracker } from "./player-network-debug";
import { AppIcon } from "@/components/app-icon";
import { useGameLinkShare } from "@/components/share-game-link";
import { usePlayerInputProfiles, useSyncPlayerInputRuntime } from "./use-player-input-profiles";
import { PlayerSecondaryOverlays } from "./player-input-mapping-layer";
import { useInputProfileEditable } from "@/features/input-profiles/use-input-editable";
import { usePlayerOrientation, useOrientationPause } from "./use-player-orientation";
import { markImmersivePlayerReturn } from "@/features/immersive/active-gamepad";
import {usePlayerPresentation} from "./use-player-presentation";
import {usePlayerTouchGamepad} from "./use-player-touch-gamepad";
import {usePlayerMenu} from "./use-player-menu";
import {usePlayerStickRestart} from "./player-stick-restart";
import { usePlayerGameFocus } from "./player-focus";
import { useWakeLock } from "@/lib/use-wake-lock";
import { usePlayerHostRoom } from "@/features/rooms/host-room-bridge";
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
  const gameShare = useGameLinkShare();
  const reportError = useCallback((message: string) => notify({ tone: "bad", message }), [notify]);
  const exitRequest = useRef<() => void>(() => {});
  const exitDismiss = useRef<() => boolean>(() => false);
  const [saveChoice, setSaveChoice] = useState(false);
  const [activeLoading, setActiveLoading] = useState<ContentLoading>(contentLoading);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const inputProfiles = usePlayerInputProfiles(envelope, run.gameId, run);
  const inputEditable = useInputProfileEditable();
  const [restore, setRestore] = useState<RuntimeFinalSnapshotV1 | null>(null);
  const [restartKey, setRestartKey] = useState(0);
  const canSwitchToOnDemand =
    activeLoading === "PRELOAD" &&
    envelope.runtime.capabilities.contentLoading !== "PRELOAD_ONLY";
  const retryStartup = useCallback(() => {
    setRestartKey((value) => value + 1);
  }, []);
  const switchToOnDemand = useCallback(() => {
    setActiveLoading("ON_DEMAND");
    setRestartKey((value) => value + 1);
  }, []);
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
  const { mount, runtime, state, error, availability, step, tasks, startupTransfer, networkWaiting, slowLoading, startupInteraction } = usePlayerSession(
    run,
    saves.nativeChanged,
    selfExit.requestExit,
    restore,
    unmountSnapshot,
    ownerId,
    activeLoading,
    saves.settle,
    !orientation.blocked && inputProfiles.ready,
    restartKey,
    inputProfiles.runtimeMapping,
  );
  const routingSnapshot = useSyncPlayerInputRuntime(runtime, state, inputProfiles);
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
    if (!saves.draft) { await closeRunBestEffort(run.id); }
    if (immersive) { markImmersivePlayerReturn(); }
    router.replace(returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/library");
  }
  const exit = usePlayerExit({ runtime, immersive, native, hasDraft: !!saves.draft, saving: saves.busy, networkWaiting, retry: saves.retry, capture: saves.capture, leave, reportError });
  useEffect(() => {
    exitRequest.current = () => void exit.request();
    exitDismiss.current = exit.dismiss;
  }, [exit]);
  const overlays = playerOverlayState({ exit, menu, saveChoice, controlsOpen: inputProfiles.open, stickNotice: stick.dialog.open, shareFallbackOpen: Boolean(gameShare.fallbackUrl), settings, debugOpen, editor, orientationBlocked: orientation.blocked });
  const orientationPause = useOrientationPause(runtime, state, orientation.blocked, overlays.pinned || saves.busy, reportError);
  const surface = usePlayerSurfacePause(runtime, !desktopPointer || orientation.blocked, orientationPause.manualPause, reportError, networkWaiting);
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
  function shareGameLink() { setMenu(false); void gameShare.copyGameLink(run.gameId); }
  const ended = selfExit.resolveEnded(state);
  function showMenu() { hud.show(); if (immersive) { requestExitMenu(); } else { setMenu((value) => !value); } }
  const inputSuppressed = overlays.suppressInput;
  function openInputMapping() {
    setMenu(false);
    if (hostRoom.active) { inputProfiles.show(); }
    else { command(surface.pause().then(inputProfiles.show)); }
  }
  function closeInputMapping() {
    inputProfiles.close();
    if (hostRoom.active) { restoreGameFocus(); }
    else { resumeFromSurface(); }
  }
  const canEditInput = inputEditable && !immersive && Boolean(inputProfiles.schema);
  useRuntimeShortcuts({ runtime, state, immersive, suppressed: inputSuppressed, onMenu: showMenu, onPause: () => command(pause()), onError: reportError });
  usePlayerControls(runtime, showMenu, () => command(pause()), {
    suppressInput: inputSuppressed,
    state,
    menuOpen: immersive ? exit.open : menu,
    immersive,
    dialogOpen: overlays.dialogOpen,
    onCancel: () => cancelPlayerOverlay({ editor, inputProfiles: { open: inputProfiles.open, close: closeInputMapping }, shareFallback: { open: Boolean(gameShare.fallbackUrl), close: gameShare.closeFallback }, exit, allowExitCancel: state !== "EXITED" || Boolean(saves.draft), closeSaveChoice: () => setSaveChoice(false) }),
    onFailure: reportError,
  });
  useEffect(() => { if (menu) { focusPlayerMenu(); } }, [menu]);
  function triggerSave() {
    command(surface.pause().then(() => {
      const instance = readyRuntime(runtime.current);
      if (!instance) { return; }
      if (!native && run.purpose === "play" && saves.currentSave) { setSaveChoice(true); }
      else { void saves.capture(instance, native ? "EXPORT" : "CAPTURE"); }
    }));
  }
  const optionalAction = <T,>(enabled: boolean, fn: T) => (enabled ? fn : undefined);
  useBeforeUnloadGuard(hasPendingSaveWork(saves));
  return (
    <div className={`player-shell${immersive ? " is-immersive" : ""}`}>
      <div className="player-stage" inert={orientation.blocked}>
        <div className="player-runtime-mount" ref={mount} />
        <PlayerNetworkNotice waiting={networkWaiting} slowLoading={slowLoading} state={state} hudVisible={hud.visible} />
      </div>
      {!orientation.blocked ? <PlayerToolbar
        {...{
          immersive, envelope, state, availability, status: saves.status, uploadProgress: saves.uploadProgress,
          visible: hud.visible,
          desktopPointer, touchGamepad, touchStick: stick.touchStick, debugOpen,
          busy: saves.busy || reviewCover.busy, menu: !immersive && menu,
          moreButtonRef, roomActive: hostRoom.active, onRoom: hostRoom.onRoom,
          onMenu: toggleMenu, onControlError: reportError, onInteract: surface.pause,
          onReveal: () => { hud.show(); pauseForTouch(); }, onHover: hud.onHover, onFocus: hud.onFocus,
          onSurfaceClick: resumeFromSurface, onPause: () => command(pause()), onSave: triggerSave,
          onExit: () => command(surface.pause().then(requestExitMenu)),
          onInputMapping: optionalAction(canEditInput, openInputMapping),
          onSettings: () => { setMenu(false); command(surface.pause().then(settings.show)); },
          onGameEditor: optionalAction(Boolean(editor.editor), () => { setMenu(false); command(surface.pause().then(editor.show)); }),
          onShareLink: optionalAction(run.purpose !== "review", shareGameLink),
          onDebug: () => setDebugOpen(!debugOpen),
          onUseCover: optionalAction(run.purpose === "review", () => void reviewCover.save(readyRuntime(runtime.current))),
        }}
      /> : null}
      <PlayerHudDismiss visible={hud.visible} enabled={overlays.surfaceDismissible} state={state} immersive={immersive} onDismiss={resumeFromSurface} />
      <PlayerOrientationLayer blocked={orientation.blocked} portrait={orientation.portrait} known={orientation.known} presentation={presentation} exitActive={exit.active} title={envelope.session.title} state={state} immersive={immersive} settingsOpen={settings.open} onReturn={requestExitMenu} onResume={resumeFromSurface} />
      <PlayerSecondaryOverlays
        {...{
          run, ownerId, envelope, runtime, state, mobile, immersive, native, availability, saves,
          debugOpen, hostNetwork, networkWaiting, contentLoading: activeLoading, settings, volume, toggleMute,
          hud, saveChoice, setSaveChoice, moreButtonRef, inputProfiles, routingSnapshot,
          canEditInput, openInputMapping, restoreGameFocus, stick, editor, exit, ended, hostRoom,
          shareFallbackUrl: gameShare.fallbackUrl, onCloseShareFallback: gameShare.closeFallback,
          resumeFromSurface,
        }}
      />
      <PlayerFeedback
        {...{
          startupInteraction, error, state, step, tasks, startupTransfer, networkWaiting,
          draft: saves.draft, status: saves.status, busy: saves.busy, background: saves.background,
          uploadProgress: saves.uploadProgress, preview: saves.preview, review: run.purpose === "review",
          onStartupChoice: choiceId => {
            if (!startupInteraction) { return; }
            void runtime.current?.respondToStartupInteraction?.(startupInteraction.id, choiceId).catch(failure => reportError(failure.message));
          },
          onCancelStartup: () => { void runtime.current?.exit().then(() => leave()).catch(failure => reportError(failure.message)); },
          onRetryStartup: retryStartup,
          onSwitchToOnDemand: canSwitchToOnDemand ? switchToOnDemand : undefined,
          onRetry: () => void saves.retry(runtime.current),
          onRestore: () => setRestore(saves.preview),
          onReturn: requestExitMenu,
        }}
      />
    </div>
  );
}

async function closeRunBestEffort(runId: string) {
  try {
    await api.DELETE("/api/v1/runs/{runId}", {
      params: { path: { runId } },
      signal: AbortSignal.timeout(4_000),
    });
  } catch {
    // Best-effort run close must never trap the player on an offline or flaky link.
  }
}

function cancelPlayerOverlay({ editor, inputProfiles, shareFallback, exit, allowExitCancel, closeSaveChoice }: {
  editor: { open: boolean; close: () => void };
  inputProfiles: { open: boolean; close: () => void };
  shareFallback: { open: boolean; close: () => void };
  exit: { open: boolean; cancel: () => Promise<void> };
  allowExitCancel: boolean;
  closeSaveChoice: () => void;
}) {
  if (editor.open) { editor.close(); }
  else if (inputProfiles.open) { inputProfiles.close(); }
  else if (shareFallback.open) { shareFallback.close(); }
  else if (exit.open) { if (allowExitCancel) { void exit.cancel(); } }
  else { closeSaveChoice(); }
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

function playerHudPinned(desktopPointer: boolean, overlays: {dialogOpen: boolean; pinned: boolean}, settingsOpen: boolean, menuOpen: boolean) {
  return desktopPointer ? overlays.dialogOpen || settingsOpen || menuOpen : overlays.pinned;
}

/** Non-blocking: input still reaches the game, which continues once the network returns. */
export function PlayerNetworkNotice({ waiting, slowLoading = false, state, hudVisible = false }: {
  waiting: boolean; slowLoading?: boolean; state: string; hudVisible?: boolean;
}) {
  const active = ["RUNNING", "PAUSED", "CHECKPOINTING"].includes(state);
  const showWaiting = active && waiting;
  const showSlowLoading = active && !waiting && slowLoading;
  return <div className={`player-network-notice${hudVisible ? " is-hud-visible" : ""}`} role="status" aria-live="polite">
    {showWaiting ? <span className="player-network-pill"><AppIcon name="warning" /><strong>网络连接中断，正在重新连接…</strong><small>恢复后会从这里继续，也可以退出游戏。</small></span>
      : showSlowLoading ? <span className="player-network-pill player-loading-pill" data-testid="player-slow-loading"><span className="player-loading-spinner" aria-hidden="true" /><strong>正在加载资源…</strong></span>
      : null}
  </div>;
}

function PlayerPauseOverlay({ state, immersive, settingsOpen, onResume }: { state: string; immersive: boolean; settingsOpen: boolean; onResume: () => void }) {
  if (state !== "PAUSED" || immersive) { return null; }
  return <button className={`player-pause-overlay is-visible${settingsOpen ? " is-settings-passthrough" : ""}`} onClick={onResume}><span className="player-pause-pill"><AppIcon name="pause" /><strong>已暂停</strong><small>点击游戏画面继续</small></span></button>;
}

type OverlayInput = {
  exit: { open: boolean; active: boolean }; menu: boolean; saveChoice: boolean; controlsOpen: boolean; stickNotice: boolean;
  shareFallbackOpen: boolean; settings: { open: boolean }; orientationBlocked: boolean; debugOpen: boolean; editor: { open: boolean; pending: boolean };
};
function playerOverlayState(input: OverlayInput) {
  const { exit, menu, settings, debugOpen, editor, orientationBlocked } = input;
  const prompt = input.saveChoice || input.controlsOpen || input.stickNotice || input.shareFallbackOpen;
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
