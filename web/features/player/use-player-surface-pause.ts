"use client";
import {useLayoutEffect, useRef, type RefObject} from "react";
import type {PlayerRuntimeV1} from "./runtime/contract";

export type NetworkWaitLatch = {
  isWaiting: () => boolean;
  whenWaiting: (onWaiting: () => void) => () => void;
};

export function useNetworkWaitLatch(waiting: boolean): NetworkWaitLatch {
  const current = useRef(waiting);
  const listeners = useRef(new Set<() => void>());
  useLayoutEffect(() => {
    current.current = waiting;
    if (!waiting) { return; }
    for (const notify of [...listeners.current]) { notify(); }
    listeners.current.clear();
  }, [waiting]);
  return {
    isWaiting: () => current.current,
    whenWaiting: (onWaiting: () => void) => {
      if (current.current) { onWaiting(); return () => {}; }
      listeners.current.add(onWaiting);
      return () => { listeners.current.delete(onWaiting); };
    },
  };
}

/** Yields early if Content I/O enters networkWaiting so offline workers cannot deadlock pause/exit menus. */
export function racePauseWithNetworkWait(pausing: Promise<void>, latch: NetworkWaitLatch): Promise<boolean> {
  if (latch.isWaiting()) {
    void pausing.catch(() => {});
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve, reject) => {
    let settled = false;
    const unsubscribe = latch.whenWaiting(() => {
      if (settled) { return; }
      settled = true;
      unsubscribe();
      resolve(false);
    });
    pausing.then(
      () => { if (!settled) { settled = true; unsubscribe(); resolve(true); } },
      (error: unknown) => { if (!settled) { settled = true; unsubscribe(); reject(error); } },
    );
  });
}

function isRuntimeStopping(instance: PlayerRuntimeV1 | null) {
  const state = instance?.getState();
  return state === "EXITING" || state === "EXITED";
}

/** Menu clicks request pause, never toggle it; a surface click waits for that pause before resuming. */
export function usePlayerSurfacePause(runtime: RefObject<PlayerRuntimeV1 | null>, blocked: boolean,
  manualPause: () => void, onError: (message: string) => void, networkWaiting = false) {
  const latch = useNetworkWaitLatch(networkWaiting);
  const pending = useRef<{instance: PlayerRuntimeV1 | null; target: "RUNNING" | "PAUSED"; promise: Promise<void>} | null>(null);
  function transition(target: "RUNNING" | "PAUSED") {
    if (blocked) { return Promise.resolve(); }
    if (target === "PAUSED" && latch.isWaiting()) { return Promise.resolve(); }
    manualPause();
    const instance = runtime.current;
    if (pending.current?.instance === instance && pending.current.target === target) { return pending.current.promise; }
    // Native commands acknowledge asynchronously: inspect state after the preceding command completes.
    const preceding = pending.current ? pending.current.promise : Promise.resolve();
    const operation = preceding.then(async () => {
      if (runtime.current !== instance || !instance?.getCapabilities().pause) { return; }
      if (target === "PAUSED" && instance.getState() === "RUNNING") {
        await racePauseWithNetworkWait(instance.pause(), latch);
      }
      if (target === "RUNNING" && instance.getState() === "PAUSED") { await instance.resume(); }
    }).catch((failure: unknown) => {
      if (runtime.current !== instance || isRuntimeStopping(instance)) { return; }
      onError(failure instanceof Error ? failure.message : "无法切换游戏暂停状态。");
    }).finally(() => { if (pending.current?.promise === operation) { pending.current = null; } });
    pending.current = {instance, target, promise: operation};
    return operation;
  }
  return {pause: () => transition("PAUSED"), resume: () => transition("RUNNING")};
}
