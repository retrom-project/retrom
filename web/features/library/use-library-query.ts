"use client";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import type { GameQuery } from "./api";

export type ListFilters = {
  q?: string;
  platformInstanceId?: string;
  platformId?: string;
  tagId?: string;
  folderId?: string;
  offset?: string;
  sort?: string;
  scanId?: string;
  all?: string;
};

export function readListFilters(params: URLSearchParams): ListFilters {
  const get = (key: string) => params.get(key) ?? undefined;
  return {
    q: get("q"),
    platformInstanceId: get("platformInstanceId"),
    platformId: get("platformId"),
    tagId: get("tagId"),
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
  tag: string;
  folder: string;
  sort: "title" | "recent";
  offset: number;
  all: boolean;
};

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
  useLayoutEffect(() => {
    valuesRef.current = values;
  }, [values]);

  const router = useRouter();
  const pathname = usePathname();
  const query = useMemo(() => gameQuery(values), [values]);

  const update = useCallback(
    (changes: Partial<FilterValues>, resetPage = true, options?: { push?: boolean }) => {
      const next: FilterValues = { ...valuesRef.current, ...changes };
      if (resetPage) {
        next.offset = 0;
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

function initialValues(initial: ListFilters): FilterValues {
  return {
    q: initial.q ?? "",
    directory: initial.platformInstanceId ?? "",
    platform: initial.platformId ?? "",
    tag: initial.tagId ?? "",
    folder: initial.folderId ?? "",
    sort: initial.sort === "recent" ? "recent" : "title",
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
    values.tag,
    values.folder,
    values.sort,
    values.offset,
    values.all,
    scanId ?? "",
  ]);
}

function buildUrl(pathname: string, next: FilterValues, scanId?: string): string {
  const params = new URLSearchParams();
  const address = {
    q: next.q,
    platformInstanceId: next.directory,
    platformId: next.platform,
    tagId: next.tag,
    folderId: next.folder,
    sort: next.sort !== "title" ? next.sort : "",
    offset: next.offset ? String(next.offset) : "",
    all: next.all ? "1" : "",
  };
  for (const [key, value] of Object.entries(address)) {
    if (value) {
      params.set(key, value);
    }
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
    tagId: values.tag || undefined,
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

export function isDirectoryLanding(kind: "library" | "favorites", phone: boolean, values: FilterValues) {
  return (
    kind === "library" &&
    phone &&
    !values.directory &&
    !values.platform &&
    !values.q &&
    !values.tag &&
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
      changes.tag ||
      changes.all ||
      (changes.sort && changes.sort !== "title") ||
      (changes.offset && changes.offset > 0),
  );
}
