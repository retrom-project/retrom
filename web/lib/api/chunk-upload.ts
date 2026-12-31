import type { Schema } from "./types";
import { ApiError, readError, writeHeaders } from "./client";

export const DEFAULT_CHUNK_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const;
export const DEFAULT_CHUNK_TIMEOUT_MS = 120_000;

export type SendBinaryChunkOptions = {
  url: string;
  chunk: Blob;
  signal?: AbortSignal;
  timeoutMs?: number;
  retryDelaysMs?: readonly number[];
  onConflict: () => Promise<number>;
  onRetry?: () => void;
};

/** Sends one binary chunk via PUT with timeout, retry on transient/408/429/5xx, and 409 offset sync. */
export async function sendBinaryChunk({
  url,
  chunk,
  signal,
  timeoutMs = DEFAULT_CHUNK_TIMEOUT_MS,
  retryDelaysMs = DEFAULT_CHUNK_RETRY_DELAYS_MS,
  onConflict,
  onRetry,
}: SendBinaryChunkOptions): Promise<number> {
  for (let attempt = 0; ; attempt += 1) {
    signal?.throwIfAborted();
    let response: Response;
    try {
      response = await executeChunkPut(url, chunk, timeoutMs, signal);
    } catch (failure) {
      if (signal?.aborted || attempt >= retryDelaysMs.length) {
        throw failure;
      }
      onRetry?.();
      await waitAbortable(retryDelaysMs[attempt], signal);
      continue;
    }
    const payload: unknown = await response.json().catch(() => null);
    if (response.ok) {
      return (payload as Schema<"UploadProgress">).receivedBytes;
    }
    if (response.status === 409) {
      return onConflict();
    }
    if (!isRetryableChunkStatus(response.status) || attempt >= retryDelaysMs.length) {
      const error = readError(payload, response.status);
      throw new ApiError(error.code, error.message, response.status);
    }
    onRetry?.();
    await waitAbortable(retryDelaysMs[attempt], signal);
  }
}

async function executeChunkPut(
  url: string,
  chunk: Blob,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Response> {
  const timeoutController = new AbortController();
  const timeoutHandle = setTimeout(
    () => timeoutController.abort(new DOMException("Chunk upload timed out", "TimeoutError")),
    timeoutMs,
  );
  const attemptSignal = signal
    ? AbortSignal.any([signal, timeoutController.signal])
    : timeoutController.signal;
  try {
    return await fetch(url, {
      method: "PUT",
      credentials: "same-origin",
      headers: { ...writeHeaders(), "Content-Type": "application/octet-stream" },
      body: chunk,
      signal: attemptSignal,
    });
  } finally {
    clearTimeout(timeoutHandle);
  }
}

function isRetryableChunkStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function waitAbortable(milliseconds: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, milliseconds);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}
