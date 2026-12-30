import { api, result } from "@/lib/api/client";
import type { Schema } from "@/lib/api/types";
import {
  clearRuntimeCatalogCache,
  RUNTIME_CATALOG_CACHE_TTL_MS,
  runtimeCatalogCache,
} from "./runtime-catalog-cache";

export { clearRuntimeCatalogCache, RUNTIME_CATALOG_CACHE_TTL_MS };

export async function refreshRuntimeCatalog(
  signal?: AbortSignal,
): Promise<Schema<"RuntimeCatalog">> {
  const generation = runtimeCatalogCache.generation;
  const value = result(await api.GET("/api/v1/runtime/catalog", { signal }));
  if (runtimeCatalogCache.generation === generation) {
    runtimeCatalogCache.cached = { value, expiresAt: Date.now() + RUNTIME_CATALOG_CACHE_TTL_MS };
  }
  return value;
}

export async function loadRuntimeCatalog(): Promise<Schema<"RuntimeCatalog">> {
  if (runtimeCatalogCache.cached && Date.now() < runtimeCatalogCache.cached.expiresAt) {
    return runtimeCatalogCache.cached.value;
  }
  if (runtimeCatalogCache.inflight) {
    return runtimeCatalogCache.inflight;
  }
  const generation = runtimeCatalogCache.generation;
  const request = (async () => {
    const value = result(await api.GET("/api/v1/runtime/catalog"));
    if (runtimeCatalogCache.generation === generation) {
      runtimeCatalogCache.cached = { value, expiresAt: Date.now() + RUNTIME_CATALOG_CACHE_TTL_MS };
    }
    return value;
  })().finally(() => {
    if (runtimeCatalogCache.generation === generation) {
      runtimeCatalogCache.inflight = null;
    }
  });
  runtimeCatalogCache.inflight = request;
  return request;
}

export type RuntimeCatalogSummary = Schema<"RuntimeCatalogSummary">;

export async function loadRuntimeCatalogSummary(): Promise<RuntimeCatalogSummary> {
  if (runtimeCatalogCache.cached && Date.now() < runtimeCatalogCache.cached.expiresAt) {
    return runtimeCatalogCache.cached.value;
  }
  if (runtimeCatalogCache.summaryCached && Date.now() < runtimeCatalogCache.summaryCached.expiresAt) {
    return runtimeCatalogCache.summaryCached.value;
  }
  if (runtimeCatalogCache.summaryInflight) {
    return runtimeCatalogCache.summaryInflight;
  }
  const generation = runtimeCatalogCache.generation;
  const request = (async () => {
    const value = result(await api.GET("/api/v1/runtime/catalog/summary"));
    if (runtimeCatalogCache.generation === generation) {
      runtimeCatalogCache.summaryCached = { value, expiresAt: Date.now() + RUNTIME_CATALOG_CACHE_TTL_MS };
    }
    return value;
  })().finally(() => {
    if (runtimeCatalogCache.generation === generation) {
      runtimeCatalogCache.summaryInflight = null;
    }
  });
  runtimeCatalogCache.summaryInflight = request;
  return request;
}

export function resolveCoreDisplayName(
  catalog: Pick<RuntimeCatalogSummary, "cores"> | null | undefined,
  coreId: string,
): string {
  return catalog?.cores.find((core) => core.id === coreId)?.name ?? coreId;
}

export function resolvePlatformDisplayName(
  catalog: Pick<RuntimeCatalogSummary, "platforms"> | null | undefined,
  platformId: string,
): string {
  return catalog?.platforms.find((platform) => platform.id === platformId)?.name ?? platformId;
}
