import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  clearRuntimeCatalogCache,
  loadRuntimeCatalog,
  loadRuntimeCatalogSummary,
  RUNTIME_CATALOG_CACHE_TTL_MS,
} from "./runtime-catalog";

const sampleCatalog = {
  platforms: [{ id: "nes", name: "NES" }],
  cores: [],
  providers: [],
  bindings: [],
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
  clearRuntimeCatalogCache();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  clearRuntimeCatalogCache();
});

it("caches catalog responses within TTL and deduplicates concurrent requests", async () => {
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => Response.json(sampleCatalog));

  const [first, second] = await Promise.all([loadRuntimeCatalog(), loadRuntimeCatalog()]);
  expect(first).toEqual(sampleCatalog);
  expect(second).toEqual(sampleCatalog);
  expect(fetchSpy).toHaveBeenCalledTimes(1);

  const third = await loadRuntimeCatalog();
  expect(third).toEqual(sampleCatalog);
  expect(fetchSpy).toHaveBeenCalledTimes(1);

  vi.advanceTimersByTime(RUNTIME_CATALOG_CACHE_TTL_MS);
  await loadRuntimeCatalog();
  expect(fetchSpy).toHaveBeenCalledTimes(2);
});

it("does not cache failed requests and refetches after clearing the cache", async () => {
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      Response.json({ code: "SERVICE_UNAVAILABLE", message: "unavailable" }, { status: 503 }),
    )
    .mockImplementation(async () => Response.json(sampleCatalog));

  await expect(loadRuntimeCatalog()).rejects.toThrow("unavailable");
  expect(await loadRuntimeCatalog()).toEqual(sampleCatalog);
  expect(fetchSpy).toHaveBeenCalledTimes(2);

  clearRuntimeCatalogCache();
  await loadRuntimeCatalog();
  expect(fetchSpy).toHaveBeenCalledTimes(3);
});

it("loads /api/v1/runtime/catalog/summary with caching and reuses a warm full catalog without refetching", async () => {
  const summary = { platforms: sampleCatalog.platforms, cores: [], bindings: [] };
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      return Response.json(url.endsWith("/summary") ? summary : sampleCatalog);
    });

  const [first, second] = await Promise.all([loadRuntimeCatalogSummary(), loadRuntimeCatalogSummary()]);
  expect(first).toEqual(summary);
  expect(second).toEqual(summary);
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  expect(new URL((fetchSpy.mock.calls[0][0] as Request).url).pathname).toBe("/api/v1/runtime/catalog/summary");

  clearRuntimeCatalogCache();
  await loadRuntimeCatalog();
  expect(fetchSpy).toHaveBeenCalledTimes(2);
  expect(await loadRuntimeCatalogSummary()).toEqual(sampleCatalog);
  expect(fetchSpy).toHaveBeenCalledTimes(2);
});
