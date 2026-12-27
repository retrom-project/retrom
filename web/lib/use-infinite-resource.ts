"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Resource } from "./use-resource";

export type PageRequest = { offset: number; limit: number; signal: AbortSignal };
type Page = { items: unknown[]; total: number; offset: number; limit: number };
type Loader<P> = (request: PageRequest) => Promise<P>;
type State<P> = {
  source: Loader<P>;
  data: P | null;
  error: string;
  loading: boolean;
  refreshing: boolean;
  loadingMore: boolean;
  moreError: string;
  hasMore: boolean;
};
export type InfiniteResource<P> = Resource<P> & {
  refreshing?: boolean;
  loadingMore: boolean;
  moreError: string;
  hasMore: boolean;
  loadMore: () => void;
};
const PAGE_SIZE = 24;

export type InfiniteRestoreTarget<P extends Page> =
  | { kind: "snapshot"; page: P }
  | { kind: "reload"; offset: number; count: number };

export type InfiniteResourceOptions<P extends Page> = {
  initialData?: P | null;
  onSuccess?: (data: P) => void;
};

export function useInfiniteResource<P extends Page>(
  loader: Loader<P>,
  itemKey: (item: P["items"][number]) => string,
  initialCount = PAGE_SIZE,
  initialRestore?: InfiniteRestoreTarget<P> | null,
  options?: InfiniteResourceOptions<P>,
): InfiniteResource<P> {
  const seedData = initialRestore ? null : (options?.initialData ?? null);
  const [state, setState] = useState<State<P>>(() =>
    initialRestore?.kind === "snapshot"
      ? snapshotState(loader, initialRestore.page)
      : seedData
        ? startState(loader, seedData)
        : initialState(loader),
  );
  const latestData = useRef<P | null>(
    initialRestore?.kind === "snapshot" ? initialRestore.page : seedData,
  );
  const onSuccessRef = useRef(options?.onSuccess);
  useLayoutEffect(() => {
    onSuccessRef.current = options?.onSuccess;
  }, [options?.onSuccess]);
  const restoreRef = useRef<{ loader: Loader<P>; target: InfiniteRestoreTarget<P> } | null>(
    initialRestore ? { loader, target: initialRestore } : null,
  );
  const actions = useRef({ more: () => {}, reload: () => {} });
  const loadMore = useCallback(() => actions.current.more(), []);
  const reload = useCallback(() => actions.current.reload(), []);
  useEffect(() => {
    let active = true;
    const restore = restoreRef.current;
    const matchingRestore = restore && restore.loader === loader ? restore.target : null;
    if (!matchingRestore) { restoreRef.current = null; }
    const hydrated = matchingRestore?.kind === "snapshot" ? matchingRestore.page : null;
    const targetCount =
      matchingRestore?.kind === "reload" ? Math.max(initialCount, matchingRestore.count) : initialCount;
    let current = hydrated ? snapshotState(loader, hydrated) : startState(loader, latestData.current);
    let nextOffset = hydrated ? hydrated.offset + hydrated.items.length : 0;
    let request: AbortController | null = null;
    let retryRefresh = false;
    function publish(changes: Partial<State<P>>) {
      current = { ...current, ...changes };
      if (active) { setState(current); }
    }
    async function read(refresh: boolean) {
      if (!canRead(active, refresh, !!request, current.hasMore)) { return; }
      request?.abort();
      const controller = new AbortController();
      request = controller;
      const replacingSource = refresh && current.refreshing;
      retryRefresh = refresh;
      publish(loadingPatch(replacingSource, !!current.data));
      try {
        const { data, offset, hasMore } = await readPages(loader, itemKey, controller.signal, {
          offset: refresh ? 0 : nextOffset,
          data: refresh ? null : current.data,
          target: nextTarget(refresh, replacingSource, targetCount, nextOffset),
          refresh,
        });
        if (controller.signal.aborted) { return; }
        nextOffset = offset;
        latestData.current = data;
        onSuccessRef.current?.(data);
        publish({ data, loading: false, refreshing: false, loadingMore: false, hasMore });
      } catch (failure) {
        if (controller.signal.aborted) { return; }
        const clearList = replacingSource || !current.data;
        if (clearList) { latestData.current = null; }
        publish(failurePatch(clearList, errorMessage(failure)));
      } finally {
        if (request === controller) { request = null; }
      }
    }
    actions.current = {
      more: () => void read(current.moreError ? retryRefresh : false),
      reload: () => void read(true),
    };
    if (hydrated) {
      latestData.current = hydrated;
      publish(current);
    } else {
      void read(true);
    }
    return () => { active = false; request?.abort(); };
  }, [loader, itemKey, initialCount]);
  const visible = state.source === loader ? state : startState(loader, state.data);
  return { ...visible, loadMore, reload };
}

async function readPages<P extends Page>(loader: Loader<P>, key: (item: P["items"][number]) => string,
  signal: AbortSignal, range: { data: P | null; offset: number; target: number; refresh: boolean }) {
  let { data, offset } = range;
  let hasMore: boolean;
  do {
    const page = await loader({ offset, limit: PAGE_SIZE, signal });
    signal.throwIfAborted();
    data = mergePage(data, page, key);
    offset = page.offset + page.items.length;
    hasMore = page.items.length > 0 && offset < page.total;
  } while (range.refresh && hasMore && offset < range.target);
  return { data, offset, hasMore };
}

function initialState<P>(source: Loader<P>): State<P> {
  return { source, data: null, error: "", loading: true, refreshing: false, loadingMore: false, moreError: "", hasMore: false };
}

function snapshotState<P extends Page>(source: Loader<P>, data: P): State<P> {
  const hasMore = data.items.length > 0 && data.offset + data.items.length < data.total;
  return { source, data, error: "", loading: false, refreshing: false, loadingMore: false, moreError: "", hasMore };
}

function startState<P>(source: Loader<P>, previous: P | null): State<P> {
  if (!previous) { return initialState(source); }
  return { source, data: previous, error: "", loading: false, refreshing: true, loadingMore: false, moreError: "", hasMore: false };
}

function nextTarget(refresh: boolean, replacingSource: boolean, initialCount: number, nextOffset: number): number {
  if (replacingSource) { return Math.max(PAGE_SIZE, initialCount); }
  return refresh ? Math.max(PAGE_SIZE, initialCount, nextOffset) : nextOffset + PAGE_SIZE;
}

function canRead(active: boolean, refresh: boolean, busy: boolean, hasMore: boolean): boolean {
  return active && (refresh || (!busy && hasMore));
}

function errorMessage(failure: unknown): string {
  return failure instanceof Error ? failure.message : "加载失败，请重试。";
}

function loadingPatch<P>(replacingSource: boolean, hasData: boolean): Partial<State<P>> {
  return { error: "", moreError: "", loadingMore: !replacingSource && hasData, loading: !hasData };
}

function failurePatch<P>(clearList: boolean, message: string): Partial<State<P>> {
  return clearList
    ? { data: null, loading: false, refreshing: false, loadingMore: false, error: message }
    : { loadingMore: false, moreError: message };
}

function mergePage<P extends Page>(previous: P | null, page: P, key: (item: P["items"][number]) => string): P {
  const items = new Map<string, P["items"][number]>();
  for (const item of previous?.items ?? []) { items.set(key(item), item); }
  for (const item of page.items) { items.set(key(item), item); }
  return { ...page, items: [...items.values()] };
}
