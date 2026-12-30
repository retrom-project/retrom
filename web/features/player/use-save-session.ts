"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "@/components/toast-provider";
import type { Schema } from "@/lib/api/types";
import type {
  PlayerRuntimeV1,
  RuntimeFinalSnapshotV1,
  RuntimeCheckpointV1,
} from "./runtime/contract";
import { makeDraft, putDraft, uploadDraft } from "./save-drafts";
import type { SaveDraft } from "./save-drafts";
import type { SaveUploadProgress } from "./draft-upload";
import { prepareSaveScreenshot } from "./save-screenshot";
import { checkpointScreenshot } from "./runtime/dispose-runtime";
import { reclaimProviderContentCache } from "./runtime/provider-dispatcher";
type SaveFeedback = "FOREGROUND" | "BACKGROUND";
export const BACKGROUND_SYNC_QUIET_MS = 1_500;
const RECENT_SYNC_WINDOW_MS = 60_000;
const RECENT_TIMESTAMP_CAP = 64;

export type SaveSyncMetrics = {
  totalSyncs: number;
  manualSyncs: number;
  backgroundSyncs: number;
  failedSyncs: number;
  nativeTriggers: number;
  recentSyncTimestamps: number[];
  recentTriggerTimestamps: number[];
  lastSyncAtMs: number | null;
  lastSyncKind: "MANUAL" | "BACKGROUND" | null;
};

export const EMPTY_SAVE_SYNC_METRICS: SaveSyncMetrics = {
  totalSyncs: 0,
  manualSyncs: 0,
  backgroundSyncs: 0,
  failedSyncs: 0,
  nativeTriggers: 0,
  recentSyncTimestamps: [],
  recentTriggerTimestamps: [],
  lastSyncAtMs: null,
  lastSyncKind: null,
};
export function useSaveSession(
  run: Schema<"Run">,
  userId: string,
  native: boolean,
) {
  const { notify } = useToast();
  const protectedSourceId = run.save?.restoreWarning === "core_changed" ? run.save.id : null;
  const writableSave = protectedSourceId ? null : run.save;
  const selectedSave = useRef(writableSave);
  const [currentSave, setCurrentSave] = useState(writableSave);
  const saving = useRef(false);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const queued = useRef(false);
  const pending = useRef<SaveDraft | null>(null);
  const latestRuntime = useRef<PlayerRuntimeV1 | null>(null);
  const retryRef = useRef<(runtime: PlayerRuntimeV1 | null) => Promise<boolean>>(async () => false);
  const lastBackgroundAt = useRef<number | null>(null);
  const scheduledTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduledRuntime = useRef<PlayerRuntimeV1 | null>(null);
  const captureRef = useRef<(runtime: PlayerRuntimeV1, intent?: "CAPTURE" | "EXPORT", target?: Schema<"Save"> | null, feedback?: SaveFeedback) => Promise<boolean>>(async () => false);
  const [draft, setDraft] = useState<SaveDraft | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [background, setBackground] = useState(false);
  const [scheduled, setScheduled] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<SaveUploadProgress | null>(null);
  const [preview, setPreview] = useState<RuntimeFinalSnapshotV1 | null>(null);
  const [lastSyncedSnapshot, setLastSyncedSnapshot] = useState<RuntimeFinalSnapshotV1 | null>(null);
  const [syncMetrics, setSyncMetrics] = useState<SaveSyncMetrics>(EMPTY_SAVE_SYNC_METRICS);
  const cancelScheduled = useCallback(() => {
    if (scheduledTimer.current !== null) {
      clearTimeout(scheduledTimer.current);
      scheduledTimer.current = null;
    }
    scheduledRuntime.current = null;
    setScheduled(false);
  }, []);
  useEffect(() => cancelScheduled, [cancelScheduled]);
  const scheduleBackground = useCallback((runtime: PlayerRuntimeV1) => {
    if (scheduledTimer.current !== null) { clearTimeout(scheduledTimer.current); }
    scheduledRuntime.current = runtime;
    setScheduled(true);
    scheduledTimer.current = setTimeout(() => {
      scheduledTimer.current = null;
      const target = scheduledRuntime.current;
      scheduledRuntime.current = null;
      setScheduled(false);
      if (target && !pending.current && canBackgroundSync(target)) {
        void captureRef.current(target, "EXPORT", null, "BACKGROUND");
      }
    }, BACKGROUND_SYNC_QUIET_MS);
  }, []);
  const reclaimCache = useCallback<NonNullable<Parameters<typeof putDraft>[1]>>(
    (request) => reclaimProviderContentCache(run.envelope, request),
    [run.envelope],
  );
  const persist = useCallback(async (record: SaveDraft, checkpoint: RuntimeCheckpointV1, runtime: PlayerRuntimeV1 | null, feedback: SaveFeedback = "FOREGROUND") => {
    let persisted = false;
    setUploadProgress(null);
    try {
      const save = await uploadDraft(record, userId, reclaimCache, setUploadProgress);
      persisted = true;
      selectedSave.current = save;
      setCurrentSave(save);
      if (native) { setLastSyncedSnapshot({ checkpoint, screenshot: record.screenshot }); }
      setSyncMetrics((current) => recordSyncSuccess(current, feedback, Date.now()));
      if (native) { await acknowledgeNativeSave(runtime, checkpoint); }
      setDraft(null);
      pending.current = null;
      setStatus("");
      if (feedback === "FOREGROUND") { notify({ tone: "good", message: "存档已同步。" }); }
      return true;
    } catch (failure) {
      // The server commit can succeed before Runtime acknowledgement fails.
      // Keep the same commit identity so retry never creates a second save.
      if (!persisted) {
        setSyncMetrics((current) => recordSyncFailure(current));
      } else {
        try { await putDraft(record, reclaimCache); }
        catch (storageFailure) { setStatus(storageFailure instanceof Error ? storageFailure.message : "无法保留浏览器草稿。"); return false; }
      }
      setStatus(failure instanceof Error ? failure.message : "同步失败，存档已保留在浏览器。");
      return false;
    } finally {
      setUploadProgress(null);
    }
  }, [userId, native, notify, reclaimCache]);
  const writableTarget = useCallback((target: Schema<"Save"> | null) => {
    const chosen = native ? selectedSave.current : target;
    return chosen?.id === protectedSourceId ? null : chosen;
  }, [native, protectedSourceId]);
  const commit = useCallback(
    async (
      snapshot: RuntimeFinalSnapshotV1,
      runtime: PlayerRuntimeV1 | null,
      target: Schema<"Save"> | null = null,
      feedback: SaveFeedback = "FOREGROUND",
    ) => {
      if (runtime !== null) { latestRuntime.current = runtime; }
      // A final snapshot can arrive while an ordinary native save is still
      // uploading. Finish it before choosing the save ID and expected version.
      if (runtime === null) { cancelScheduled(); await inFlight.current; }
      if (run.purpose === "review") {
        if (native) { await acknowledgeNativeSave(runtime, snapshot.checkpoint); }
        setPreview(snapshot);
        setStatus("");
        notify({ tone: "good", message: "预览存档已保留，审核结束后清除。" });
        return true;
      }
      if (snapshot.checkpoint.format !== run.extinfo.checkpointFormat) {
        throw new Error("运行模块生成了不匹配的存档格式。");
      }
      if (native && pending.current && await sameDraftCheckpoint(pending.current, snapshot.checkpoint)) { return false; }
      const writable = writableTarget(target);
      const screenshot = await prepareSaveScreenshot(snapshot.screenshot);
      const record = makeDraft(userId, run, snapshot.checkpoint, screenshot, writable, native);
      setDraft(record);
      pending.current = record;
      await putDraft(record, reclaimCache);
      return persist(record, snapshot.checkpoint, runtime, feedback);
    },
    [run, userId, native, notify, persist, writableTarget, reclaimCache, cancelScheduled],
  );
  const captureWork = useCallback(
    async (
      runtime: PlayerRuntimeV1,
      intent: "CAPTURE" | "EXPORT" = "CAPTURE",
      target: Schema<"Save"> | null = null,
      feedback: SaveFeedback = "FOREGROUND",
    ) => {
      if (saving.current) { queued.current = true; return false; }
      if (pending.current) {
        queued.current = native;
        if (feedback === "FOREGROUND") { notify({ tone: "warn", message: "请先同步或导出已有草稿，再保存新的进度。" }); }
        return false;
      }
      saving.current = true;
      setBusy(true);
      setBackground(feedback === "BACKGROUND");
      let scheduleTrailing = false;
      try {
        queued.current = false;
        const checkpoint = await runtime.checkpoint({ intent });
        // A record without an image still takes the current frame.
        const screenshot = await checkpointScreenshot(runtime, checkpoint, Boolean(writableTarget(target)?.screenshotUrl));
        const committed = await commit({ checkpoint, screenshot }, runtime, target, feedback);
        if (!committed) { return false; }
        if (feedback === "BACKGROUND") { lastBackgroundAt.current = Date.now(); }
        scheduleTrailing = queued.current && !pending.current && canBackgroundSync(runtime);
        return true;
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : "无法生成存档。";
        setStatus(message);
        notify({ tone: "bad", message });
        return false;
      } finally {
        saving.current = false;
        setBusy(false);
        setBackground(false);
        if (scheduleTrailing) { scheduleBackground(runtime); }
      }
    },
    [commit, native, notify, writableTarget, scheduleBackground],
  );
  const track = useCallback((operation: Promise<boolean>) => {
    inFlight.current = operation;
    void operation.finally(() => { if (inFlight.current === operation) { inFlight.current = null; } });
    return operation;
  }, []);
  const capture = useCallback((runtime: PlayerRuntimeV1, intent: "CAPTURE" | "EXPORT" = "CAPTURE", target: Schema<"Save"> | null = null, feedback: SaveFeedback = "FOREGROUND") => {
    cancelScheduled();
    if (inFlight.current) {
      queued.current = true;
      if (feedback === "BACKGROUND") { return inFlight.current; }
      return track(inFlight.current.then((previous) => {
        if (!previous || pending.current || !canBackgroundSync(runtime)) { return previous; }
        cancelScheduled();
        return captureWork(runtime, intent, target, feedback);
      }));
    }
    return track(captureWork(runtime, intent, target, feedback));
  }, [cancelScheduled, captureWork, track]);
  useEffect(() => { captureRef.current = capture; }, [capture]);
  const settle = useCallback(async () => { cancelScheduled(); await inFlight.current; }, [cancelScheduled]);
  const nativeChanged = useCallback(
    (runtime: PlayerRuntimeV1) => {
      if (!native || run.purpose !== "play") { return; }
      setSyncMetrics((current) => recordNativeTrigger(current, Date.now()));
      if (inFlight.current || pending.current) { queued.current = true; return; }
      if (shouldCoalesceBackground(scheduledTimer.current !== null, lastBackgroundAt.current)) {
        scheduleBackground(runtime);
        return;
      }
      void capture(runtime, "EXPORT", null, "BACKGROUND");
    },
    [native, run.purpose, capture, scheduleBackground],
  );
  async function retryWork(runtime: PlayerRuntimeV1 | null) {
    const record = pending.current;
    if (!record || saving.current) { return false; }
    saving.current = true;
    setBusy(true);
    setBackground(false);
    let synced = false;
    try {
      await putDraft(record, reclaimCache);
      synced = await persist(record, {
        format: record.metadata.extinfo.checkpointFormat,
        bytes: new Uint8Array(await record.payload.arrayBuffer()),
        metadata: record.checkpointMetadata,
      }, runtime);
    } catch (failure) {
      setStatus(failure instanceof Error ? failure.message : "同步失败。");
    } finally {
      saving.current = false;
      setBusy(false);
    }
    if (synced && native && runtime?.getCheckpointAvailability().available) { return captureWork(runtime, "EXPORT", null, "BACKGROUND"); }
    return synced;
  }
  function retry(runtime: PlayerRuntimeV1 | null) {
    if (runtime !== null) { latestRuntime.current = runtime; }
    cancelScheduled();
    if (inFlight.current) { return inFlight.current; }
    return track(retryWork(runtime));
  }
  useEffect(() => { retryRef.current = retry; });
  useOnlineDraftResume(pending, saving, inFlight, retryRef, latestRuntime);
  return {
    draft,
    status,
    busy,
    background,
    scheduled,
    uploadProgress,
    preview,
    lastSyncedSnapshot,
    currentSave,
    syncMetrics,
    commit,
    capture,
    nativeChanged,
    retry,
    settle,
  };
}

function useOnlineDraftResume(
  pending: { current: SaveDraft | null },
  saving: { current: boolean },
  inFlight: { current: Promise<boolean> | null },
  retryRef: { current: (runtime: PlayerRuntimeV1 | null) => Promise<boolean> },
  latestRuntime: { current: PlayerRuntimeV1 | null },
) {
  useEffect(() => {
    const resumeUpload = () => {
      if (document.visibilityState === "hidden" || navigator.onLine === false) { return; }
      const record = pending.current;
      if (!record || record.recoveryError || saving.current || inFlight.current) { return; }
      void retryRef.current(latestRuntime.current);
    };
    window.addEventListener("online", resumeUpload);
    document.addEventListener("visibilitychange", resumeUpload);
    return () => {
      window.removeEventListener("online", resumeUpload);
      document.removeEventListener("visibilitychange", resumeUpload);
    };
  }, [pending, saving, inFlight, retryRef, latestRuntime]);
}

function canBackgroundSync(runtime: PlayerRuntimeV1) {
  const state = runtime.getState();
  return state !== "EXITING" && state !== "EXITED" && state !== "FAILED" && runtime.getCheckpointAvailability().available;
}

function shouldCoalesceBackground(hasTimer: boolean, lastBackgroundAt: number | null) {
  return hasTimer || (lastBackgroundAt !== null && Date.now() - lastBackgroundAt < BACKGROUND_SYNC_QUIET_MS);
}

async function acknowledgeNativeSave(runtime: PlayerRuntimeV1 | null, checkpoint: RuntimeCheckpointV1) {
  if (!runtime || normallyExiting(runtime)) { return; }
  try { await runtime.acknowledgeCheckpoint?.(checkpoint); }
  catch (failure) {
    // Confirmation only advances the running core's revision. After normal
    // termination there is no live revision to advance; the server commit won.
    if (!normallyExiting(runtime)) { throw failure; }
  }
}

function normallyExiting(runtime: PlayerRuntimeV1) {
  const state = runtime.getState();
  return state === "EXITING" || state === "EXITED";
}

async function sameDraftCheckpoint(draft: SaveDraft, checkpoint: RuntimeCheckpointV1) {
  if (draft.metadata.extinfo.checkpointFormat !== checkpoint.format || draft.payload.size !== checkpoint.bytes.length) { return false; }
  const bytes = new Uint8Array(await draft.payload.arrayBuffer());
  return bytes.every((byte, index) => byte === checkpoint.bytes[index]);
}

function appendRecentTimestamp(existing: readonly number[], nowMs: number): number[] {
  const cutoff = nowMs - RECENT_SYNC_WINDOW_MS;
  const pruned = existing.filter((ts) => ts >= cutoff);
  const next = [...pruned, nowMs];
  return next.length > RECENT_TIMESTAMP_CAP ? next.slice(next.length - RECENT_TIMESTAMP_CAP) : next;
}

function recordSyncSuccess(current: SaveSyncMetrics, feedback: SaveFeedback, nowMs: number): SaveSyncMetrics {
  const isBackground = feedback === "BACKGROUND";
  return {
    ...current,
    totalSyncs: current.totalSyncs + 1,
    manualSyncs: current.manualSyncs + (isBackground ? 0 : 1),
    backgroundSyncs: current.backgroundSyncs + (isBackground ? 1 : 0),
    recentSyncTimestamps: appendRecentTimestamp(current.recentSyncTimestamps, nowMs),
    lastSyncAtMs: nowMs,
    lastSyncKind: isBackground ? "BACKGROUND" : "MANUAL",
  };
}

function recordSyncFailure(current: SaveSyncMetrics): SaveSyncMetrics {
  return { ...current, failedSyncs: current.failedSyncs + 1 };
}

function recordNativeTrigger(current: SaveSyncMetrics, nowMs: number): SaveSyncMetrics {
  return {
    ...current,
    nativeTriggers: current.nativeTriggers + 1,
    recentTriggerTimestamps: appendRecentTimestamp(current.recentTriggerTimestamps, nowMs),
  };
}
