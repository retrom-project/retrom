"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Schema } from "@/lib/api/types";
import { useResource } from "@/lib/use-resource";
import {
  getCachedSearchCapabilities,
  setCachedSearchCapabilities,
} from "@/lib/view-cache";
import { loadSearchCapabilities } from "./api";
import type { LibrarySearchMode } from "./use-library-query";

export type ProgressiveSearchOptions = {
  q: string;
  searchMode: LibrarySearchMode;
  total: number | undefined;
  loading: boolean;
  dataLoaded: boolean;
  searchMeta?: Schema<"SearchMeta">;
  onCommit: (q: string, searchMode: LibrarySearchMode) => void;
  onUpgradeHybrid: () => void;
  onSwitchLexical: () => void;
  debounceMs?: number;
  autoFallbackMs?: number;
};

function shouldAutoFallback(args: {
  semanticAvailable: boolean;
  searchMode: LibrarySearchMode;
  q: string;
  draft: string;
  dataLoaded: boolean;
  loading: boolean;
  total: number | undefined;
  manualLexicalFor: string | null;
  autoUpgradedFor: string | null;
}): boolean {
  const trimmed = args.q.trim();
  if (!args.semanticAvailable || args.searchMode !== "lexical" || trimmed.length < 2) {
    return false;
  }
  if (args.draft !== args.q || !args.dataLoaded || args.loading || args.total !== 0) {
    return false;
  }
  return args.manualLexicalFor !== trimmed && args.autoUpgradedFor !== trimmed;
}

export function useProgressiveSearch({
  q,
  searchMode,
  total,
  loading,
  dataLoaded,
  searchMeta,
  onCommit,
  onUpgradeHybrid,
  onSwitchLexical,
  debounceMs = 220,
  autoFallbackMs = 380,
}: ProgressiveSearchOptions) {
  const capabilities = useResource(loadSearchCapabilities, {
    initialData: getCachedSearchCapabilities(),
    onSuccess: setCachedSearchCapabilities,
  });
  const semanticAvailable = Boolean(capabilities.data?.semanticAvailable);

  const [sync, setSync] = useState({ synced: q, draft: q });
  if (sync.synced !== q) {
    setSync({ synced: q, draft: q });
  }
  const [manualLexicalFor, setManualLexicalFor] = useState<string | null>(null);
  const [autoUpgradedFor, setAutoUpgradedFor] = useState<string | null>(null);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftRef = useRef(sync.draft);
  const qRef = useRef(q);
  const modeRef = useRef(searchMode);
  const semanticRef = useRef(semanticAvailable);
  const onCommitRef = useRef(onCommit);
  const onUpgradeRef = useRef(onUpgradeHybrid);
  const onSwitchLexicalRef = useRef(onSwitchLexical);

  useLayoutEffect(() => {
    draftRef.current = sync.draft;
    qRef.current = q;
    modeRef.current = searchMode;
    semanticRef.current = semanticAvailable;
    onCommitRef.current = onCommit;
    onUpgradeRef.current = onUpgradeHybrid;
    onSwitchLexicalRef.current = onSwitchLexical;
  }, [
    sync.draft,
    q,
    searchMode,
    semanticAvailable,
    onCommit,
    onUpgradeHybrid,
    onSwitchLexical,
  ]);

  const clearDebounce = useCallback(() => {
    if (debounceRef.current !== null) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
  }, []);

  useEffect(() => clearDebounce, [clearDebounce]);

  const setDraft = useCallback(
    (next: string) => {
      draftRef.current = next;
      setSync((current) => ({ ...current, draft: next }));
      clearDebounce();
      const trimmed = next.trim();
      setManualLexicalFor((prev) => (prev === trimmed ? prev : null));
      setAutoUpgradedFor((prev) => (prev === trimmed ? prev : null));
      debounceRef.current = setTimeout(() => {
        debounceRef.current = null;
        if (next !== qRef.current) {
          onCommitRef.current(next, "lexical");
        }
      }, debounceMs);
    },
    [clearDebounce, debounceMs],
  );

  const submitHybrid = useCallback(() => {
    clearDebounce();
    const currentDraft = draftRef.current;
    const trimmed = currentDraft.trim();
    if (!trimmed) {
      if (qRef.current !== "" || modeRef.current !== "lexical") {
        onCommitRef.current("", "lexical");
      }
      return;
    }
    setManualLexicalFor(null);
    setAutoUpgradedFor(trimmed);
    const nextMode: LibrarySearchMode = semanticRef.current ? "hybrid" : "lexical";
    if (currentDraft !== qRef.current || modeRef.current !== nextMode) {
      onCommitRef.current(currentDraft, nextMode);
    }
  }, [clearDebounce]);

  const clear = useCallback(() => {
    clearDebounce();
    draftRef.current = "";
    setSync({ synced: "", draft: "" });
    setManualLexicalFor(null);
    setAutoUpgradedFor(null);
    if (qRef.current !== "" || modeRef.current !== "lexical") {
      onCommitRef.current("", "lexical");
    }
  }, [clearDebounce]);

  const reset = useCallback(() => {
    clearDebounce();
    draftRef.current = "";
    setSync({ synced: "", draft: "" });
    setManualLexicalFor(null);
    setAutoUpgradedFor(null);
  }, [clearDebounce]);

  const switchToLexical = useCallback(() => {
    clearDebounce();
    const trimmed = qRef.current.trim();
    if (trimmed) {
      setManualLexicalFor(trimmed);
    }
    onSwitchLexicalRef.current();
  }, [clearDebounce]);

  const trimmedQuery = q.trim();
  const canAutoFallback = shouldAutoFallback({
    semanticAvailable,
    searchMode,
    q,
    draft: sync.draft,
    dataLoaded,
    loading,
    total,
    manualLexicalFor,
    autoUpgradedFor,
  });

  useEffect(() => {
    if (!canAutoFallback) {
      return;
    }
    const timer = setTimeout(() => {
      setAutoUpgradedFor(trimmedQuery);
      onUpgradeRef.current();
    }, autoFallbackMs);
    return () => clearTimeout(timer);
  }, [canAutoFallback, trimmedQuery, autoFallbackMs]);

  const degraded = Boolean(trimmedQuery && searchMeta?.degraded);
  return {
    draft: sync.draft,
    setDraft,
    submitHybrid,
    clear,
    reset,
    switchToLexical,
    semanticAvailable,
    showAiButton: semanticAvailable && sync.draft.trim().length > 0,
    showHybridChip: Boolean(trimmedQuery && searchMode === "hybrid" && !degraded),
    showDegradedNotice: degraded,
  };
}
