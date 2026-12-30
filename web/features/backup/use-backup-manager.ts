"use client";
import { useCallback, useEffect, useState } from "react";
import { api, result, upload } from "@/lib/api/client";
import { useToast } from "@/components/toast-provider";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import type {
  BackupConfigRequest,
  BackupControlRequest,
  BackupGCResult,
  BackupObjectPage,
  BackupRestorePreview,
  BackupS3ConfigRequest,
  BackupS3TestResult,
  BackupSnapshotMeta,
  BackupStatusResponse,
  BackupTabKey,
} from "./backup-types";
import { formatRateLimit } from "./backup-types";

export const BACKUP_PAGE_LIMIT = 30;

function errorText(failure: unknown, fallback: string): string {
  return failure instanceof Error && failure.message ? failure.message : fallback;
}

async function fetchObjectsPage(
  statusFilter: string,
  tableFilter: string,
  search: string,
  offset: number,
): Promise<BackupObjectPage> {
  const query: Record<string, string | number> = { limit: BACKUP_PAGE_LIMIT, offset };
  if (statusFilter) { query.status = statusFilter; }
  if (tableFilter) { query.sourceTable = tableFilter; }
  if (search.trim()) { query.q = search.trim(); }
  return result(await api.GET("/api/v1/admin/backup/objects", { params: { query } }));
}

function summarySignature(status: BackupStatusResponse | null): string {
  if (!status?.s3Configured) {
    return "";
  }
  const s = status.summary;
  return `${s.synced.count}:${s.pending.count}:${s.uploading.count}:${s.failed.count}:${s.deleted.count}`;
}

function pollIntervalMs(status: BackupStatusResponse | null, activeTab: BackupTabKey): number {
  if (!status) {
    return 0;
  }
  const syncState = status.sync.state;
  const activeWork =
    syncState === "reconciling" ||
    syncState === "uploading" ||
    syncState === "snapshotting" ||
    status.activeUploads.length > 0 ||
    status.summary.uploading.count > 0 ||
    status.task.status === "running";
  if (activeWork) {
    return 2000;
  }
  if (status.enabled && status.sync.enabled && activeTab === "sync") {
    return 10000;
  }
  return 0;
}

export function useBackupManager() {
  const { notify } = useToast();
  const [activeTab, setActiveTab] = useState<BackupTabKey>("sync");
  const [status, setStatus] = useState<BackupStatusResponse | null>(null);
  const [statusError, setStatusError] = useState("");
  const [objects, setObjects] = useState<BackupObjectPage | null>(null);
  const [objectsLoading, setObjectsLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState("");
  const [tableFilter, setTableFilter] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const debouncedSearch = useDebouncedValue(searchQuery, 250);
  const [offset, setOffset] = useState(0);

  const [snapshots, setSnapshots] = useState<BackupSnapshotMeta[]>([]);
  const [snapshotsLoading, setSnapshotsLoading] = useState(false);
  const [snapshotsError, setSnapshotsError] = useState("");
  const [preview, setPreview] = useState<BackupRestorePreview | null>(null);
  const [skipMissingAttachments, setSkipMissingAttachments] = useState(true);
  const [gcResult, setGCResult] = useState<BackupGCResult | null>(null);
  const [s3TestResult, setS3TestResult] = useState<BackupS3TestResult | null>(null);
  const [busyAction, setBusyAction] = useState("");
  const [statusTick, setStatusTick] = useState(0);
  const [manualTick, setManualTick] = useState(0);

  const triggerReload = useCallback(() => {
    setStatusTick((tick) => tick + 1);
    setManualTick((tick) => tick + 1);
  }, []);

  const summaryKey = summarySignature(status);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const next = result(await api.GET("/api/v1/admin/backup/status"));
        if (active) { setStatus(next); setStatusError(""); }
      } catch (failure) {
        if (active) { setStatusError(errorText(failure, "加载备份状态失败。")); }
      }
    })();
    return () => { active = false; };
  }, [statusTick]);

  useEffect(() => {
    if (!status?.enabled || activeTab !== "sync") { return undefined; }
    let active = true;
    void (async () => {
      setObjectsLoading(true);
      try {
        const page = await fetchObjectsPage(statusFilter, tableFilter, debouncedSearch, offset);
        if (active) { setObjects(page); }
      } catch (failure) {
        if (active) { notify({ tone: "bad", message: errorText(failure, "加载同步明细失败。") }); }
      } finally {
        if (active) { setObjectsLoading(false); }
      }
    })();
    return () => { active = false; };
  }, [status?.enabled, activeTab, statusFilter, tableFilter, debouncedSearch, offset, summaryKey, manualTick, notify]);

  useEffect(() => {
    if (!status?.s3Configured || activeTab !== "snapshots") { return undefined; }
    let active = true;
    void (async () => {
      setSnapshotsLoading(true);
      try {
        const list = result(await api.GET("/api/v1/admin/backup/snapshots"));
        if (active) { setSnapshots(list.items); setSnapshotsError(""); }
      } catch (failure) {
        if (active) {
          const message = errorText(failure, "加载快照列表失败。");
          setSnapshotsError(message);
          notify({ tone: "bad", message });
        }
      } finally {
        if (active) { setSnapshotsLoading(false); }
      }
    })();
    return () => { active = false; };
  }, [status?.s3Configured, activeTab, manualTick, notify]);

  const intervalMs = pollIntervalMs(status, activeTab);
  useEffect(() => {
    if (intervalMs <= 0) { return undefined; }
    const timer = window.setInterval(() => setStatusTick((tick) => tick + 1), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);

  async function withBusy(key: string, fallbackErr: string, fn: () => Promise<void>) {
    setBusyAction(key);
    try {
      await fn();
    } catch (failure) {
      notify({ tone: "bad", message: errorText(failure, fallbackErr) });
    } finally {
      setBusyAction("");
    }
  }

  return {
    activeTab, setActiveTab, status, statusError, objects, objectsLoading,
    statusFilter, tableFilter, searchQuery, offset, setOffset,
    logAlertKey: `${manualTick}:${status?.lastSyncError ?? ""}:${status?.summary.failed.count ?? 0}:${snapshotsError}`,
    setStatusFilter: (val: string) => { setOffset(0); setStatusFilter(val); },
    setTableFilter: (val: string) => { setOffset(0); setTableFilter(val); },
    setSearchQuery: (val: string) => { setOffset(0); setSearchQuery(val); },
    snapshots, snapshotsLoading, snapshotsError, preview, skipMissingAttachments, setSkipMissingAttachments,
    gcResult, s3TestResult, busyAction, triggerReload,
    testS3: async (body: BackupS3ConfigRequest): Promise<boolean> => {
      let ok = false;
      await withBusy("s3-test", "测试 S3 连接失败。", async () => {
        const res = result(await api.POST("/api/v1/admin/backup/s3/test", { body }));
        setS3TestResult(res);
        ok = res.ok;
        notify({
          tone: res.ok ? "good" : "bad",
          message: res.ok
            ? `S3 连通成功（${res.latencyMs} ms，发现 ${res.snapshotCount} 份快照）。`
            : `S3 连接失败：${res.message}`,
        });
      });
      return ok;
    },
    saveS3: (body: BackupS3ConfigRequest) =>
      void withBusy("s3-save", "保存 S3 配置失败。", async () => {
        const next = result(await api.PUT("/api/v1/admin/backup/s3", { body }));
        setStatus(next);
        setS3TestResult(null);
        setManualTick((tick) => tick + 1);
        notify({ tone: "good", message: "远程存储（S3）配置已保存并热生效。" });
      }),
    deleteS3: async (): Promise<boolean> => {
      let deleted = false;
      await withBusy("s3-delete", "删除 S3 配置失败。", async () => {
        const next = result(await api.DELETE("/api/v1/admin/backup/s3"));
        setStatus(next);
        setObjects(null);
        setSnapshots([]);
        setSnapshotsError("");
        setPreview(null);
        setGCResult(null);
        setS3TestResult(null);
        setManualTick((tick) => tick + 1);
        deleted = true;
        notify({ tone: "warn", message: "已删除 S3 配置并清空本地同步索引。" });
      });
      return deleted;
    },
    saveBackupConfig: async (body: BackupConfigRequest): Promise<boolean> => {
      let saved = false;
      await withBusy("config-save", "保存备份策略失败。", async () => {
        const next = result(await api.PUT("/api/v1/admin/backup/config", { body }));
        setStatus(next);
        setManualTick((tick) => tick + 1);
        saved = true;
        notify({ tone: "good", message: "备份加密与策略配置已保存。" });
      });
      return saved;
    },
    updateControl: (body: BackupControlRequest) =>
      void withBusy("control", "更新同步控制失败。", async () => {
        const next = result(await api.PATCH("/api/v1/admin/backup/control", { body }));
        setStatus(next);
        setManualTick((tick) => tick + 1);
        if (typeof body.syncEnabled === "boolean") {
          notify({
            tone: body.syncEnabled ? "good" : "warn",
            message: body.syncEnabled
              ? "已开启后台增量同步。"
              : "已暂停同步，在途分块已中止并保留已完成分块断点。",
          });
        } else if (typeof body.uploadRateLimitBytesPerSec === "number") {
          notify({
            tone: "good",
            message: `上传限速已更新为：${formatRateLimit(body.uploadRateLimitBytesPerSec)}。`,
          });
        }
      }),
    runSync: (retryFailed: boolean) =>
      void withBusy(retryFailed ? "retry" : "sync", "触发同步失败。", async () => {
        const res = result(await api.POST("/api/v1/admin/backup/sync", { body: { retryFailed } }));
        notify({
          tone: "good",
          message: retryFailed
            ? `已重置 ${res.resetFailed} 个失败项并触发后台同步。`
            : "已触发后台增量扫描与同步。",
        });
        triggerReload();
      }),
    createSnapshot: () =>
      void withBusy("snapshot", "生成快照失败。", async () => {
        const meta = result(await api.POST("/api/v1/admin/backup/snapshots"));
        notify({ tone: "good", message: `已生成全量加密快照（${meta.snapshotId.slice(0, 8)}）。` });
        triggerReload();
      }),
    previewS3: (snapshotId: string) =>
      void withBusy(`preview-${snapshotId}`, "预检远端快照失败。", async () => {
        setPreview(result(await api.POST("/api/v1/admin/backup/restore/preview", { body: { snapshotId } })));
      }),
    previewUpload: (file: File) =>
      void withBusy("preview-upload", "解析上传快照失败。", async () => {
        const body = new FormData();
        body.set("file", file);
        const res = await upload<BackupRestorePreview>("/api/v1/admin/backup/restore/preview-upload", body, "POST");
        setPreview(res);
        notify({ tone: "good", message: "本地加密快照预检完成。" });
      }),
    startRestore: () => {
      if (!preview || !preview.keyMatches) { return; }
      const body = preview.source === "upload" && preview.uploadToken
        ? { uploadToken: preview.uploadToken, skipMissingAttachments }
        : { snapshotId: preview.snapshotId, skipMissingAttachments };
      void withBusy("restore", "启动重建任务失败。", async () => {
        result(await api.POST("/api/v1/admin/backup/restore/start", { body }));
        setPreview(null);
        notify({ tone: "good", message: "已启动后台游戏库重建任务。" });
        triggerReload();
      });
    },
    runGC: (dryRun: boolean) =>
      void withBusy(dryRun ? "gc-dry" : "gc-exec", "执行远端 GC 失败。", async () => {
        const res = result(await api.POST("/api/v1/admin/backup/gc", { body: { dryRun } }));
        setGCResult(res);
        notify({
          tone: "good",
          message: dryRun
            ? `GC 预检完成，可清理 ${res.candidateObjects} 个对象。`
            : `远端清理完成，已删除 ${res.deletedObjects} 个对象。`,
        });
        triggerReload();
      }),
    cancelTask: () =>
      void withBusy("cancel", "取消任务失败。", async () => {
        result(await api.POST("/api/v1/admin/backup/task/cancel"));
        notify({ tone: "warn", message: "已请求取消当前后台任务。" });
        triggerReload();
      }),
    dismissTask: () =>
      void withBusy("dismiss", "关闭任务提示失败。", async () => {
        const res = await api.POST("/api/v1/admin/backup/task/dismiss");
        if (res.error) {
          throw new Error(res.error.message || "关闭任务提示失败。");
        }
        triggerReload();
      }),
  };
}
