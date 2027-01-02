"use client";
import { useCallback, useEffect, useState } from "react";
import { ApiError } from "@/lib/api/client";
import { useToast } from "@/components/toast-provider";
import { useResource } from "@/lib/use-resource";
import { loadDirectories, loadTags } from "@/features/library/api";
import {
  debugSearch,
  deleteSearchEmbeddingConfig,
  loadAdminSearchStatus,
  purgeSearchEmbeddings,
  reindexSearchEmbeddings,
  saveSearchEmbeddingConfig,
  testSearchEmbeddingConfig,
  updateSearchEmbeddingControl,
  type AdminSearchStatus,
  type EmbeddingControlInput,
  type EmbeddingProviderConfigInput,
  type EmbeddingTestRequest,
  type EmbeddingTestResponse,
  type SearchDebugRequest,
  type SearchDebugResponse,
} from "./api";

export type SearchAdminTabKey = "config" | "data";

const POLL_INTERVAL_MS = 5000;

function errorMessage(failure: unknown, fallback: string): string {
  return failure instanceof Error && failure.message ? failure.message : fallback;
}

function buildLogAlertKey(reloadTick: number, status: AdminSearchStatus | null): string {
  const stats = status?.stats;
  return `${reloadTick}:${stats?.failedCount ?? 0}:${stats?.readyCount ?? 0}:${stats?.lastSyncedAtMs ?? 0}`;
}

function saveConfigErrorMessage(failure: unknown): string {
  if (failure instanceof ApiError && failure.code === "EMBEDDING_CONFIG_IMMUTABLE") {
    return "模型、向量维度与输入长度在已配置后不可修改，请先删除当前配置后再重新配置。";
  }
  return errorMessage(failure, "保存配置失败。");
}

export function useSearchAdmin() {
  const { notify } = useToast();
  const [activeTab, setActiveTab] = useState<SearchAdminTabKey>("config");
  const [status, setStatus] = useState<AdminSearchStatus | null>(null);
  const [statusError, setStatusError] = useState("");
  const [busyAction, setBusyAction] = useState("");
  const [testResult, setTestResult] = useState<EmbeddingTestResponse | null>(null);
  const [saveError, setSaveError] = useState("");
  const [debugResult, setDebugResult] = useState<SearchDebugResponse | null>(null);
  const [debugError, setDebugError] = useState("");
  const [reloadTick, setReloadTick] = useState(0);

  const directories = useResource(loadDirectories);
  const tags = useResource(loadTags);

  const applyFetchedStatus = useCallback((next: AdminSearchStatus) => {
    setStatus(next);
    setStatusError("");
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadAdminSearchStatus(controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) {
          applyFetchedStatus(next);
        }
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) {
          setStatusError(errorMessage(failure, "无法读取语义检索配置状态。"));
        }
      });
    return () => controller.abort();
  }, [applyFetchedStatus, reloadTick]);

  const shouldPoll = Boolean(
    status &&
      (status.stats.workerRunning ||
        (status.configured &&
          status.control.indexingEnabled &&
          (status.stats.pendingCount > 0 || status.stats.staleCount > 0))),
  );

  useEffect(() => {
    if (!shouldPoll) {
      return;
    }
    const timer = setInterval(() => {
      loadAdminSearchStatus()
        .then((next) => applyFetchedStatus(next))
        .catch(() => {
          // Keep last status visible during transient polling failures.
        });
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [shouldPoll, applyFetchedStatus]);

  const triggerReload = useCallback(() => {
    setReloadTick((value) => value + 1);
  }, []);

  const clearTestResult = useCallback(() => {
    setTestResult(null);
    setSaveError("");
  }, []);

  const testConfig = useCallback(
    async (body: EmbeddingTestRequest) => {
      setBusyAction("test");
      setTestResult(null);
      try {
        const res = await testSearchEmbeddingConfig(body);
        setTestResult(res);
        notify({
          tone: res.ok ? "good" : "bad",
          message: res.ok
            ? `连接成功（${res.dimensions} 维，${res.latencyMs} ms）`
            : res.error || "连接测试失败。",
        });
        return res.ok;
      } catch (failure) {
        const message = errorMessage(failure, "连接测试请求失败。");
        setTestResult({ ok: false, dimensions: 0, latencyMs: 0, error: message });
        notify({ tone: "bad", message });
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [notify],
  );

  const saveConfig = useCallback(
    async (body: EmbeddingProviderConfigInput) => {
      setBusyAction("save");
      setSaveError("");
      try {
        const next = await saveSearchEmbeddingConfig(body);
        setStatus(next);
        setTestResult(null);
        notify({ tone: "good", message: "Embedding 接口配置已保存。" });
        return true;
      } catch (failure) {
        const message = saveConfigErrorMessage(failure);
        setSaveError(message);
        notify({ tone: "bad", message });
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [notify],
  );

  const deleteConfig = useCallback(async () => {
    setBusyAction("delete");
    try {
      const next = await deleteSearchEmbeddingConfig();
      setStatus(next);
      setTestResult(null);
      setDebugResult(null);
      setDebugError("");
      notify({ tone: "good", message: "Embedding 接口配置已删除，语义检索已关闭。" });
      return true;
    } catch (failure) {
      notify({ tone: "bad", message: errorMessage(failure, "删除配置失败。") });
      return false;
    } finally {
      setBusyAction("");
    }
  }, [notify]);

  const updateControl = useCallback(
    async (body: EmbeddingControlInput) => {
      setBusyAction("control");
      try {
        const next = await updateSearchEmbeddingControl(body);
        setStatus(next);
        notify({
          tone: "good",
          message: body.indexingEnabled ? "已开启后台向量自动同步。" : "已暂停后台向量自动同步。",
        });
        return true;
      } catch (failure) {
        notify({ tone: "bad", message: errorMessage(failure, "更新索引控制失败。") });
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [notify],
  );

  const reindex = useCallback(
    async (force: boolean) => {
      setBusyAction(force ? "reindex-force" : "reindex");
      try {
        const next = await reindexSearchEmbeddings({ force });
        setStatus(next);
        notify({
          tone: "good",
          message: force ? "已触发全量重建向量索引。" : "已触发增量补齐向量索引。",
        });
        return true;
      } catch (failure) {
        notify({ tone: "bad", message: errorMessage(failure, "触发重建失败。") });
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [notify],
  );

  const purge = useCallback(async () => {
    setBusyAction("purge");
    try {
      const next = await purgeSearchEmbeddings();
      setStatus(next);
      notify({ tone: "good", message: "已清空所有向量索引并释放内存。" });
      return true;
    } catch (failure) {
      notify({ tone: "bad", message: errorMessage(failure, "清空向量失败。") });
      return false;
    } finally {
      setBusyAction("");
    }
  }, [notify]);

  const runDebug = useCallback(
    async (body: SearchDebugRequest) => {
      setBusyAction("debug");
      setDebugError("");
      try {
        const res = await debugSearch(body);
        setDebugResult(res);
        return true;
      } catch (failure) {
        const message = errorMessage(failure, "召回对比调试请求失败。");
        setDebugError(message);
        notify({ tone: "bad", message });
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [notify],
  );

  return {
    activeTab,
    setActiveTab,
    status,
    statusError,
    logAlertKey: buildLogAlertKey(reloadTick, status),
    busyAction,
    testResult,
    saveError,
    debugResult,
    debugError,
    directories: directories.data?.items ?? [],
    tags: tags.data?.items ?? [],
    triggerReload,
    clearTestResult,
    testConfig,
    saveConfig,
    deleteConfig,
    updateControl,
    reindex,
    purge,
    runDebug,
  };
}
