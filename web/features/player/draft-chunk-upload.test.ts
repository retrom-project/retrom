import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureClient } from "@/lib/api/client";
import { checkpoint, runFixture } from "./player-test-fixture";
import {
  CHUNKED_SAVE_THRESHOLD_BYTES,
  formatSaveUploadProgress,
  uploadWithRenewal,
  type SaveUploadProgress,
} from "./draft-upload";
import { makeDraft } from "./save-drafts";

function sizedDraft(sizeBytes: number, screenshot: Blob | null = null) {
  const draft = makeDraft("owner", runFixture(), checkpoint, screenshot, null, false);
  const blob = new Blob([new Uint8Array(Math.min(sizeBytes, 32))], { type: "application/octet-stream" });
  Object.defineProperty(blob, "size", { value: sizeBytes });
  blob.slice = (start = 0, end = sizeBytes) => {
    const length = Math.max(0, Math.min(sizeBytes, end) - Math.max(0, start));
    const part = new Blob([new Uint8Array(Math.min(length, 16))], { type: "application/octet-stream" });
    Object.defineProperty(part, "size", { value: length });
    return part;
  };
  draft.payload = blob;
  return draft;
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function parseRequest(input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) {
  const reqUrl = input instanceof Request ? input.url : String(input);
  const method = input instanceof Request ? input.method : (init?.method ?? "GET");
  return { method, url: new URL(reqUrl, "http://localhost") };
}

beforeEach(() => {
  configureClient("csrf-token");
});

afterEach(() => {
  configureClient("");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("chunked resumable save upload", () => {
  it("keeps saves at or below 4 MiB on the fast single-shot multipart path", async () => {
    const draft = sizedDraft(CHUNKED_SAVE_THRESHOLD_BYTES);
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ id: draft.id, version: 1 }));
    vi.stubGlobal("fetch", fetchMock);

    const saved = await uploadWithRenewal(draft);
    expect(saved.version).toBe(1);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("/api/v1/saves");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBeInstanceOf(FormData);
  });

  it("uploads saves above 4 MiB in chunks, syncs 409 offset, retries transient errors, reports progress, and commits screenshot", async () => {
    vi.useFakeTimers();
    const size = 5 * 1024 * 1024;
    const chunkSize = 1024 * 1024;
    const screenshot = new Blob([Uint8Array.of(0x89, 0x50, 0x4e, 0x47)], { type: "image/png" });
    const draft = sizedDraft(size, screenshot);
    const uploadId = "11111111-1111-4111-8111-111111111111";
    const sentOffsets: number[] = [];
    let chunkCalls = 0;

    const handleChunk = (offset: number): Promise<Response> => {
      chunkCalls += 1;
      sentOffsets.push(offset);
      if (chunkCalls === 1) { return Promise.reject(new TypeError("offline")); }
      if (chunkCalls === 2) { return Promise.resolve(jsonResponse({ code: "SERVICE_UNAVAILABLE", message: "retry" }, 503)); }
      if (chunkCalls === 3) { return Promise.resolve(jsonResponse({ code: "UPLOAD_OFFSET_CONFLICT", message: "conflict" }, 409)); }
      const next = Math.min(size, offset + chunkSize);
      return Promise.resolve(jsonResponse({ receivedBytes: next, completed: next === size }));
    };

    const routes: Record<string, (url: URL, init?: RequestInit) => Promise<Response>> = {
      "POST /api/v1/saves/uploads": () => Promise.resolve(jsonResponse({
        id: uploadId, sizeBytes: size, receivedBytes: chunkSize, chunkSizeBytes: chunkSize,
        expiresAtMs: Date.now() + 60_000, completed: false,
      })),
      [`PUT /api/v1/saves/uploads/${uploadId}/chunks`]: (url) => handleChunk(Number(url.searchParams.get("offset"))),
      [`GET /api/v1/saves/uploads/${uploadId}`]: () => Promise.resolve(jsonResponse({
        id: uploadId, sizeBytes: size, receivedBytes: 3 * chunkSize, chunkSizeBytes: chunkSize,
        expiresAtMs: Date.now() + 60_000, completed: false,
      })),
      [`POST /api/v1/saves/uploads/${uploadId}/commit`]: (_url, init) => {
        expect(init?.body).toBeInstanceOf(FormData);
        expect((init?.body as FormData).get("screenshot")).toBeInstanceOf(File);
        return Promise.resolve(jsonResponse({ id: draft.id, version: 1 }));
      },
    };

    vi.stubGlobal("fetch", vi.fn<typeof fetch>((input, init) => {
      const { method, url } = parseRequest(input, init);
      const handler = routes[`${method} ${url.pathname}`];
      return handler ? handler(url, init) : Promise.reject(new Error(`unexpected ${method} ${url.pathname}`));
    }));

    const progressEvents: SaveUploadProgress[] = [];
    const promise = uploadWithRenewal(draft, (p) => progressEvents.push(p));
    await vi.runAllTimersAsync();
    const saved = await promise;

    expect(saved.version).toBe(1);
    expect(sentOffsets).toEqual([chunkSize, chunkSize, chunkSize, 3 * chunkSize, 4 * chunkSize]);
    expect(progressEvents[0]).toEqual({ uploadedBytes: chunkSize, totalBytes: size });
    expect(progressEvents.at(-1)).toEqual({ uploadedBytes: size, totalBytes: size });
    expect(formatSaveUploadProgress(progressEvents.at(-1) ?? null)).toContain("100%");
  });

  it("resumes completed staged chunks without re-uploading when commit hits CONTEXT_EXPIRED", async () => {
    const size = 5 * 1024 * 1024;
    const chunkSize = 1024 * 1024;
    const draft = sizedDraft(size);
    const uploadId = "22222222-2222-4222-8222-222222222222";
    let createCount = 0;
    let putCount = 0;
    let commitCount = 0;

    const routes: Record<string, (url: URL) => Promise<Response>> = {
      "POST /api/v1/saves/uploads": () => {
        createCount += 1;
        return Promise.resolve(jsonResponse({
          id: uploadId, sizeBytes: size, receivedBytes: createCount === 1 ? 0 : size,
          chunkSizeBytes: chunkSize, expiresAtMs: Date.now() + 60_000, completed: createCount > 1,
        }));
      },
      [`PUT /api/v1/saves/uploads/${uploadId}/chunks`]: (url) => {
        putCount += 1;
        const next = Math.min(size, Number(url.searchParams.get("offset")) + chunkSize);
        return Promise.resolve(jsonResponse({ receivedBytes: next, completed: next === size }));
      },
      [`POST /api/v1/saves/uploads/${uploadId}/commit`]: () => {
        commitCount += 1;
        if (commitCount === 1) {
          return Promise.resolve(jsonResponse({ code: "CONTEXT_EXPIRED", message: "expired" }, 409));
        }
        return Promise.resolve(jsonResponse({ id: draft.id, version: 1 }));
      },
      "POST /api/v1/runs": () => Promise.resolve(jsonResponse({ ...runFixture(), id: "renewed-run-id" })),
      "DELETE /api/v1/runs/renewed-run-id": () => Promise.resolve(new Response(null, { status: 204 })),
    };

    vi.stubGlobal("fetch", vi.fn<typeof fetch>((input, init) => {
      const { method, url } = parseRequest(input, init);
      const handler = routes[`${method} ${url.pathname}`];
      return handler ? handler(url) : Promise.reject(new Error(`unexpected ${method} ${url.pathname}`));
    }));

    const saved = await uploadWithRenewal(draft);
    expect(saved.version).toBe(1);
    expect(createCount).toBe(2);
    expect(putCount).toBe(5);
    expect(commitCount).toBe(2);
  });
});
