"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, result } from "@/lib/api/client";
import { resolveEffectiveBindings, toRuntimeInputMapping } from "./merge";
import { resolveEffectiveTouchControls } from "./touch-controls";
import type {
  EffectiveInputProfiles,
  InputProfileBindings,
  InputProfilePart,
  InputProfileScope,
  InputSchemaVariant,
  PatchUserInputProfileExtInfoRequest,
  ResolvedInputBindings,
  ResolvedTouchControls,
  RuntimeInputMappingV1,
  UserInputProfile,
} from "./types";

export async function listInputProfiles(scope?: InputProfileScope): Promise<UserInputProfile[]> {
  const data = result(
    await api.GET("/api/v1/input-profiles", {
      params: { query: scope ? { scope } : {} },
    }),
  );
  return data.items;
}

export async function fetchEffectiveInputProfiles(
  coreId: string,
  gameId?: string,
): Promise<EffectiveInputProfiles> {
  if (!coreId) {
    return {};
  }
  return result(
    await api.GET("/api/v1/input-profiles/effective", {
      params: { query: { coreId, ...(gameId ? { gameId } : {}) } },
    }),
  );
}

export async function upsertInputProfile(
  scope: InputProfileScope,
  scopeKey: string,
  bindings: InputProfileBindings,
  expectedVersion?: number,
): Promise<UserInputProfile> {
  return result(
    await api.PUT("/api/v1/input-profiles/{scope}/{scopeKey}", {
      params: { path: { scope, scopeKey } },
      body: {
        bindings,
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      },
    }),
  );
}

export async function patchInputProfileExtInfo(
  scope: InputProfileScope,
  scopeKey: string,
  patch: PatchUserInputProfileExtInfoRequest,
): Promise<UserInputProfile> {
  return result(
    await api.PATCH("/api/v1/input-profiles/{scope}/{scopeKey}/ext-info", {
      params: { path: { scope, scopeKey } },
      body: patch,
    }),
  );
}

export async function deleteInputProfile(
  scope: InputProfileScope,
  scopeKey: string,
  part?: InputProfilePart,
): Promise<void> {
  const response = await api.DELETE("/api/v1/input-profiles/{scope}/{scopeKey}", {
    params: { path: { scope, scopeKey }, query: part ? { part } : {} },
  });
  if (response.error) {
    throw new Error(response.error.message || "删除按键方案失败。");
  }
}

export function useEffectiveInputProfile({
  coreId,
  gameId,
  schema,
  enabled = true,
}: {
  coreId: string;
  gameId?: string;
  schema: InputSchemaVariant | null;
  enabled?: boolean;
}) {
  const requestKey = enabled && coreId ? `${coreId}:${gameId ?? ""}` : "";
  const [loaded, setLoaded] = useState<{ key: string; data: EffectiveInputProfiles | null }>({
    key: "",
    data: null,
  });

  const reload = useCallback(async () => {
    if (!requestKey) {
      return null;
    }
    try {
      const next = await fetchEffectiveInputProfiles(coreId, gameId);
      setLoaded({ key: requestKey, data: next });
      return next;
    } catch {
      setLoaded({ key: requestKey, data: null });
      return null;
    }
  }, [requestKey, coreId, gameId]);

  useEffect(() => {
    if (!requestKey) { return; }
    let cancelled = false;
    void fetchEffectiveInputProfiles(coreId, gameId)
      .then((next) => { if (!cancelled) { setLoaded({ key: requestKey, data: next }); } })
      .catch(() => { if (!cancelled) { setLoaded({ key: requestKey, data: null }); } });
    return () => { cancelled = true; };
  }, [requestKey, coreId, gameId]);

  const effective = requestKey && loaded.key === requestKey ? loaded.data : null;
  const loading = Boolean(requestKey && loaded.key !== requestKey);

  const setEffective = useCallback(
    (next: EffectiveInputProfiles | null) => {
      setLoaded({ key: requestKey, data: next });
    },
    [requestKey],
  );

  const resolved: ResolvedInputBindings | null = useMemo(() => {
    if (!schema) { return null; }
    return resolveEffectiveBindings(schema, effective, "game");
  }, [schema, effective]);

  const runtimeMapping: RuntimeInputMappingV1 | null = useMemo(() => {
    if (!schema || !resolved) { return null; }
    return toRuntimeInputMapping(resolved, schema);
  }, [schema, resolved]);

  const touchControls: ResolvedTouchControls = useMemo(
    () => resolveEffectiveTouchControls(effective),
    [effective],
  );

  return {
    effective,
    setEffective,
    resolved,
    runtimeMapping,
    touchControls,
    loading,
    reload,
  };
}
