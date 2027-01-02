"use client";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { Schema } from "@/lib/api/types";
import { api } from "@/lib/api/client";
import type {
  LaunchEnvelopeV1,
  PlayerRuntimeV1,
  RuntimeCheckpointAvailabilityV1,
  RuntimeEventV1,
  RuntimeFailureV1,
  RuntimeFinalSnapshotV1,
  RuntimeInputMappingV1,
  RuntimeStateV1,
  RuntimeStartupTaskV1,
  RuntimeStartupInteractionV1,
  RuntimeTouchStickModeV1,
} from "./runtime/contract";
import { disposeRuntime } from "./runtime/dispose-runtime";
import { startupLabel } from "./startup-label";
import {
  isValidStartupTask,
  STARTUP_RATE_STALL_MS,
  StartupTimeline,
  StartupTransferTracker,
  type StartupTransferSnapshot,
} from "./startup-task-model";
import { createRuntimeHost } from "./runtime/runtime-host";
import { loadProviderRuntime } from "./runtime/provider-dispatcher";
import { validateLaunchEnvelopeBoundary } from "./runtime/envelope";
import { PlayerRuntimeError } from "./runtime/errors";
import { retryTransient } from "./runtime/retry";
import type { ContentLoading } from "./content-loading";
import { logRuntimeFailure, runtimeFailureMessage } from "./runtime-failure-message";
export function usePlayerSession(
  run: Schema<"Run">,
  onNativeChange: (runtime: PlayerRuntimeV1) => void,
  onExit: (snapshot?: RuntimeFinalSnapshotV1) => void,
  restore: RuntimeFinalSnapshotV1 | null,
  onUnmountSnapshot: (snapshot: RuntimeFinalSnapshotV1) => Promise<void>,
  userId: string,
  contentLoading: ContentLoading,
  onBeforeUnmount: () => Promise<void>,
  startAllowed = true,
  restartKey = 0,
  initialInputMapping: RuntimeInputMappingV1 | null = null,
  initialTouchControls?: { gamepadEnabled: boolean; stickMode: RuntimeTouchStickModeV1 },
) {
  const mount = useRef<HTMLDivElement>(null);
  const runtime = useRef<PlayerRuntimeV1 | null>(null);
  const initialInputMappingRef = useRef<RuntimeInputMappingV1 | null>(initialInputMapping);
  const initialTouchControlsRef = useRef(initialTouchControls);
  useEffect(() => {
    initialInputMappingRef.current = initialInputMapping;
  }, [initialInputMapping]);
  useEffect(() => {
    initialTouchControlsRef.current = initialTouchControls;
  }, [initialTouchControls]);
  const callbacks = useRef({ onNativeChange, onExit, onUnmountSnapshot, onBeforeUnmount });
  useEffect(() => {
    callbacks.current = { onNativeChange, onExit, onUnmountSnapshot, onBeforeUnmount };
  }, [onNativeChange, onExit, onUnmountSnapshot, onBeforeUnmount]);
  const [state, setState] = useState<RuntimeStateV1>("CREATED");
  const [error, setError] = useState("");
  const [availability, setAvailability] =
    useState<RuntimeCheckpointAvailabilityV1>({
      available: false,
      reason: null,
    });
  const [step, setStep] = useState("正在准备运行环境…");
  // The runtime keeps retrying reads that need the network; the game resumes by itself when it returns.
  const [networkWaiting, setNetworkWaiting] = useState(false);
  const [slowLoading, setSlowLoading] = useState(false);
  const [startupInteraction, setStartupInteraction] = useState<RuntimeStartupInteractionV1 | null>(null);
  const [tasks, setTasks] = useState<RuntimeStartupTaskV1[]>([]);
  const [startupTransfer, setStartupTransfer] = useState<StartupTransferSnapshot | null>(null);
  const [completed, setCompleted] = useState<{run: typeof run; restore: typeof restore; userId: string; contentLoading: ContentLoading; restartKey: number} | null>(null);
  const canStart = startAllowed || !!completed && completed.run === run && completed.restore === restore &&
    completed.userId === userId && completed.contentLoading === contentLoading && completed.restartKey === restartKey;
  const permitted = useEffectEvent(() => startAllowed);
  useEffect(() => {
    if (!canStart) { return; }
    const controller = new AbortController();
    const timeline = new StartupTimeline();
    const transfer = createStartupTransferController(setStartupTransfer);
    let unsubscribe: (() => void) | undefined;
    let instance: PlayerRuntimeV1 | null = null;
    let started = false;
    let fatalReceived = false;
    let waitingNetwork = false;
    let isolatedOrigin: string | null = null;
    function receiveFatalFailure(failure: RuntimeFailureV1) {
      if (fatalReceived) { return; }
      fatalReceived = true;
      waitingNetwork = false;
      transfer.reset();
      setNetworkWaiting(false);
      setSlowLoading(false);
      setError(runtimeFailureMessage(failure));
      logRuntimeFailure(failure);
    }
    function receiveStateChanged(nextState: RuntimeStateV1) {
      if (!["CREATED", "MOUNTING"].includes(nextState)) { transfer.reset(); }
      if (nextState === "RUNNING" && !permitted() && instance?.getCapabilities().pause) {
        void instance.pause().catch(() => {});
        return;
      }
      setState(nextState);
    }
    function receiveLoadTask(task: RuntimeStartupTaskV1) {
      const nextTasks = timeline.receive(task);
      const active = timeline.activeTask();
      if (active) { setStep(startupLabel(active.kind)); }
      else if (isValidStartupTask(task)) { setStep(startupLabel(task.kind)); }
      setTasks(nextTasks);
      transfer.observe(nextTasks, waitingNetwork);
    }
    function receiveNetworkState(nextState: "WAITING" | "RESTORED") {
      waitingNetwork = nextState === "WAITING";
      setNetworkWaiting(waitingNetwork);
      if (waitingNetwork) { transfer.pause(); }
      notifyIsolatedNetworkState(mount.current, isolatedOrigin, nextState);
    }
    function receive(event: RuntimeEventV1) {
      if (controller.signal.aborted) {
        return;
      }
      switch (event.type) {
        case "STATE_CHANGED":
          receiveStateChanged(event.state);
          return;
        case "STARTUP_INTERACTION":
          setStartupInteraction(event.interaction);
          return;
        case "LOAD_TASK":
          receiveLoadTask(event.task);
          return;
        case "CONTENT_NETWORK":
          receiveNetworkState(event.state);
          return;
        case "CONTENT_LOADING":
          setSlowLoading(event.state === "LOADING");
          return;
        case "FATAL_ERROR":
          receiveFatalFailure(event.failure);
          return;
        case "EXIT_REQUESTED":
          callbacks.current.onExit(event.finalSnapshot);
          return;
        case "CHECKPOINT_AVAILABILITY_CHANGED":
          setAvailability(event.availability);
          if (instance && event.availability.available && event.availability.revision) {
            callbacks.current.onNativeChange(instance);
          }
          return;
      }
    }
    async function start() {
      try {
        setState("MOUNTING");
        setError("");
        setSlowLoading(false);
        setStartupInteraction(null);
        transfer.reset();
        const providerTask: RuntimeStartupTaskV1 = { id: "host:provider-module", kind: "PROVIDER_MODULE", state: "RUNNING", progress: null };
        setTasks(timeline.receive(providerTask));
        const envelope = await prepareSessionEnvelope(run.envelope, restore);
        isolatedOrigin = findIsolatedOrigin(envelope);
        const inputOptions = {
          ...(initialInputMappingRef.current ? { inputMapping: initialInputMappingRef.current } : {}),
          ...(initialTouchControlsRef.current
            ? {
                touchGamepadEnabled: initialTouchControlsRef.current.gamepadEnabled,
                touchStickMode: initialTouchControlsRef.current.stickMode,
              }
            : {}),
        };
        instance = await loadProviderRuntime(
          envelope,
          createRuntimeHost(envelope, controller.signal, restore?.checkpoint.bytes ?? null, contentLoading, userId, inputOptions),
        );
        if (controller.signal.aborted || !permitted()) {
          await instance.exit();
          return;
        }
        runtime.current = instance;
        setTasks(timeline.receive({ ...providerTask, state: "COMPLETED" }));
        unsubscribe = instance.subscribe(receive);
        if (!mount.current) {
          throw new Error("无法建立游戏画面。");
        }
        await instance.mount(mount.current);
        if (controller.signal.aborted || !permitted()) {
          controller.abort();
          await instance.exit();
          return;
        }
        started = true;
        setCompleted({run, restore, userId, contentLoading, restartKey});
        const nextState = instance.getState();
        if (!["CREATED", "MOUNTING"].includes(nextState)) { transfer.reset(); }
        setState(nextState);
        setAvailability(instance.getCheckpointAvailability());
        // Report running status in background so transient network jitter never kills an already-running game.
        void reportRunRunning(run.id, controller.signal);
      } catch (failure) {
        if (!controller.signal.aborted && !fatalReceived) {
          transfer.reset();
          setError(formatStartupFailure(failure));
        }
      }
    }
    void start();
    return () => {
      unsubscribe?.();
      transfer.dispose();
      runtime.current = null;
      setNetworkWaiting(false);
      setSlowLoading(false);
      if (!instance) {
        controller.abort();
        return;
      }
      const mounted = started && ["RUNNING", "PAUSED", "CHECKPOINTING"].includes(
        instance.getState(),
      );
      if (!mounted || run.purpose === "review") {
        controller.abort();
        void instance.exit().catch(() => {});
        return;
      }
      void disposeRuntime(instance, callbacks.current.onUnmountSnapshot, callbacks.current.onBeforeUnmount)
        .catch((failure) =>
          window.dispatchEvent(
            new CustomEvent("retrom:save-failure", {
              detail: {
                userId,
                message:
                  failure instanceof Error
                    ? failure.message
                    : "退出存档未能保存。",
              },
            }),
          ),
        )
        .finally(() => controller.abort());
    };
  }, [run, restore, userId, contentLoading, canStart, restartKey]);
  return { mount, runtime, state, error, availability, step, tasks, startupTransfer, networkWaiting, slowLoading, startupInteraction };
}

function createStartupTransferController(
  onChange: (snapshot: StartupTransferSnapshot | null) => void,
) {
  const tracker = new StartupTransferTracker();
  let stallTimer: number | undefined;
  const clearTimer = () => {
    if (stallTimer !== undefined) {
      window.clearTimeout(stallTimer);
      stallTimer = undefined;
    }
  };
  const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
  return {
    observe(tasks: readonly RuntimeStartupTaskV1[], waiting: boolean) {
      clearTimer();
      const snapshot = tracker.observe(tasks, now(), waiting);
      onChange(snapshot);
      if (snapshot && snapshot.rateBps !== null) {
        stallTimer = window.setTimeout(() => {
          stallTimer = undefined;
          onChange(tracker.stall(now()));
        }, STARTUP_RATE_STALL_MS);
      }
    },
    pause() {
      clearTimer();
      onChange(tracker.pause());
    },
    reset() {
      clearTimer();
      tracker.reset();
      onChange(null);
    },
    dispose() {
      clearTimer();
      tracker.reset();
    },
  };
}
async function prepareSessionEnvelope(
  rawEnvelope: unknown,
  restore: RuntimeFinalSnapshotV1 | null,
): Promise<LaunchEnvelopeV1> {
  const original = validateLaunchEnvelopeBoundary(rawEnvelope);
  if (!restore) { return original; }
  return {
    ...original,
    restore: {
      kind: "LOCAL",
      format: restore.checkpoint.format,
      sha256: await hash(restore.checkpoint.bytes),
      sizeBytes: restore.checkpoint.bytes.length,
    },
  };
}

async function hash(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    Uint8Array.from(bytes).buffer,
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function findIsolatedOrigin(envelope: LaunchEnvelopeV1): string | null {
  for (const resource of envelope.resources) {
    if ((resource.kind === "NATIVE_WEB" || resource.kind === "ISOLATED_WEB") && "origin" in resource) {
      return resource.origin;
    }
  }
  return null;
}

function notifyIsolatedNetworkState(
  container: HTMLElement | null,
  origin: string | null,
  state: "WAITING" | "RESTORED",
) {
  if (!container || !origin) { return; }
  const frame = container.querySelector("iframe");
  try {
    frame?.contentWindow?.postMessage({ type: "RETROM_CONTENT_NETWORK", state }, origin);
  } catch {
    // Best-effort bridge hint while iframe navigates or tears down.
  }
}

async function reportRunRunning(runId: string, signal: AbortSignal) {
  try {
    await retryTransient(
      async () => {
        const response = await api.POST("/api/v1/runs/{runId}/events", {
          params: { path: { runId } },
          body: { event: "running" },
          signal,
        });
        if (response.error) {
          const status = response.response?.status ?? 503;
          const err = new Error(response.error.message) as Error & { status?: number };
          err.status = status;
          throw err;
        }
      },
      (error) => {
        const status = error instanceof Error && "status" in error
          ? (error as Error & { status?: number }).status
          : undefined;
        return status === undefined || status === 408 || status === 429 || status >= 500;
      },
      signal,
      [1_000, 2_000, 4_000],
    );
  } catch {
    // Run telemetry failure is non-fatal once the runtime is already mounted.
  }
}

function formatStartupFailure(failure: unknown): string {
  if (failure instanceof PlayerRuntimeError && failure.code === "PLAYER_PROVIDER_MODULE_UNAVAILABLE") {
    return "运行模块加载失败，请检查网络连接后重试。";
  }
  return failure instanceof Error ? failure.message : "启动失败。";
}
