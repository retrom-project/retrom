import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/toast-provider";
import { BackupManager } from "./backup-manager";

function renderManager() {
  return render(
    <ToastProvider>
      <BackupManager />
    </ToastProvider>,
  );
}

const enabledStatus = {
  enabled: true,
  endpoint: "https://s3.example.com",
  region: "auto",
  bucket: "retrom-backup",
  prefix: "retrom",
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
    status: "idle",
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

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("BackupManager", () => {
  it("shows configuration guidance when S3 backup is disabled", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
        if (url.includes("/api/v1/admin/backup/status")) {
          return Response.json({ ...enabledStatus, enabled: false });
        }
        return Response.json({}, { status: 404 });
      }),
    );

    renderManager();
    expect(await screen.findByText("S3 旁路备份尚未启用")).toBeInTheDocument();
    expect(screen.getByText("RETROM_BACKUP_S3_BUCKET")).toBeInTheDocument();
  });

  it("renders sync summary, 2000-row truncated notice, snapshot preview, and GC panel", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
        if (url.includes("/api/v1/admin/backup/status")) {
          return Response.json(enabledStatus);
        }
        if (url.includes("/api/v1/admin/backup/objects")) {
          return Response.json({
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
          });
        }
        if (url.includes("/api/v1/admin/backup/snapshots")) {
          return Response.json({ items: [enabledStatus.latestSnapshot] });
        }
        if (url.includes("/api/v1/admin/backup/restore/preview")) {
          return Response.json({
            source: "s3",
            snapshotId: enabledStatus.latestSnapshot.snapshotId,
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
          });
        }
        if (url.includes("/api/v1/admin/backup/gc")) {
          return Response.json({
            dryRun: true,
            inspectedSnapshots: 1,
            protectedObjects: 2,
            candidateObjects: 1,
            deletedObjects: 0,
            deletedChunks: 0,
            reclaimedBytes: 1024,
          });
        }
        return Response.json({}, { status: 404 });
      }),
    );

    renderManager();
    expect(await screen.findByText("Chrono Adventure / game.bin")).toBeInTheDocument();
    expect(screen.getByText(/仅展示最新 2000 条记录/)).toBeInTheDocument();
    expect(screen.getByText(/限速 1 MiB\/s/)).toBeInTheDocument();
    expect(screen.getByText("0123456789abcdef")).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "本地校验与修复" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "快照与重建" }));
    expect(await screen.findByText(enabledStatus.latestSnapshot.snapshotId)).toBeInTheDocument();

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
});
