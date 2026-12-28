"use client";
import { useCallback, useEffect, useState } from "react";
import { api, result, upload } from "@/lib/api/client";
import { useToast } from "@/components/toast-provider";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import type {
  BackupGCResult,
  BackupObjectPage,
  BackupRepairVerifyResult,
  BackupResolveAction,
  BackupRestorePreview,
  BackupSnapshotMeta,
  BackupStatusResponse,
  BackupTabKey,
} from "./backup-types";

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
  const [preview, setPreview] = useState<BackupRestorePreview | null>(null);
  const [skipMissingAttachments, setSkipMissingAttachments] = useState(true);

  const [verifySha256, setVerifySha256] = useState(false);
  const [verifyResult, setVerifyResult] = useState<BackupRepairVerifyResult | null>(null);
  const [gcResult, setGCResult] = useState<BackupGCResult | null>(null);
  const [busyAction, setBusyAction] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);

  const triggerReload = useCallback(() => {
    setRefreshTick((tick) => tick + 1);
  }, []);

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
  }, [refreshTick]);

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
  }, [status?.enabled, activeTab, statusFilter, tableFilter, debouncedSearch, offset, refreshTick, notify]);

  useEffect(() => {
    if (!status?.enabled || activeTab !== "snapshots") { return undefined; }
    let active = true;
    void (async () => {
      setSnapshotsLoading(true);
      try {
        const list = result(await api.GET("/api/v1/admin/backup/snapshots"));
        if (active) { setSnapshots(list.items); }
      } catch (failure) {
        if (active) { notify({ tone: "bad", message: errorText(failure, "加载快照列表失败。") }); }
      } finally {
        if (active) { setSnapshotsLoading(false); }
      }
    })();
    return () => { active = false; };
  }, [status?.enabled, activeTab, refreshTick, notify]);

  const shouldPoll = Boolean(
    status?.enabled &&
      (status.activeUploads.length > 0 ||
        status.summary.uploading.count > 0 ||
        status.task.status === "running"),
  );

  useEffect(() => {
    if (!shouldPoll) { return undefined; }
    const timer = window.setInterval(triggerReload, 2000);
    return () => window.clearInterval(timer);
  }, [shouldPoll, triggerReload]);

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
    setStatusFilter: (val: string) => { setOffset(0); setStatusFilter(val); },
    setTableFilter: (val: string) => { setOffset(0); setTableFilter(val); },
    setSearchQuery: (val: string) => { setOffset(0); setSearchQuery(val); },
    snapshots, snapshotsLoading, preview, skipMissingAttachments, setSkipMissingAttachments,
    verifySha256, setVerifySha256, verifyResult, gcResult, busyAction, triggerReload,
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
    verifyLocal: () =>
      void withBusy("verify", "校验本地文件失败。", async () => {
        setVerifyResult(result(await api.POST("/api/v1/admin/backup/repair/verify", { body: { verifySha256 } })));
      }),
    startRepair: () =>
      void withBusy("repair", "启动本地修复任务失败。", async () => {
        result(await api.POST("/api/v1/admin/backup/repair/start", { body: { verifySha256 } }));
        setVerifyResult(null);
        notify({ tone: "good", message: "已启动本地文件 S3 补齐任务。" });
        triggerReload();
      }),
    resolveIssue: (action: BackupResolveAction) =>
      void withBusy("resolve", "清理失效引用失败。", async () => {
        const res = result(await api.POST("/api/v1/admin/backup/repair/resolve", { body: { actions: [action] } }));
        notify({
          tone: res.errors.length > 0 ? "warn" : "good",
          message: res.errors.length > 0 ? `处理部分失败：${res.errors[0]}` : "已清理对应失效数据库引用。",
        });
        if (verifyResult) {
          setVerifyResult(result(await api.POST("/api/v1/admin/backup/repair/verify", { body: { verifySha256 } })));
        }
        triggerReload();
      }),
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
