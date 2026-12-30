import type { Schema } from "@/lib/api/types";

export type ControlGuideLookup = {
  coreId: string;
  targetId?: string;
  platformId?: string;
  platformName?: string;
  runtimeConfig?: Schema<"RuntimeConfig">;
};

export function resolveControlGuidePlatformId(
  catalog: Schema<"RuntimeCatalog"> | null | undefined,
  platformId?: string,
  platformName?: string,
): string | undefined {
  if (platformId) {
    return platformId;
  }
  if (!platformName || !catalog?.platforms) {
    return undefined;
  }
  return catalog.platforms.find((item) => item.name === platformName)?.id;
}

export function selectRuntimeBinding(
  bindings: readonly Schema<"RuntimeBinding">[],
  criteria: {
    coreId: string;
    targetId?: string;
    platformId?: string;
    contentKind?: string;
    engine?: string;
  },
  predicate: (item: Schema<"RuntimeBinding">) => boolean,
): Schema<"RuntimeBinding"> | undefined {
  const candidates = bindings.filter(
    (item) => item.coreId === criteria.coreId && predicate(item),
  );
  if (!candidates.length) {
    return undefined;
  }
  if (criteria.targetId) {
    const byTarget = candidates.find((item) => item.targetId === criteria.targetId);
    if (byTarget) {
      return byTarget;
    }
  }
  let narrowed = candidates;
  if (criteria.engine) {
    const byEngine = narrowed.filter((item) => item.engine === criteria.engine);
    if (byEngine.length) {
      narrowed = byEngine;
    }
  }
  if (criteria.contentKind) {
    const byKind = narrowed.filter((item) => item.contentKinds.includes(criteria.contentKind!));
    if (byKind.length) {
      narrowed = byKind;
    }
  }
  if (criteria.platformId) {
    const byPlatform = narrowed.filter((item) => item.platformIds.includes(criteria.platformId!));
    if (byPlatform.length) {
      narrowed = byPlatform;
    }
  }
  return narrowed[0];
}

export function resolveBindingVariant<T extends { byPlatform?: Record<string, V> }, V>(
  catalog: Schema<"RuntimeCatalog"> | null | undefined,
  lookup: ControlGuideLookup,
  pick: (binding: Schema<"RuntimeBinding">) => T | undefined,
): (T | V) | null {
  if (!catalog?.bindings?.length || !lookup.coreId) {
    return null;
  }
  const platformId = resolveControlGuidePlatformId(catalog, lookup.platformId, lookup.platformName);
  const binding = selectRuntimeBinding(
    catalog.bindings,
    {
      coreId: lookup.coreId,
      targetId: lookup.targetId,
      platformId,
      contentKind: lookup.runtimeConfig?.content.kind,
      engine: lookup.runtimeConfig?.content.engine,
    },
    (item) => Boolean(pick(item)),
  );
  const target = binding ? pick(binding) : undefined;
  if (!target) {
    return null;
  }
  if (platformId && target.byPlatform?.[platformId]) {
    return target.byPlatform[platformId];
  }
  return target;
}

export function resolveControlGuide(
  catalog: Schema<"RuntimeCatalog"> | null | undefined,
  lookup: ControlGuideLookup,
): Schema<"ControlGuideVariant"> | null {
  return resolveBindingVariant(catalog, lookup, (item) => item.controlGuide);
}

export function controlGuideDeviceLabels(
  guide: Schema<"ControlGuideVariant"> | null | undefined,
): string[] {
  if (!guide) {
    return [];
  }
  return guide.schemes.map((scheme) => scheme.label);
}

export function resolveRemoteKeyMap(
  catalog: Pick<Schema<"RuntimeCatalogSummary">, "bindings"> | null | undefined,
  lookup: Pick<ControlGuideLookup, "coreId" | "targetId">,
): Readonly<Record<string, number>> | undefined {
  if (!catalog?.bindings?.length) {
    return undefined;
  }
  if (lookup.targetId) {
    const byTarget = catalog.bindings.find(
      (item) => item.targetId === lookup.targetId && item.remoteKeyMap,
    );
    if (byTarget?.remoteKeyMap) {
      return byTarget.remoteKeyMap;
    }
  }
  if (lookup.coreId) {
    const byCore = catalog.bindings.find(
      (item) => item.coreId === lookup.coreId && item.remoteKeyMap,
    );
    if (byCore?.remoteKeyMap) {
      return byCore.remoteKeyMap;
    }
  }
  return undefined;
}
