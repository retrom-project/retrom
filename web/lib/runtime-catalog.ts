import { api, result } from "@/lib/api/client";
import type { Schema } from "@/lib/api/types";

export async function loadRuntimeCatalog() {
  return result(await api.GET("/api/v1/runtime/catalog"));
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
