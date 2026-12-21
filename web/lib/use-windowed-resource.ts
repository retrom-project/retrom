"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { InfiniteResource, PageRequest } from "./use-infinite-resource";

const PAGE_SIZE = 24;

export type WindowedPage<T = unknown> = {
  items: T[];
  total: number;
  offset: number;
  limit: number;
};

type WindowLoader<P extends WindowedPage> = (request: PageRequest) => Promise<P>;

type WindowState<P extends WindowedPage> = {
  source: WindowLoader<P>;
  data: P | null;
  error: string;
  loading: boolean;
  loadingMore: boolean;
  moreError: string;
  loadingBefore: boolean;
};

export type WindowRestoreTarget<P extends WindowedPage> =
  | { kind: "snapshot"; page: P }
  | { kind: "reload"; offset: number; count: number };

/**
 * A contiguous window of a long list that can start anywhere. Jumping to a far letter opens a new
 * window at that offset instead of reading every page before it; moving up loads earlier pages.
 */
export type WindowedResource<P extends WindowedPage> = InfiniteResource<P> & {
  /** List offset of the first loaded item. */
  base: number;
  hasBefore: boolean;
  loadingBefore: boolean;
  /** Prepends the previous page and resolves with the number of items added. */
  loadBefore: () => Promise<number>;
  /** Resolves with the window index of a list offset, opening a new window when it is not loaded. */
  moveTo: (offset: number) => Promise<number | null>;
};

export function useWindowedResource<P extends WindowedPage>(
  loader: WindowLoader<P>,
  itemKey: (item: P["items"][number]) => string,
  startOffset = 0,
  enabled = true,
  resetKey = 0,
  initialRestore?: WindowRestoreTarget<P> | null,
): WindowedResource<P> {
  const [state, setState] = useState<WindowState<P>>(() =>
    enabled && initialRestore?.kind === "snapshot"
      ? { ...initialState(loader, false), data: initialRestore.page }
      : initialState(loader, enabled),
  );
  const current = useRef(state);
  const request = useRef<AbortController | null>(null);
  const keyRef = useRef(itemKey);
  const start = useRef(startOffset);
  const restoreRef = useRef<{ loader: WindowLoader<P>; target: WindowRestoreTarget<P> } | null>(
    enabled && initialRestore ? { loader, target: initialRestore } : null,
  );
  useLayoutEffect(() => {
    keyRef.current = itemKey;
    start.current = startOffset;
  }, [itemKey, startOffset]);

  const publish = useCallback((changes: Partial<WindowState<P>>) => {
    current.current = { ...current.current, ...changes };
    setState(current.current);
  }, []);

  const read = useCallback(async (offset: number, limit: number) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const page = await loader({ offset, limit, signal: controller.signal });
      controller.signal.throwIfAborted();
      return page;
    } finally {
      if (request.current === controller) {
        request.current = null;
      }
    }
  }, [loader]);

  const open = useCallback(async (offset: number): Promise<boolean> => {
    publish({
      source: loader,
      loading: !current.current.data,
      loadingMore: !!current.current.data,
      error: "",
      moreError: "",
    });
    try {
      let page = await read(offset, PAGE_SIZE);
      if (!page.items.length && offset > 0 && page.total > 0) {
        page = await read(Math.max(0, page.total - PAGE_SIZE), PAGE_SIZE);
      }
      publish({ data: page, loading: false, loadingMore: false });
      return true;
    } catch (failure) {
      if (isAbortError(failure)) {
        return false;
      }
      const message = errorMessage(failure);
      publish(current.current.data ? { loadingMore: false, moreError: message } : { loading: false, error: message });
      return false;
    }
  }, [loader, publish, read]);

  useEffect(() => {
    const restore = restoreRef.current;
    if (enabled && resetKey === 0 && restore && restore.loader === loader) {
      if (restore.target.kind === "snapshot") {
        current.current = { ...initialState(loader, false), data: restore.target.page };
        setState(current.current);
        return () => request.current?.abort();
      }
      current.current = initialState(loader, true);
      setState(current.current);
      const { offset, count } = restore.target;
      void reloadWindow(read, keyRef.current, offset, count).then(
        (page) => publish({ data: page, loading: false, loadingMore: false }),
        (failure: unknown) => {
          if (isAbortError(failure)) {
            return;
          }
          publish({ loading: false, error: errorMessage(failure) });
        },
      );
      return () => request.current?.abort();
    }
    restoreRef.current = null;
    current.current = initialState(loader, enabled);
    setState(current.current);
    if (!enabled) {
      request.current?.abort();
      return;
    }
    void open(Math.max(0, start.current));
    return () => request.current?.abort();
  }, [loader, open, enabled, resetKey, publish, read]);

  const loadMore = useCallback(() => {
    const data = current.current.data;
    if (!data || request.current || data.offset + data.items.length >= data.total) {
      return;
    }
    publish({ loadingMore: true, moreError: "" });
    void read(data.offset + data.items.length, PAGE_SIZE).then(
      (page) => {
        const latest = current.current.data ?? data;
        publish({
          data: { ...latest, total: page.total, items: mergeItems(latest.items, page.items, keyRef.current) },
          loadingMore: false,
        });
      },
      (failure: unknown) => {
        if (isAbortError(failure)) {
          return;
        }
        publish({ loadingMore: false, moreError: errorMessage(failure) });
      },
    );
  }, [publish, read]);

  const loadBefore = useCallback(async () => {
    const data = current.current.data;
    if (!data || data.offset === 0 || request.current) {
      return 0;
    }
    const previousStart = Math.max(0, data.offset - PAGE_SIZE);
    publish({ loadingBefore: true, moreError: "" });
    try {
      const page = await read(previousStart, data.offset - previousStart);
      const latest = current.current.data ?? data;
      const items = mergeItems(page.items, latest.items, keyRef.current);
      publish({ data: { ...latest, offset: previousStart, total: page.total, items }, loadingBefore: false });
      return items.length - latest.items.length;
    } catch (failure) {
      publish({ loadingBefore: false, moreError: isAbortError(failure) ? "" : errorMessage(failure) });
      return 0;
    }
  }, [publish, read]);

  const moveTo = useCallback(async (offset: number) => {
    const data = current.current.data;
    const end = data ? data.offset + data.items.length : 0;
    const followed = !!data && (end - offset >= PAGE_SIZE / 2 || end >= data.total);
    if (data && offset >= data.offset && offset < end && followed) {
      return offset - data.offset;
    }
    return (await open(offset)) ? Math.max(0, offset - (current.current.data?.offset ?? offset)) : null;
  }, [open]);

  const reload = useCallback(() => {
    if (!enabled) {
      return;
    }
    const previous = current.current.data;
    const offset = previous?.offset ?? Math.max(0, start.current);
    const wanted = Math.max(PAGE_SIZE, previous?.items.length ?? 0);
    publish({ loading: !previous, loadingMore: !!previous, error: "", moreError: "" });
    void reloadWindow(read, keyRef.current, offset, wanted).then(
      (page) => publish({ data: page, loading: false, loadingMore: false }),
      (failure: unknown) => {
        if (isAbortError(failure)) {
          return;
        }
        const message = errorMessage(failure);
        publish(current.current.data ? { loadingMore: false, moreError: message } : { loading: false, error: message });
      },
    );
  }, [enabled, publish, read]);

  const visible = !enabled ? initialState(loader, false) : state.source === loader ? state : initialState(loader, true);
  const data = visible.data;
  return {
    ...visible,
    data,
    reload,
    loadMore,
    loadBefore,
    moveTo,
    base: data?.offset ?? 0,
    hasBefore: (data?.offset ?? 0) > 0,
    hasMore: !!data && data.offset + data.items.length < data.total,
  };
}

async function reloadWindow<P extends WindowedPage>(
  read: (offset: number, limit: number) => Promise<P>,
  key: (item: P["items"][number]) => string,
  offset: number,
  wanted: number,
): Promise<P> {
  let page = await read(offset, PAGE_SIZE);
  if (!page.items.length && offset > 0 && page.total > 0) {
    page = await read(Math.max(0, page.total - PAGE_SIZE), PAGE_SIZE);
  }
  while (page.items.length < wanted && page.offset + page.items.length < page.total) {
    const next = await read(page.offset + page.items.length, PAGE_SIZE);
    if (!next.items.length) {
      break;
    }
    page = { ...next, offset: page.offset, items: mergeItems(page.items, next.items, key) };
  }
  return page;
}

function initialState<P extends WindowedPage>(source: WindowLoader<P>, loading: boolean): WindowState<P> {
  return { source, data: null, error: "", loading, loadingMore: false, moreError: "", loadingBefore: false };
}

function mergeItems<T>(first: readonly T[], second: readonly T[], key: (item: T) => string): T[] {
  const items = new Map<string, T>();
  for (const item of [...first, ...second]) {
    items.set(key(item), item);
  }
  return [...items.values()];
}

function isAbortError(failure: unknown) {
  return failure instanceof DOMException && failure.name === "AbortError";
}

function errorMessage(failure: unknown) {
  return failure instanceof Error ? failure.message : "加载失败，请重试。";
}
