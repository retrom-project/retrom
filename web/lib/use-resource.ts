"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
export type Resource<T> = {
  data: T | null;
  error: string;
  loading: boolean;
  reload: () => void;
};
export type ResourceOptions<T> = {
  initialData?: T | null;
  onSuccess?: (data: T) => void;
  skipInitialLoad?: boolean;
};
export function useResource<T>(
  loader: (signal?: AbortSignal) => Promise<T>,
  options?: ResourceOptions<T>,
): Resource<T> {
  const initialData = options?.initialData ?? null;
  const skipInitialLoad = options?.skipInitialLoad ?? false;
  const [state, setState] = useState<{
    data: T | null;
    error: string;
    loading: boolean;
    source: (signal?: AbortSignal) => Promise<T>;
  }>(() => ({ data: initialData, error: "", loading: initialData === null, source: loader }));
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  const initialLoaderRef = useRef(loader);
  const initialRef = useRef(initialData);
  const skipInitialLoadRef = useRef(skipInitialLoad);
  const onSuccessRef = useRef(options?.onSuccess);
  useLayoutEffect(() => {
    initialRef.current = initialData;
    skipInitialLoadRef.current = skipInitialLoad;
    onSuccessRef.current = options?.onSuccess;
  }, [initialData, skipInitialLoad, options?.onSuccess]);
  useEffect(() => {
    if (
      revision === 0 &&
      skipInitialLoadRef.current &&
      initialRef.current !== null &&
      loader === initialLoaderRef.current
    ) {
      return;
    }
    let active = true;
    const controller = new AbortController();
    void loader(controller.signal)
      .then((data) => {
        if (active) {
          onSuccessRef.current?.(data);
          setState({ data, error: "", loading: false, source: loader });
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setState((current) => {
            const existing = current.source === loader ? current.data : initialRef.current;
            if (existing !== null) {
              return { data: existing, error: "", loading: false, source: loader };
            }
            return {
              data: null,
              source: loader,
              error: error instanceof Error ? error.message : "加载失败。",
              loading: false,
            };
          });
        }
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [loader, revision]);
  return state.source === loader
    ? { ...state, reload }
    : { data: initialData, error: "", loading: initialData === null, reload };
}
