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

export function resolveCoreDisplayName(
  catalog: Schema<"RuntimeCatalog"> | null | undefined,
  coreId: string,
): string {
  return catalog?.cores.find((core) => core.id === coreId)?.name ?? coreId;
}

export function resolvePlatformDisplayName(
  catalog: Schema<"RuntimeCatalog"> | null | undefined,
  platformId: string,
): string {
  return catalog?.platforms.find((platform) => platform.id === platformId)?.name ?? platformId;
}
