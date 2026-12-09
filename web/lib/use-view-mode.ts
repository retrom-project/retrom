"use client";
import { useCallback, useSyncExternalStore } from "react";

export type LibraryViewMode = "grid" | "list";

const VIEW_MODE_KEY = "retrom.library.viewMode";
const TREE_COLLAPSED_KEY = "retrom.library.treeCollapsed";
const listeners = new Map<string, Set<() => void>>();

function subscribeKey(key: string, listener: () => void) {
  let bucket = listeners.get(key);
  if (!bucket) {
    bucket = new Set();
    listeners.set(key, bucket);
  }
  bucket.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === key) {
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    bucket?.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function writeKey(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
  const bucket = listeners.get(key);
  if (bucket) {
    for (const listener of bucket) {
      listener();
    }
  }
}

function readKey(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function useLibraryViewMode(): [LibraryViewMode, (next: LibraryViewMode) => void] {
  const mode = useSyncExternalStore<LibraryViewMode>(
    (listener) => subscribeKey(VIEW_MODE_KEY, listener),
    () => (readKey(VIEW_MODE_KEY) === "list" ? "list" : "grid"),
    () => "grid",
  );
  const setMode = useCallback((next: LibraryViewMode) => writeKey(VIEW_MODE_KEY, next), []);
  return [mode, setMode];
}

export function useLibraryTreeCollapsed(): [boolean, (next: boolean) => void] {
  const collapsed = useSyncExternalStore(
    (listener) => subscribeKey(TREE_COLLAPSED_KEY, listener),
    () => readKey(TREE_COLLAPSED_KEY) === "1",
    () => false,
  );
  const setCollapsed = useCallback((next: boolean) => writeKey(TREE_COLLAPSED_KEY, next ? "1" : "0"), []);
  return [collapsed, setCollapsed];
}
