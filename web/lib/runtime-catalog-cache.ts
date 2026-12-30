import type { Schema } from "@/lib/api/types";

export const RUNTIME_CATALOG_CACHE_TTL_MS = 5 * 60 * 1000;

export type RuntimeCatalogCacheState = {
  cached: { value: Schema<"RuntimeCatalog">; expiresAt: number } | null;
  inflight: Promise<Schema<"RuntimeCatalog">> | null;
  summaryCached: { value: Schema<"RuntimeCatalogSummary">; expiresAt: number } | null;
  summaryInflight: Promise<Schema<"RuntimeCatalogSummary">> | null;
  generation: number;
};

export const runtimeCatalogCache: RuntimeCatalogCacheState = {
  cached: null,
  inflight: null,
  summaryCached: null,
  summaryInflight: null,
  generation: 0,
};

export function clearRuntimeCatalogCache() {
  runtimeCatalogCache.generation += 1;
  runtimeCatalogCache.cached = null;
  runtimeCatalogCache.inflight = null;
  runtimeCatalogCache.summaryCached = null;
  runtimeCatalogCache.summaryInflight = null;
}
