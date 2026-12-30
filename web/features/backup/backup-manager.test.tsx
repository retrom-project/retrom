import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/toast-provider";
import { BackupManager } from "./backup-manager";
import type { BackupStatusResponse } from "./backup-types";

function renderManager() {
  return render(
    <ToastProvider>
      <BackupManager />
    </ToastProvider>,
  );
}

const enabledStatus: BackupStatusResponse = {
  enabled: true,
  s3Configured: true,
  hasSecretAccessKey: true,
  hasEncryptionKey: true,
  endpoint: "https://s3.example.com",
  region: "auto",
  bucket: "retrom-backup",
  prefix: "retrom",
  forcePathStyle: true,
  accessKeyId: "ak-test",
  keyId: "0123456789abcdef",
  chunkSizeBytes: 134217728,
  syncIntervalSeconds: 300,
  concurrency: 2,
  uploadRateLimitBytesPerSec: 1048576,
  snapshotIntervalDays: 7,
  snapshotKeep: 10,
  gcGraceDays: 30,
  summary: {
    pending: { count: 0, bytes: 0 },
    uploading: { count: 0, bytes: 0 },
    synced: { count: 2, bytes: 2048000 },
    failed: { count: 0, bytes: 0 },
    deleted: { count: 1, bytes: 1024 },
  },
  sync: {
    enabled: true,
    pausedAtMs: null,
    state: "idle" as const,
    bytesPerSecond: 1048576,
    remainingBytes: 0,
    etaSeconds: null,
    lastCycleStartedAtMs: 1798463900000,
    lastCycleFinishedAtMs: 1798464000000,
    nextScheduledSyncAtMs: 1798464300000,
    sessionUploadedBytes: 2048000,
    sessionUploadedFiles: 2,
  },
  activeUploads: [],
  latestSnapshot: {
    snapshotId: "11111111-1111-1111-1111-111111111111",
    objectKey: "retrom/snapshots/0001798464000000-11111111-1111-1111-1111-111111111111.retrom-snap",
    createdAtMs: 1798464000000,
    sizeBytes: 4096,
  },
  lastSyncError: "",
  task: {
    kind: "",
    status: "idle" as const,
    startedAtMs: null,
    updatedAtMs: null,
    finishedAtMs: null,
    totalItems: 0,
    completedItems: 0,
    skippedItems: 0,
    warningItems: 0,
    failedItems: 0,
    totalBytes: 0,
    processedBytes: 0,
    bytesPerSecond: 0,
    currentItem: "",
    currentFile: "",
    currentChunk: 0,
    totalChunks: 0,
    warnings: [],
    failures: [],
    lastError: "",
  },
};

const sampleObjectsPage = {
  total: 2000,
  limit: 30,
  offset: 0,
  truncated: true,
  items: [
    {
      storageKey: "games/g1/f1",
      sourceTable: "game_file_tab",
      ownerId: "g1",
      displayName: "Chrono Adventure / game.bin",
      plainSizeBytes: 1024000,
      plainSha256: "abc",
      chunkSizeBytes: 134217728,
      chunkCount: 1,
      uploadedChunks: 1,
      encryptionScheme: "aes256gcm-stream-v1",
      keyId: "0123456789abcdef",
      remotePrefix: "retrom/blobs/aa/1",
      status: "synced",
      attemptCount: 0,
      nextRetryAtMs: 0,
      lastError: "",
      syncedAtMs: 1798464000000,
      deletedAtMs: null,
      createdAtMs: 1798464000000,
      updatedAtMs: 1798464000000,
    },
  ],
};

const samplePreview = {
  source: "s3",
  snapshotId: enabledStatus.latestSnapshot!.snapshotId,
  createdAtMs: 1798464000000,
  keyId: "0123456789abcdef",
  keyMatches: true,
  counts: { directories: 1, tags: 2, bios: 1, games: 1, files: 2, totalBytes: 2048000 },
  existingDirectories: 0,
  existingTags: 0,
  existingBios: 0,
  existingGames: 0,
  requiredBytes: 1075789824,
  availableBytes: 50000000000,
  sufficientDiskSpace: true,
};

const sampleGCResult = {
  dryRun: true,
  inspectedSnapshots: 1,
  protectedObjects: 2,
  candidateObjects: 1,
  deletedObjects: 0,
  deletedChunks: 0,
  reclaimedBytes: 1024,
};

function requestMeta(input: RequestInfo | URL, init?: RequestInit): { url: string; method: string } {
  const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
  const method = input instanceof Request ? input.method : init?.method ?? "GET";
  return { url, method };
}

function applyControlPatch(
  prev: typeof enabledStatus,
  parsed: Record<string, unknown>,
): typeof enabledStatus {
  let next = prev;
  if (typeof parsed.syncEnabled === "boolean") {
    next = {
      ...next,
      sync: {
        ...next.sync,
        enabled: parsed.syncEnabled,
        state: parsed.syncEnabled ? "idle" : "paused",
        pausedAtMs: parsed.syncEnabled ? null : 1798465000000,
      },
    };
  }
  if (typeof parsed.uploadRateLimitBytesPerSec === "number") {
    next = { ...next, uploadRateLimitBytesPerSec: parsed.uploadRateLimitBytesPerSec };
  }
  return next;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("BackupManager", () => {
  it("guides unconfigured instance to Storage & Config tab for S3 test and save", async () => {
    let current = {
      ...enabledStatus,
      enabled: false,
      s3Configured: false,
      hasSecretAccessKey: false,
      hasEncryptionKey: false,
      endpoint: "",
      bucket: "",
      accessKeyId: "",
      keyId: "",
      sync: { ...enabledStatus.sync, enabled: false, state: "unconfigured" as const, bytesPerSecond: 0 },
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
        const method = input instanceof Request ? input.method : init?.method ?? "GET";
        if (url.includes("/api/v1/admin/logs/summary")) {
          return Response.json({ windowMinutes: 60, items: [] });
        }
        if (url.includes("/api/v1/admin/backup/status")) {
          return Response.json(current);
        }
        if (url.includes("/api/v1/admin/backup/s3/test") && method === "POST") {
          return Response.json({ ok: true, snapshotCount: 2, latencyMs: 18, message: "S3 存储连接成功" });
        }
        if (url.includes("/api/v1/admin/backup/s3") && method === "PUT") {
          current = {
            ...current,
            s3Configured: true,
            hasSecretAccessKey: true,
            bucket: "my-bucket-2",
            accessKeyId: "ak-1",
          };
          return Response.json(current);
        }
        if (url.includes("/api/v1/admin/backup/s3") && method === "DELETE") {
          current = {
            ...current,
            enabled: false,
            s3Configured: false,
            hasSecretAccessKey: false,
            bucket: "",
            accessKeyId: "",
          };
          return Response.json(current);
        }
        return Response.json({ items: [] });
      }),
    );

    renderManager();
    expect(await screen.findByText("尚未配置 S3 远程存储")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "前往存储与配置" }));

    expect(await screen.findByText("1. 远程存储（S3）配置")).toBeInTheDocument();
    // Path-Style defaults to checked; Save button stays hidden until connection test passes.
    expect(screen.getByLabelText(/使用 Path-Style/)).toBeChecked();
    expect(screen.queryByRole("button", { name: "保存 S3 配置" })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Bucket 名称（必填）"), { target: { value: "my-bucket" } });
    fireEvent.change(screen.getByLabelText("Access Key ID（必填）"), { target: { value: "ak-1" } });
    fireEvent.change(screen.getByLabelText(/Secret Access Key/), { target: { value: "sk-1" } });

    fireEvent.click(screen.getByRole("button", { name: "测试 S3 连接" }));
    expect(await screen.findByText(/检测到 2 份远端快照/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存 S3 配置" })).toBeInTheDocument();

    // Modifying a field invalidates prior test pass and hides Save until re-tested.
    fireEvent.change(screen.getByLabelText("Bucket 名称（必填）"), { target: { value: "my-bucket-2" } });
    expect(screen.queryByRole("button", { name: "保存 S3 配置" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "测试 S3 连接" }));
    const saveBtn = await screen.findByRole("button", { name: "保存 S3 配置" });
    fireEvent.click(saveBtn);

    // After save, card switches to read-only locked mode with delete button.
    expect(await screen.findByText("已配置 · 只读锁定")).toBeInTheDocument();
    expect(screen.queryByLabelText("Bucket 名称（必填）")).not.toBeInTheDocument();

    // Deleting while sync is paused warns about re-upload and returns to setup form.
    fireEvent.click(screen.getByRole("button", { name: "删除 S3 配置" }));
    expect(await screen.findByText(/后续重新配置 S3 后，系统会重新上传全部游戏库文件/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "确认删除配置" }));
    expect(await screen.findByLabelText("Bucket 名称（必填）")).toBeInTheDocument();
  });

  it("renders live sync controls, pause/resume toggle, hot rate limit, 2000-row notice, and snapshots", async () => {
    let current = { ...enabledStatus };
    const controlCalls: Array<Record<string, unknown>> = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const { url, method } = requestMeta(input, init);
        if (url.includes("/api/v1/admin/backup/control") && method === "PATCH") {
          const rawBody = input instanceof Request ? await input.text() : String(init?.body ?? "{}");
          const parsed = JSON.parse(rawBody) as Record<string, unknown>;
          controlCalls.push(parsed);
          current = applyControlPatch(current, parsed);
          return Response.json(current);
        }
        if (url.includes("/api/v1/admin/logs/summary")) {
          return Response.json({
            windowMinutes: 60,
            items: [{ catalog: "backup", errorCount: 1, warnCount: 0, latestAtMs: 1798464000000 }],
          });
        }
        if (url.includes("/api/v1/admin/backup/status")) { return Response.json(current); }
        if (url.includes("/api/v1/admin/backup/objects")) { return Response.json(sampleObjectsPage); }
        if (url.includes("/api/v1/admin/backup/snapshots")) {
          return Response.json({ items: [enabledStatus.latestSnapshot] });
        }
        if (url.includes("/api/v1/admin/backup/restore/preview")) { return Response.json(samplePreview); }
        if (url.includes("/api/v1/admin/backup/gc")) { return Response.json(sampleGCResult); }
        return Response.json({}, { status: 404 });
      }),
    );

    renderManager();
    expect(await screen.findByText("Chrono Adventure / game.bin")).toBeInTheDocument();
    const logAlert = await screen.findByRole("link", { name: /近 1 小时有 1 条异常日志/ });
    expect(logAlert).toHaveAttribute("href", "/admin/logs?catalog=backup");
    expect(screen.getByText(/仅展示最新 2000 条记录/)).toBeInTheDocument();
    expect(screen.getByText(/限速：1 MiB\/s/)).toBeInTheDocument();
    expect(screen.getByText(/Key ID: 0123456789abcdef/)).toBeInTheDocument();

    expect(screen.queryByRole("button", { name: "立即同步" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "立即生成快照" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "修改配置" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "暂停同步" }));
    expect(await screen.findByText("已手动暂停")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "开启同步" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "5 MiB/s" }));
    await waitFor(() => {
      expect(screen.getByText(/限速：5 MiB\/s/)).toBeInTheDocument();
    });
    expect(controlCalls).toContainEqual({ syncEnabled: false });
    expect(controlCalls).toContainEqual({ uploadRateLimitBytesPerSec: 5 * 1024 * 1024 });

    fireEvent.click(screen.getByRole("tab", { name: "快照与重建" }));
    expect(await screen.findByText(enabledStatus.latestSnapshot!.snapshotId)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "预检并重建" }));
    expect(await screen.findByText("重建预检报告")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认开始重建游戏库" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "预检可释放空间" }));
    await waitFor(() => {
      expect(screen.getByText(/可安全回收 1 个过期对象/)).toBeInTheDocument();
    });
  });

  it("shows a clear 100% no-op summary when restore completes with zero new items and allows dismissing it", async () => {
    let dismissed = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
        const method = input instanceof Request ? input.method : init?.method;
        if (url.includes("/api/v1/admin/logs/summary")) {
          return Response.json({ windowMinutes: 60, items: [] });
        }
        if (url.includes("/api/v1/admin/backup/task/dismiss") && method === "POST") {
          dismissed = true;
          return new Response(null, { status: 204 });
        }
        if (url.includes("/api/v1/admin/backup/status")) {
          return Response.json({
            ...enabledStatus,
            task: dismissed
              ? enabledStatus.task
              : { ...enabledStatus.task, kind: "restore", status: "completed" },
          });
        }
        if (url.includes("/api/v1/admin/backup/snapshots")) {
          return Response.json({ items: [enabledStatus.latestSnapshot] });
        }
        return Response.json({ total: 0, limit: 30, offset: 0, truncated: false, items: [] });
      }),
    );

    renderManager();
    fireEvent.click(await screen.findByRole("tab", { name: "快照与重建" }));
    expect(await screen.findByText("没有需要写入的新资产，重建已完成")).toBeInTheDocument();
    expect(screen.getByText("100% · 无需下载")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "关闭提示" }));
    await waitFor(() => {
      expect(screen.queryByText("没有需要写入的新资产，重建已完成")).not.toBeInTheDocument();
    });
  });

  it("shows an actionable error banner when S3 snapshot listing returns 503", async () => {
    let current = { ...enabledStatus };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const { url, method } = requestMeta(input, init);
        if (url.includes("/api/v1/admin/logs/summary")) {
          return Response.json({ windowMinutes: 60, items: [] });
        }
        if (url.includes("/api/v1/admin/backup/status")) {
          return Response.json(current);
        }
        if (url.includes("/api/v1/admin/backup/config") && method === "PUT") {
          current = {
            ...current,
            concurrency: 4,
          };
          return Response.json(current);
        }
        if (url.includes("/api/v1/admin/backup/snapshots")) {
          return Response.json(
            {
              code: "BACKUP_REMOTE_UNAVAILABLE",
              message: "Remote S3 storage is unreachable; check S3 endpoint, credentials, or system logs",
            },
            { status: 503 },
          );
        }
        return Response.json({ total: 0, limit: 30, offset: 0, truncated: false, items: [] });
      }),
    );

    renderManager();
    fireEvent.click(await screen.findByRole("tab", { name: "快照与重建" }));
    expect(await screen.findByText(/无法读取远端 S3 快照列表/)).toBeInTheDocument();
    expect(screen.getByText(/当前无法连接到 S3 远端存储/)).toBeInTheDocument();

    // Opening delete dialog while sync is still enabled blocks deletion and guides user to pause first.
    fireEvent.click(screen.getByRole("tab", { name: "存储与配置" }));
    // Policy inputs are not splayed out inline; clicking "修改策略" opens the edit modal.
    expect(screen.queryByLabelText("并发传输数（1–8）")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "修改策略" }));
    const concurrencyInput = await screen.findByLabelText("并发传输数（1–8）");
    fireEvent.change(concurrencyInput, { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "保存备份配置" }));
    expect(await screen.findByText("4 并发")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "删除 S3 配置" }));
    expect(await screen.findByText(/删除配置前必须先停止后台自动同步/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认删除配置" })).toBeDisabled();
  });
});
