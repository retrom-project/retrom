"use client";

import {useCallback, useRef, useSyncExternalStore, type RefObject} from "react";
import type {PlayerRuntimeV1, RuntimeStateV1, RuntimeTouchStickModeV1} from "./runtime/contract";

const changeEvent = "retrom:touch-stick-change";

export type PlayerTouchStick = {
  /** The active stick mode in the running game. */
  mode: RuntimeTouchStickModeV1;
  /** Switches stick mode live without restarting and persists the choice. */
  toggle: () => Promise<void>;
};

export function usePlayerTouchStick(
  runtime: RefObject<PlayerRuntimeV1 | null>,
  state: RuntimeStateV1,
  onSavePreference: (mode: RuntimeTouchStickModeV1) => Promise<void>,
  onError: (message: string) => void,
): PlayerTouchStick | null {
  const pending = useRef(false);
  const subscribe = useCallback((onChange: () => void) => {
    window.addEventListener(changeEvent, onChange);
    const unsubscribe = state === "CREATED" ? undefined : runtime.current?.subscribe(onChange);
    return () => {unsubscribe?.(); window.removeEventListener(changeEvent, onChange);};
  }, [runtime, state]);
  const snapshot = useCallback((): RuntimeTouchStickModeV1 | null => {
    if (state !== "RUNNING" && state !== "PAUSED" && state !== "CHECKPOINTING") {return null;}
    return runtime.current?.getTouchStick?.()?.getState().mode ?? null;
  }, [runtime, state]);
  const mode = useSyncExternalStore(subscribe, snapshot, () => null);
  async function toggle() {
    const controls = runtime.current?.getTouchStick?.();
    if (!controls || pending.current) {return;}
    pending.current = true;
    let nextMode: RuntimeTouchStickModeV1 | null = null;
    try {
      const next: RuntimeTouchStickModeV1 = controls.getState().mode === "FLOATING" ? "FIXED" : "FLOATING";
      await controls.setMode(next);
      nextMode = next;
      window.dispatchEvent(new Event(changeEvent));
    } catch {
      onError("无法切换摇杆模式，请重试。");
      return;
    } finally {
      pending.current = false;
    }
    if (nextMode !== null) {
      void onSavePreference(nextMode).catch(() => {
        onError("摇杆模式已在本局生效，但同步到云端失败，请稍后重试。");
      });
    }
  }
  return mode ? {mode, toggle} : null;
}
