"use client";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import type { GameQuery, LibrarySort } from "./api";

export const MAX_TAG_FILTERS = 5;

export type LibrarySearchMode = "lexical" | "hybrid";

export type ListFilters = {
  q?: string;
  platformInstanceId?: string;
  platformId?: string;
  tagId?: string;
  tagIds?: string | string[];
  excludeTagIds?: string | string[];
  searchMode?: string;
  folderId?: string;
  offset?: string;
  sort?: string;
  scanId?: string;
  all?: string;
};

export function readListFilters(params: URLSearchParams): ListFilters {
  const get = (key: string) => params.get(key) ?? undefined;
  const tagIds = params.getAll("tagIds").filter(Boolean);
  const excludeTagIds = params.getAll("excludeTagIds").filter(Boolean);
  return {
    q: get("q"),
    platformInstanceId: get("platformInstanceId"),
    platformId: get("platformId"),
    tagId: get("tagId"),
    tagIds: tagIds.length > 0 ? tagIds : undefined,
    excludeTagIds: excludeTagIds.length > 0 ? excludeTagIds : undefined,
    searchMode: get("searchMode"),
    folderId: get("folderId"),
    offset: get("offset"),
    sort: get("sort"),
    scanId: get("scanId"),
    all: get("all"),
  };
}

export type FilterValues = {
  q: string;
  directory: string;
  platform: string;
  tagIds: string[];
  excludeTagIds: string[];
  searchMode: LibrarySearchMode;
  folder: string;
  sort: LibrarySort;
  offset: number;
  all: boolean;
};

export function normalizeTagIds(
  multi?: string | string[],
  legacySingle?: string,
): string[] {
  const raw: string[] = [];
  if (Array.isArray(multi)) {
    raw.push(...multi);
  } else if (typeof multi === "string") {
    raw.push(multi);
  }
  if (legacySingle) {
    raw.push(legacySingle);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    const trimmed = entry.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_TAG_FILTERS) {
      break;
    }
  }
  return out;
}

export function useLibraryQuery(initial: ListFilters) {
  const key = initialKey(initial);
  const [sync, setSync] = useState(() => ({
    trackedKey: key,
    committedKey: key,
    navRevision: 0,
    values: initialValues(initial),
  }));
  if (sync.trackedKey !== key) {
    if (key === sync.committedKey) {
      setSync({ ...sync, trackedKey: key });
    } else {
      setSync({
        trackedKey: key,
        committedKey: key,
        navRevision: sync.navRevision + 1,
        values: initialValues(initial),
      });
    }
  }
  const { values, navRevision } = sync;
  const valuesRef = useRef(values);
  const baseSortRef = useRef<"title" | "recent">(
    values.sort === "recent" ? "recent" : "title",
  );
  useLayoutEffect(() => {
    valuesRef.current = values;
    if (values.sort === "title" || values.sort === "recent") {
      baseSortRef.current = values.sort;
    }
  }, [values]);

  const router = useRouter();
  const pathname = usePathname();
  const query = useMemo(() => gameQuery(values), [values]);

  const update = useCallback(
    (
      changes: Partial<FilterValues>,
      resetPage = true,
      options?: { push?: boolean },
    ) => {
      const prev = valuesRef.current;
      const next = applyFilterChanges(prev, changes, baseSortRef.current, resetPage);
      if (changes.sort === "title" || changes.sort === "recent") {
        baseSortRef.current = changes.sort;
      }
      valuesRef.current = next;
      const nextKey = valuesKey(next, initial.scanId);
      setSync((current) => ({ ...current, committedKey: nextKey, values: next }));
      const url = buildUrl(pathname, next, initial.scanId);
      if (options?.push && typeof router.push === "function") {
        router.push(url, { scroll: false });
      } else {
        router.replace(url, { scroll: false });
      }
    },
    [pathname, initial.scanId, router],
  );

  /** Updates URL offset silently without triggering an RSC reload or resetting loaders. */
  const replaceOffset = useCallback(
    (offset: number) => {
      const next: FilterValues = { ...valuesRef.current, offset };
      valuesRef.current = next;
      const nextKey = valuesKey(next, initial.scanId);
      setSync((current) => ({ ...current, committedKey: nextKey, values: next }));
      const url = buildUrl(pathname, next, initial.scanId);
      window.history.replaceState(window.history.state, "", url);
    },
    [pathname, initial.scanId],
  );

  const currentHref = useCallback(
    (offsetOverride?: number) =>
      buildUrl(
        pathname,
        offsetOverride === undefined ? values : { ...values, offset: offsetOverride },
        initial.scanId,
      ),
    [pathname, values, initial.scanId],
  );

  return { values, query, update, replaceOffset, currentHref, navRevision };
}

function applyFilterChanges(
  prev: FilterValues,
  changes: Partial<FilterValues>,
  baseSort: "title" | "recent",
  resetPage: boolean,
): FilterValues {
  const next: FilterValues = {
    ...prev,
    ...changes,
    tagIds: changes.tagIds !== undefined ? normalizeTagIds(changes.tagIds) : prev.tagIds,
    excludeTagIds:
      changes.excludeTagIds !== undefined
        ? normalizeTagIds(changes.excludeTagIds)
        : prev.excludeTagIds,
  };
  const prevHasQuery = prev.q.trim().length > 0;
  const nextHasQuery = next.q.trim().length > 0;
  if (!nextHasQuery) {
    next.searchMode = "lexical";
    if (next.sort === "relevance") {
      next.sort = baseSort;
    }
  } else {
    if (!prevHasQuery && changes.sort === undefined) {
      next.sort = "relevance";
    }
    if (changes.q !== undefined && changes.q !== prev.q && changes.searchMode === undefined) {
      next.searchMode = "lexical";
    }
  }
  if (resetPage) {
    next.offset = 0;
  }
  return next;
}

function resolveInitialSort(rawSort: string | undefined, hasQuery: boolean): LibrarySort {
  if (rawSort === "title" || rawSort === "recent") {
    return rawSort;
  }
  if (rawSort === "relevance") {
    return hasQuery ? "relevance" : "title";
  }
  return hasQuery ? "relevance" : "title";
}

function initialValues(initial: ListFilters): FilterValues {
  const q = initial.q ?? "";
  const hasQuery = q.trim().length > 0;
  return {
    q,
    directory: initial.platformInstanceId ?? "",
    platform: initial.platformId ?? "",
    tagIds: normalizeTagIds(initial.tagIds, initial.tagId),
    excludeTagIds: normalizeTagIds(initial.excludeTagIds),
    searchMode: hasQuery && initial.searchMode === "hybrid" ? "hybrid" : "lexical",
    folder: initial.folderId ?? "",
    sort: resolveInitialSort(initial.sort, hasQuery),
    offset: Math.max(0, Number(initial.offset) || 0),
    all: initial.all === "1" || initial.all === "true",
  };
}

function initialKey(initial: ListFilters): string {
  return valuesKey(initialValues(initial), initial.scanId);
}

function valuesKey(values: FilterValues, scanId?: string): string {
  return JSON.stringify([
    values.q,
    values.directory,
    values.platform,
    values.tagIds,
    values.excludeTagIds,
    values.searchMode,
    values.folder,
    values.sort,
    values.offset,
    values.all,
    scanId ?? "",
  ]);
}

function buildUrl(pathname: string, next: FilterValues, scanId?: string): string {
  const params = new URLSearchParams();
  const hasQuery = next.q.trim().length > 0;
  const defaultSort: LibrarySort = hasQuery ? "relevance" : "title";
  const singleParams: Array<[string, string]> = [
    ["q", next.q],
    ["platformInstanceId", next.directory],
    ["platformId", next.platform],
    ["folderId", next.folder],
    ["searchMode", hasQuery && next.searchMode === "hybrid" ? "hybrid" : ""],
    ["sort", next.sort !== defaultSort ? next.sort : ""],
    ["offset", next.offset ? String(next.offset) : ""],
    ["all", next.all ? "1" : ""],
  ];
  for (const [key, value] of singleParams) {
    if (value) {
      params.set(key, value);
    }
  }
  for (const id of next.tagIds) {
    params.append("tagIds", id);
  }
  for (const id of next.excludeTagIds) {
    params.append("excludeTagIds", id);
  }
  if (pathname === "/admin/reviews" && scanId) {
    params.set("scanId", scanId);
  }
  const search = params.toString();
  return search ? `${pathname}?${search}` : pathname;
}

function gameQuery(values: FilterValues): GameQuery {
  return {
    q: values.q,
    platformInstanceId: values.directory || undefined,
    platformId: values.platform || undefined,
    tagIds: values.tagIds.length > 0 ? values.tagIds : undefined,
    excludeTagIds: values.excludeTagIds.length > 0 ? values.excludeTagIds : undefined,
    searchMode: values.q.trim() ? values.searchMode : undefined,
    folderId:
      values.folder && values.folder !== "unclassified"
        ? values.folder
        : undefined,
    unclassified: values.folder === "unclassified" || undefined,
    offset: values.offset,
    limit: 24,
    sort: values.sort,
  };
}

export function isDirectoryLanding(
  kind: "library" | "favorites",
  phone: boolean,
  values: FilterValues,
) {
  return (
    kind === "library" &&
    phone &&
    !values.directory &&
    !values.platform &&
    !values.q &&
    values.tagIds.length === 0 &&
    values.excludeTagIds.length === 0 &&
    !values.all &&
    values.sort === "title" &&
    values.offset === 0
  );
}

export function leavesDirectoryLanding(changes: Partial<FilterValues>) {
  return Boolean(
    changes.directory ||
      changes.platform ||
      changes.q ||
      (changes.tagIds && changes.tagIds.length > 0) ||
      (changes.excludeTagIds && changes.excludeTagIds.length > 0) ||
      changes.all ||
      (changes.sort && changes.sort !== "title") ||
      (changes.offset && changes.offset > 0),
  );
}
