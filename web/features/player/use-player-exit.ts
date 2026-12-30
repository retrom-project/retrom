"use client";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { PlayerRuntimeV1 } from "./runtime/contract";
import { browserGamepadSource } from "@/features/immersive/gamepad-source";
import { buttonPressed } from "@/features/immersive/input-model";
import { ImmersiveNeutralGate } from "./immersive-controls";
import { waitForNativeSave } from "./runtime/wait-native-save";
import { focusGame } from "./player-focus";
import { racePauseWithNetworkWait, useNetworkWaitLatch } from "./use-player-surface-pause";

export function waitForPlayerNeutral() {
  return new Promise<void>((resolve) => {
    const gate = new ImmersiveNeutralGate();
    const stop = browserGamepadSource.subscribe((frame) => {
      const neutral = frame.gamepads.every((pad) => !pad.buttons.some(buttonPressed) && pad.axes.every((axis) => Math.abs(axis) < .35));
      if (!frame.suspended && gate.update(neutral, frame.nowMs)) { stop(); resolve(); }
    });
  });
}
type Options = {
  runtime: RefObject<PlayerRuntimeV1 | null>;
  immersive: boolean;
  native: boolean;
  hasDraft: boolean;
  saving: boolean;
  networkWaiting?: boolean;
  retry: (runtime: PlayerRuntimeV1 | null) => Promise<boolean>;
  capture: (runtime: PlayerRuntimeV1, intent: "CAPTURE" | "EXPORT") => Promise<boolean>;
  leave: () => Promise<void>;
  reportError: (message: string) => void;
};
export function usePlayerExit({ runtime, immersive, native, hasDraft, saving, networkWaiting = false, retry, capture, leave, reportError }: Options) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saved" | "error">("idle");
  const openRef = useRef(open);
  const pausedByDialog = useRef(false);
  const pending = useRef(false);
  const checkpointWait = useRef<AbortController | null>(null);
  const focusFrame = useRef<number | null>(null);
  const networkLatch = useNetworkWaitLatch(networkWaiting);
  function cancelFocus() {
    if (focusFrame.current !== null) { cancelAnimationFrame(focusFrame.current); focusFrame.current = null; }
  }
  function scheduleFocus() {
    cancelFocus();
    focusFrame.current = requestAnimationFrame(() => {
      focusFrame.current = null;
      if (openRef.current || pending.current) { return; }
      focusGame(runtime.current);
    });
  }
  useLayoutEffect(() => {
    openRef.current = open;
    if (open) { cancelFocus(); }
  }, [open]);
  useEffect(() => () => {
    checkpointWait.current?.abort();
    cancelFocus();
  }, []);
  async function request() {
    if (open || pending.current) { return; }
    cancelFocus();
    pending.current = true;
    setBusy(true);
    const waiting = new AbortController();
    checkpointWait.current = waiting;
    try {
      const instance = runtime.current;
      if (instance) { await waitForCheckpoint(instance, waiting.signal); }
      if (waiting.signal.aborted || runtime.current !== instance) { return; }
      const canPause = instance?.getState() === "RUNNING" && instance.getCapabilities().pause;
      pausedByDialog.current = Boolean(canPause && !networkLatch.isWaiting());
      if (pausedByDialog.current && instance) {
        pausedByDialog.current = await racePauseWithNetworkWait(instance.pause(), networkLatch);
      }
      setSaveState("idle");
      setOpen(true);
    } catch (failure) { reportError(message(failure, "无法暂停游戏。")); }
    finally { checkpointWait.current = null; pending.current = false; setBusy(false); }
  }
  async function cancel() {
    if (pending.current || saving) { return; }
    pending.current = true;
    setBusy(true);
    try {
      if (immersive) { await waitForPlayerNeutral(); }
      if (immersive && pausedByDialog.current && runtime.current?.getState() === "PAUSED") { await runtime.current.resume(); }
      setOpen(false);
      if (immersive || runtime.current?.getState() === "RUNNING") { scheduleFocus(); }
    } catch (failure) { reportError(message(failure, "无法继续游戏。")); }
    finally { pending.current = false; setBusy(false); }
  }
  async function save() {
    const instance = runtime.current;
    if ((!instance && !hasDraft) || pending.current || saving) { return; }
    pending.current = true;
    setBusy(true);
    try { setSaveState(await (hasDraft ? retry(instance) : capture(instance!, native ? "EXPORT" : "CAPTURE")) ? "saved" : "error"); }
    finally { pending.current = false; setBusy(false); }
  }
  async function confirm() {
    if (pending.current || saving) { return; }
    pending.current = true;
    setBusy(true);
    const waiting = new AbortController();
    checkpointWait.current = waiting;
    try {
      const instance = runtime.current;
      if (await requestNativeClose(instance)) { return; }
      if (!await saveBeforeLeaving(instance, waiting.signal)) { return; }
      await leave();
    } catch (failure) {
      if (!waiting.signal.aborted) {
        if (native) { setSaveState("error"); setOpen(true); }
        reportError(message(failure, "退出游戏失败。"));
      }
    }
    finally { checkpointWait.current = null; pending.current = false; setBusy(false); }
  }
  async function saveBeforeLeaving(instance: PlayerRuntimeV1 | null, signal: AbortSignal) {
    // A failed native export is presented before a second explicit exit choice.
    if (!native || !instance || saveState === "error") { return true; }
    if (networkLatch.isWaiting()) {
      if (!hasDraft && !instance.getCheckpointAvailability().available) { return true; }
      setSaveState("error");
      reportError("网络连接中断，暂时无法同步存档；再次点击退出将放弃未同步进度。");
      return false;
    }
    const availability = await waitForNativeSave(instance, signal);
    if (signal.aborted || runtime.current !== instance) { return false; }
    if (!hasDraft && !availability.available) { return true; }
    if (await (hasDraft ? retry(instance) : capture(instance, "EXPORT"))) { return true; }
    setSaveState("error");
    return false;
  }
  async function requestNativeClose(instance: PlayerRuntimeV1 | null) {
    if (!native || networkLatch.isWaiting() || !instance?.requestClose || saveState === "error" ||
        !["RUNNING", "PAUSED"].includes(instance.getState())) { return false; }
    // Give the native confirmation input. A canceled/refused close keeps
    // this session live; accepted close supplies EXIT_REQUESTED's final
    // snapshot through the existing durable-save path before navigation.
    setOpen(false);
    await instance.requestClose();
    pausedByDialog.current = false;
    if (runtime.current === instance && instance.getState() === "RUNNING") { scheduleFocus(); }
    return true;
  }
  function dismiss() {
    if (pending.current || saving) { return false; }
    setOpen(false);
    setSaveState("idle");
    return true;
  }
  return { open, active: open || busy, opening: busy && !open, busy: busy || saving, saveState, request, cancel, save, confirm, dismiss };
}
function message(failure: unknown, fallback: string) { return failure instanceof Error ? failure.message : fallback; }

function waitForCheckpoint(runtime: PlayerRuntimeV1, signal: AbortSignal) {
  if (runtime.getState() !== "CHECKPOINTING") { return Promise.resolve(); }
  return new Promise<void>((resolve) => {
    let unsubscribe = () => {};
    let finished = false;
    function finish() { finished = true; unsubscribe(); signal.removeEventListener("abort", finish); resolve(); }
    unsubscribe = runtime.subscribe((event) => {
      if ((event.type === "STATE_CHANGED" && event.state !== "CHECKPOINTING") || event.type === "FATAL_ERROR") { finish(); }
    });
    signal.addEventListener("abort", finish, { once: true });
    if (finished || signal.aborted || runtime.getState() !== "CHECKPOINTING") { finish(); }
  });
}
