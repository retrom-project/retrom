"use client";
import { useCallback, useEffect, useState } from "react";
import { useDebouncedValue } from "./use-debounced-value";

export function useSyncedSearch(value: string, onCommit: (next: string) => void, delayMs = 220) {
  const [sync, setSync] = useState({ synced: value, draft: value });
  if (sync.synced !== value) {
    setSync({ synced: value, draft: value });
  }
  const debounced = useDebouncedValue(sync.draft, delayMs);
  useEffect(() => {
    if (debounced !== value) {
      onCommit(debounced);
    }
  }, [debounced, value, onCommit]);
  const setDraft = useCallback((draft: string) => {
    setSync((current) => ({ ...current, draft }));
  }, []);
  const reset = useCallback(() => {
    setSync({ synced: "", draft: "" });
  }, []);
  return { draft: sync.draft, setDraft, reset };
}
