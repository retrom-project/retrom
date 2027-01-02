import { api, result } from "@/lib/api/client";
import type { Schema } from "@/lib/api/types";

export type AdminSearchStatus = Schema<"AdminSearchStatus">;
export type EmbeddingConfigView = Schema<"EmbeddingConfigView">;
export type EmbeddingProviderConfigInput = Schema<"EmbeddingProviderConfigInput">;
export type EmbeddingControlInput = Schema<"EmbeddingControlInput">;
export type EmbeddingTestRequest = Schema<"EmbeddingTestRequest">;
export type EmbeddingTestResponse = Schema<"EmbeddingTestResponse">;
export type EmbeddingReindexRequest = Schema<"EmbeddingReindexRequest">;
export type EmbeddingFailureItem = Schema<"EmbeddingFailureItem">;
export type SearchDebugRequest = Schema<"SearchDebugRequest">;
export type SearchDebugResponse = Schema<"SearchDebugResponse">;
export type SearchDebugHit = Schema<"SearchDebugHit">;

export async function loadAdminSearchStatus(
  signal?: AbortSignal,
): Promise<AdminSearchStatus> {
  return result(await api.GET("/api/v1/admin/search/status", { signal }));
}

export async function testSearchEmbeddingConfig(
  body: EmbeddingTestRequest,
): Promise<EmbeddingTestResponse> {
  return result(await api.POST("/api/v1/admin/search/embedding/test", { body }));
}

export async function saveSearchEmbeddingConfig(
  body: EmbeddingProviderConfigInput,
): Promise<AdminSearchStatus> {
  return result(await api.PUT("/api/v1/admin/search/embedding/config", { body }));
}

export async function deleteSearchEmbeddingConfig(): Promise<AdminSearchStatus> {
  return result(await api.DELETE("/api/v1/admin/search/embedding/config"));
}

export async function updateSearchEmbeddingControl(
  body: EmbeddingControlInput,
): Promise<AdminSearchStatus> {
  return result(await api.PATCH("/api/v1/admin/search/embedding/control", { body }));
}

export async function reindexSearchEmbeddings(
  body?: EmbeddingReindexRequest,
): Promise<AdminSearchStatus> {
  return result(
    await api.POST("/api/v1/admin/search/embedding/reindex", body ? { body } : {}),
  );
}

export async function purgeSearchEmbeddings(): Promise<AdminSearchStatus> {
  return result(await api.POST("/api/v1/admin/search/embedding/purge"));
}

export async function debugSearch(
  body: SearchDebugRequest,
): Promise<SearchDebugResponse> {
  return result(await api.POST("/api/v1/admin/search/debug", { body }));
}
