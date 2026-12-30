import type { Schema } from "@/lib/api/types";
import { api, ApiError, result, upload } from "@/lib/api/client";
import { sendBinaryChunk } from "@/lib/api/chunk-upload";
import type { SaveDraft } from "./save-drafts";
import { screenshotFileName } from "./screenshot-file";

export const CHUNKED_SAVE_THRESHOLD_BYTES = 4 * 1024 * 1024;
const MAX_STALLED_OFFSET_CONFLICTS = 5;

export type SaveUploadProgress = {
  uploadedBytes: number;
  totalBytes: number;
};

export function formatSaveUploadProgress(progress: SaveUploadProgress | null): string {
  if (!progress || progress.totalBytes <= 0) {
    return "正在同步存档…";
  }
  const percent = Math.min(100, Math.round((progress.uploadedBytes / progress.totalBytes) * 100));
  const uploadedMb = (progress.uploadedBytes / (1024 * 1024)).toFixed(1);
  const totalMb = (progress.totalBytes / (1024 * 1024)).toFixed(1);
  return `正在同步存档… ${percent}% (${uploadedMb} / ${totalMb} MB)`;
}

export class DraftIdentityMismatch extends Error {
  constructor() {
    super(
      "游戏内容、核心或运行配置已变化，无法恢复这份草稿。草稿和原始身份已保留，请导出备份。",
    );
  }
}

export function sameIdentity(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => sameIdentity(value, right[index]))
    );
  }
  if (
    !left ||
    !right ||
    typeof left !== "object" ||
    typeof right !== "object"
  ) {
    return false;
  }
  const leftObject = left as Record<string, unknown>;
  const rightObject = right as Record<string, unknown>;
  const keys = Object.keys(leftObject);
  return (
    keys.length === Object.keys(rightObject).length &&
    keys.every(
      (key) =>
        Object.hasOwn(rightObject, key) &&
        sameIdentity(leftObject[key], rightObject[key]),
    )
  );
}

function mapSaveCommitError(failure: unknown): never {
  if (failure instanceof ApiError && failure.code === "VERSION_CONFLICT") {
    throw new ApiError(
      failure.code,
      "存档已在另一个页面更新。当前草稿已保留，重新同步不会强行覆盖，请先导出备份。",
      failure.status,
    );
  }
  throw failure;
}

async function commitSingleShot(draft: SaveDraft, runId: string) {
  const form = new FormData();
  form.set("metadata", JSON.stringify({ ...draft.metadata, runId }));
  form.set("payload", draft.payload, "save.bin");
  if (draft.screenshot) {
    form.set(
      "screenshot",
      draft.screenshot,
      screenshotFileName("screenshot", draft.screenshot),
    );
  }
  const path = draft.saveId ? `/api/v1/saves/${draft.saveId}` : "/api/v1/saves";
  return upload<Schema<"Save">>(path, form, draft.saveId ? "PUT" : "POST");
}

async function commitChunked(
  draft: SaveDraft,
  runId: string,
  onProgress?: (progress: SaveUploadProgress) => void,
) {
  const session = result(
    await api.POST("/api/v1/saves/uploads", {
      body: {
        metadata: { ...draft.metadata, runId },
        saveId: draft.saveId,
        sizeBytes: draft.payload.size,
      },
    }),
  );
  let received = session.receivedBytes;
  let stalledConflicts = 0;
  onProgress?.({ uploadedBytes: received, totalBytes: session.sizeBytes });

  while (received < session.sizeBytes) {
    const end = Math.min(session.sizeBytes, received + session.chunkSizeBytes);
    const chunk = draft.payload.slice(received, end);
    const next = await sendBinaryChunk({
      url: `/api/v1/saves/uploads/${encodeURIComponent(session.id)}/chunks?offset=${received}`,
      chunk,
      onConflict: async () =>
        result(
          await api.GET("/api/v1/saves/uploads/{uploadId}", {
            params: { path: { uploadId: session.id } },
          }),
        ).receivedBytes,
    });
    if (next <= received) {
      stalledConflicts += 1;
      if (stalledConflicts >= MAX_STALLED_OFFSET_CONFLICTS) {
        throw new ApiError("UPLOAD_OFFSET_CONFLICT", "存档分片同步冲突，请重试。", 409);
      }
    } else {
      stalledConflicts = 0;
    }
    received = next;
    onProgress?.({ uploadedBytes: received, totalBytes: session.sizeBytes });
  }

  const form = new FormData();
  if (draft.screenshot) {
    form.set(
      "screenshot",
      draft.screenshot,
      screenshotFileName("screenshot", draft.screenshot),
    );
  }
  return upload<Schema<"Save">>(
    `/api/v1/saves/uploads/${encodeURIComponent(session.id)}/commit`,
    form,
    "POST",
  );
}

async function commit(
  draft: SaveDraft,
  runId = draft.metadata.runId,
  onProgress?: (progress: SaveUploadProgress) => void,
) {
  try {
    if (draft.payload.size > CHUNKED_SAVE_THRESHOLD_BYTES) {
      return await commitChunked(draft, runId, onProgress);
    }
    return await commitSingleShot(draft, runId);
  } catch (failure) {
    mapSaveCommitError(failure);
  }
}

async function closeRenewal(runId: string, userId: string) {
  try {
    const response = await api.DELETE("/api/v1/runs/{runId}", {
      params: { path: { runId } },
    });
    if (response.error && response.response.status !== 404) {
      throw new ApiError(
        response.error.code,
        response.error.message,
        response.response.status,
      );
    }
  } catch {
    window.dispatchEvent(
      new CustomEvent("retrom:save-failure", {
        detail: {
          userId,
          message:
            "临时恢复运行未能结束。服务器恢复连接后会自动清理，请保留未同步草稿。",
        },
      }),
    );
  }
}

export async function uploadWithRenewal(
  draft: SaveDraft,
  onProgress?: (progress: SaveUploadProgress) => void,
) {
  try {
    return await commit(draft, draft.metadata.runId, onProgress);
  } catch (failure) {
    if (!(failure instanceof ApiError) || failure.code !== "CONTEXT_EXPIRED") {
      throw failure;
    }
  }
  const renewed = result(
    await api.POST("/api/v1/runs", {
      body: {
        gameId: draft.gameId,
        purpose: "play",
        coreId: draft.metadata.extinfo.coreId,
        ...(draft.saveId ? { saveId: draft.saveId } : {}),
      },
    }),
  );
  try {
    if (!sameIdentity(draft.metadata.extinfo, renewed.extinfo)) {
      throw new DraftIdentityMismatch();
    }
    return await commit(draft, renewed.id, onProgress);
  } finally {
    await closeRenewal(renewed.id, draft.userId);
  }
}
