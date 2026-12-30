import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { LaunchEnvelopeV1 } from "./contract";
import * as dispatcher from "./provider-dispatcher";

function fixture() {
  const envelope = JSON.parse(readFileSync(resolve(process.cwd(), "../api/runtime-provider/v1/fixtures/valid/single-minimal.json"), "utf8")) as LaunchEnvelopeV1;
  const provider = {
    providerId: envelope.runtime.providerId,
    providerVersion: envelope.runtime.providerVersion,
    providerApiVersion: 1,
    createRuntime: vi.fn(),
    inspectContentCache: vi.fn(),
    clearContentCache: vi.fn(),
    reclaimContentCache: vi.fn().mockResolvedValue({ reclaimedBytes: 123456, removedObjects: 1 }),
  };
  const importer = vi.fn().mockResolvedValue(provider);
  const environment = {
    createModuleUrl: vi.fn().mockReturnValue("blob:verified-provider"),
    revokeModuleUrl: vi.fn(),
    crossOriginIsolated: false,
    sha256: vi.fn().mockResolvedValue(envelope.runtime.moduleSha256),
    fetcher: vi.fn().mockImplementation(async () => new Response("verified module bytes", { headers: { "content-type": "text/javascript; charset=utf-8" } })),
  };
  return { envelope, provider, importer, environment };
}

describe("verified Provider content-cache recovery", () => {
  it("loads an installed module reference without fabricating a game launch", async () => {
    const f = fixture();
    const {providerId, providerVersion, providerApiVersion, bundleSha256, moduleSha256, moduleUrl, runtimeBaseUrl} = f.envelope.runtime;
    const reference = {providerId, providerVersion, providerApiVersion, bundleSha256, moduleSha256, moduleUrl, runtimeBaseUrl};
    await expect(dispatcher.loadInstalledProviderModule(reference, new AbortController().signal, f.importer, f.environment)).resolves.toBe(f.provider);
    expect(f.provider.createRuntime).not.toHaveBeenCalled();
    reference.moduleUrl = "https://untrusted.test/client.mjs";
    f.environment.fetcher.mockClear();
    await expect(dispatcher.loadInstalledProviderModule(reference, new AbortController().signal, f.importer, f.environment)).rejects.toThrow();
    expect(f.environment.fetcher).not.toHaveBeenCalled();
  });

  it("recovers without a PlayerRuntime, iframe, threads or Wasm after a final snapshot", async () => {
    const f = fixture();
    f.envelope.runtime.capabilities.requiresThreads = true;
    const request = { targetBytes: 32 * 1024 * 1024 };
    expect(typeof dispatcher.reclaimProviderContentCache).toBe("function");
    await expect(dispatcher.reclaimProviderContentCache(f.envelope, request, f.importer, f.environment)).resolves.toEqual({ reclaimedBytes: 123456, removedObjects: 1 });
    expect(f.provider.createRuntime).not.toHaveBeenCalled();
    expect(f.provider.reclaimContentCache).toHaveBeenCalledWith(expect.objectContaining(request));
    const signal = f.provider.reclaimContentCache.mock.calls[0][0].signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(f.environment.fetcher).toHaveBeenCalledWith(f.envelope.runtime.moduleUrl, expect.objectContaining({ credentials: "same-origin", redirect: "error", signal }));
    expect(f.environment.revokeModuleUrl).toHaveBeenCalledWith("blob:verified-provider");
  });

  it("never executes cache deletion from bytes with an invalid digest", async () => {
    const f = fixture();
    f.environment.sha256.mockResolvedValue("f".repeat(64));
    await expect(dispatcher.reclaimProviderContentCache(f.envelope, { targetBytes: 1 }, f.importer, f.environment)).rejects.toThrow("PLAYER_PROVIDER_MODULE_DIGEST_INVALID");
    expect(f.importer).not.toHaveBeenCalled();
    expect(f.provider.reclaimContentCache).not.toHaveBeenCalled();
  });

  it.each(["identity", "method", "extra-export"])("rejects an invalid closed module before recovery: %s", async (invalid) => {
    const f = fixture();
    if (invalid === "identity") { f.provider.providerId = "other-provider"; }
    if (invalid === "method") { Reflect.deleteProperty(f.provider, "reclaimContentCache"); }
    if (invalid === "extra-export") { Reflect.set(f.provider, "clearOrigin", vi.fn()); }
    await expect(dispatcher.reclaimProviderContentCache(f.envelope, { targetBytes: 1 }, f.importer, f.environment)).rejects.toThrow("PLAYER_PROVIDER_MODULE_INVALID");
    expect(f.provider.createRuntime).not.toHaveBeenCalled();
    if (invalid !== "method") { expect(f.provider.reclaimContentCache).not.toHaveBeenCalled(); }
  });

  it("preserves a cache recovery failure for the save's original cause chain", async () => {
    const f = fixture();
    const failure = new DOMException("Cache deletion denied", "SecurityError");
    f.provider.reclaimContentCache.mockRejectedValue(failure);
    await expect(dispatcher.reclaimProviderContentCache(f.envelope, { targetBytes: 1 }, f.importer, f.environment)).rejects.toBe(failure);
  });

  it("honors cancellation before touching module or cache storage", async () => {
    const f = fixture();
    const controller = new AbortController();
    const failure = new DOMException("Owner cancelled", "AbortError");
    controller.abort(failure);
    await expect(dispatcher.reclaimProviderContentCache(f.envelope, { targetBytes: 1, signal: controller.signal }, f.importer, f.environment)).rejects.toBe(failure);
    expect(f.environment.fetcher).not.toHaveBeenCalled();
    expect(f.provider.reclaimContentCache).not.toHaveBeenCalled();
  });

  it("requires setRenderResolution and matching renderResolutions when declared", async () => {
    const f = fixture();
    f.envelope.runtime.capabilities.renderResolutions = ["1080p", "720p", "auto", "native"];
    const baseRuntime = {
      mount: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      checkpoint: vi.fn(),
      screenshot: vi.fn(),
      exit: vi.fn(),
      getState: () => "CREATED",
      getCapabilities: () => ({ ...f.envelope.runtime.capabilities }),
      getCheckpointAvailability: vi.fn(),
      getInputCapabilities: vi.fn(),
      getCanvas: vi.fn(),
      getFrameCount: vi.fn(),
      setVolume: vi.fn(),
      setVideoMode: vi.fn(),
      openNativeSettings: vi.fn(),
      closeNativeSettings: vi.fn(),
      setInputFilter: vi.fn(),
      setHostShortcutPolicy: vi.fn(),
      subscribe: vi.fn(),
    };
    const host = {
      signal: new AbortController().signal,
      mountFrame: vi.fn(),
      loadRestore: vi.fn(),
      reportDiagnostic: vi.fn(),
    };
    f.provider.createRuntime.mockResolvedValueOnce(baseRuntime);
    await expect(dispatcher.loadProviderRuntime(f.envelope, host, f.importer, f.environment))
      .rejects.toThrow("PLAYER_PROVIDER_MODULE_INVALID");

    const mismatchedRuntime = {
      ...baseRuntime,
      setRenderResolution: vi.fn(),
      getCapabilities: () => ({ ...f.envelope.runtime.capabilities, renderResolutions: ["720p", "auto"] }),
    };
    f.provider.createRuntime.mockResolvedValueOnce(mismatchedRuntime);
    await expect(dispatcher.loadProviderRuntime(f.envelope, host, f.importer, f.environment))
      .rejects.toThrow("PLAYER_PROVIDER_MODULE_INVALID");

    const validRuntime = { ...baseRuntime, setRenderResolution: vi.fn() };
    f.provider.createRuntime.mockResolvedValueOnce(validRuntime);
    await expect(dispatcher.loadProviderRuntime(f.envelope, host, f.importer, f.environment))
      .resolves.toBe(validRuntime);
  });

  it.each(["br", "gzip"])("accepts HTTP %s encoded modules when wire Content-Length is smaller than decoded bytes and digest matches", async (encoding) => {
    const f = fixture();
    const {providerId, providerVersion, providerApiVersion, bundleSha256, moduleSha256, moduleUrl, runtimeBaseUrl} = f.envelope.runtime;
    const reference = {providerId, providerVersion, providerApiVersion, bundleSha256, moduleSha256, moduleUrl, runtimeBaseUrl};
    f.environment.fetcher.mockResolvedValueOnce(new Response("verified module bytes", {
      headers: {
        "content-type": "text/javascript; charset=utf-8",
        "content-encoding": encoding,
        "content-length": "8",
      },
    }));
    await expect(dispatcher.loadInstalledProviderModule(reference, new AbortController().signal, f.importer, f.environment))
      .resolves.toBe(f.provider);
    expect(f.environment.sha256).toHaveBeenCalledOnce();
  });

  it("still rejects mismatched Content-Length on uncompressed responses and unsupported Content-Encoding", async () => {
    const f = fixture();
    const {providerId, providerVersion, providerApiVersion, bundleSha256, moduleSha256, moduleUrl, runtimeBaseUrl} = f.envelope.runtime;
    const reference = {providerId, providerVersion, providerApiVersion, bundleSha256, moduleSha256, moduleUrl, runtimeBaseUrl};
    f.environment.fetcher.mockResolvedValueOnce(new Response("verified module bytes", {
      headers: {
        "content-type": "text/javascript; charset=utf-8",
        "content-length": "8",
      },
    }));
    await expect(dispatcher.loadInstalledProviderModule(reference, new AbortController().signal, f.importer, f.environment))
      .rejects.toThrow("PLAYER_PROVIDER_MODULE_INVALID");

    f.environment.fetcher.mockResolvedValueOnce(new Response("verified module bytes", {
      headers: {
        "content-type": "text/javascript; charset=utf-8",
        "content-encoding": "deflate",
        "content-length": "8",
      },
    }));
    await expect(dispatcher.loadInstalledProviderModule(reference, new AbortController().signal, f.importer, f.environment))
      .rejects.toThrow("PLAYER_PROVIDER_MODULE_INVALID");
  });

  it("rewrites verified relative ./chunks/*.mjs specifiers to absolute URLs before blob import", async () => {
    const f = fixture();
    const {providerId, providerVersion, providerApiVersion, bundleSha256, moduleSha256, moduleUrl, runtimeBaseUrl} = f.envelope.runtime;
    const reference = {providerId, providerVersion, providerApiVersion, bundleSha256, moduleSha256, moduleUrl, runtimeBaseUrl};
    const splitModule = [
      'import{a}from"./chunks/chunk-ABC123.mjs";',
      'import"./chunks/chunk-SIDE.mjs";',
      'export const load=()=>import("./chunks/adapter-WASM4.mjs");',
      'const ignored="./chunks/../escape.mjs";',
    ].join("\n");
    let capturedBlob: Blob | null = null;
    f.environment.fetcher.mockResolvedValueOnce(new Response(splitModule, {
      headers: { "content-type": "text/javascript; charset=utf-8" },
    }));
    f.environment.createModuleUrl.mockImplementation((blob: Blob) => {
      capturedBlob = blob;
      return "blob:split-provider";
    });
    await expect(dispatcher.loadInstalledProviderModule(reference, new AbortController().signal, f.importer, f.environment))
      .resolves.toBe(f.provider);
    expect(f.environment.sha256).toHaveBeenCalledOnce();
    const rewritten = await capturedBlob!.text();
    const expectedBase = new URL(moduleUrl, globalThis.location.href);
    expect(rewritten).toContain(`from"${new URL("./chunks/chunk-ABC123.mjs", expectedBase).href}"`);
    expect(rewritten).toContain(`import"${new URL("./chunks/chunk-SIDE.mjs", expectedBase).href}"`);
    expect(rewritten).toContain(`import("${new URL("./chunks/adapter-WASM4.mjs", expectedBase).href}")`);
    expect(rewritten).toContain('const ignored="./chunks/../escape.mjs";');
  });

  it("retries transient 503/network module fetch errors, classifies persistent outage as UNAVAILABLE, and fails fast on 404", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      const {providerId, providerVersion, providerApiVersion, bundleSha256, moduleSha256, moduleUrl, runtimeBaseUrl} = f.envelope.runtime;
      const reference = {providerId, providerVersion, providerApiVersion, bundleSha256, moduleSha256, moduleUrl, runtimeBaseUrl};
      f.environment.fetcher
        .mockRejectedValueOnce(new TypeError("network down"))
        .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
        .mockResolvedValueOnce(new Response("verified module bytes", { headers: { "content-type": "text/javascript; charset=utf-8" } }));
      const recovered = dispatcher.loadInstalledProviderModule(reference, new AbortController().signal, f.importer, f.environment);
      await vi.runAllTimersAsync();
      await expect(recovered).resolves.toBe(f.provider);
      expect(f.environment.fetcher).toHaveBeenCalledTimes(3);

      f.environment.fetcher.mockReset();
      f.environment.fetcher.mockResolvedValue(new Response("unavailable", { status: 503 }));
      const persistent = dispatcher.loadInstalledProviderModule(reference, new AbortController().signal, f.importer, f.environment);
      const persistentOutcome = expect(persistent).rejects.toThrow("PLAYER_PROVIDER_MODULE_UNAVAILABLE");
      await vi.runAllTimersAsync();
      await persistentOutcome;
      expect(f.environment.fetcher).toHaveBeenCalledTimes(3);

      f.environment.fetcher.mockReset();
      f.environment.fetcher.mockResolvedValueOnce(new Response("missing", { status: 404 }));
      await expect(dispatcher.loadInstalledProviderModule(reference, new AbortController().signal, f.importer, f.environment))
        .rejects.toThrow("PLAYER_PROVIDER_MODULE_INVALID");
      expect(f.environment.fetcher).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
