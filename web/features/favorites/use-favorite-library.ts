"use client";
import { useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/toast-provider";
import { toggleFavorite, type LibrarySort } from "@/features/library/api";
import type { LibrarySearchMode, ListFilters } from "@/features/library/use-library-query";

export function nextFavoriteSort(
  current: LibrarySort,
  baseSort: "recent" | "title",
  hadQ: boolean,
  hasQ: boolean,
): LibrarySort {
  if (!hasQ) {
    return current === "relevance" ? baseSort : current;
  }
  return !hadQ ? "relevance" : current;
}

export function resolveFavoriteInitialSort(
  rawSort: string | undefined,
  hasQuery: boolean,
): LibrarySort {
  if (rawSort === "title" || rawSort === "recent") {
    return rawSort;
  }
  return hasQuery ? "relevance" : "recent";
}

export function toFavoriteFilter(
  q: string,
  searchMode: LibrarySearchMode,
  folder: string,
  sort: LibrarySort,
) {
  return {
    q,
    searchMode: q.trim() ? searchMode : undefined,
    folderId: folder && folder !== "unclassified" ? folder : undefined,
    unclassified: folder === "unclassified" || undefined,
    sort,
  };
}

export function toFavoriteLetters(q: string, folder: string) {
  return {
    q: q || undefined,
    folderId: folder && folder !== "unclassified" ? folder : undefined,
    unclassified: folder === "unclassified" || undefined,
  };
}

export function favoritesHref({
  q,
  searchMode,
  folder,
  sort,
  offset,
}: {
  q: string;
  searchMode: LibrarySearchMode;
  folder: string;
  sort: LibrarySort;
  offset: number;
}) {
  const params = new URLSearchParams();
  const hasQuery = q.trim().length > 0;
  const defaultSort: LibrarySort = hasQuery ? "relevance" : "recent";
  if (q) {
    params.set("q", q);
  }
  if (hasQuery && searchMode === "hybrid") {
    params.set("searchMode", "hybrid");
  }
  if (folder) {
    params.set("folderId", folder);
  }
  if (sort !== defaultSort) {
    params.set("sort", sort);
  }
  if (offset > 0) {
    params.set("offset", String(offset));
  }
  const search = params.toString();
  return search ? `/favorites?${search}` : "/favorites";
}

export function useFavoriteFilterState(initial: ListFilters) {
  const initialQ = initial.q ?? "";
  const [query, setQuery] = useState(initialQ);
  const [searchMode, setSearchMode] = useState<LibrarySearchMode>(
    initialQ.trim() && initial.searchMode === "hybrid" ? "hybrid" : "lexical",
  );
  const [folder, setFolder] = useState(initial.folderId ?? "");
  const [sort, setSort] = useState<LibrarySort>(() =>
    resolveFavoriteInitialSort(initial.sort, initialQ.trim().length > 0),
  );
  const baseSortRef = useRef<"recent" | "title">(sort === "title" ? "title" : "recent");
  const router = useRouter();

  const syncUrl = useCallback(
    (next: {
      q?: string;
      searchMode?: LibrarySearchMode;
      folder?: string;
      sort?: LibrarySort;
      offset?: number;
    }) => {
      router.replace(
        favoritesHref({
          q: next.q ?? query,
          searchMode: next.searchMode ?? searchMode,
          folder: next.folder ?? folder,
          sort: next.sort ?? sort,
          offset: next.offset ?? 0,
        }),
        { scroll: false },
      );
    },
    [query, searchMode, folder, sort, router],
  );

  const handleOffsetChange = useCallback(
    (offset: number) => {
      const url = favoritesHref({ q: query, searchMode, folder, sort, offset });
      window.history.replaceState(window.history.state, "", url);
    },
    [query, searchMode, folder, sort],
  );

  const commitSearch = useCallback(
    (nextQ: string, nextMode: LibrarySearchMode, onResetSelection: () => void) => {
      const hadQ = query.trim().length > 0;
      const hasQ = nextQ.trim().length > 0;
      const resolvedMode: LibrarySearchMode = hasQ ? nextMode : "lexical";
      const resolvedSort = nextFavoriteSort(sort, baseSortRef.current, hadQ, hasQ);
      setQuery(nextQ);
      setSearchMode(resolvedMode);
      setSort(resolvedSort);
      onResetSelection();
      syncUrl({ q: nextQ, searchMode: resolvedMode, sort: resolvedSort, offset: 0 });
    },
    [query, sort, syncUrl],
  );

  const selectSort = useCallback(
    (value: LibrarySort) => {
      if (value === "title" || value === "recent") {
        baseSortRef.current = value;
      }
      setSort(value);
      syncUrl({ sort: value, offset: 0 });
    },
    [syncUrl],
  );

  const selectFolder = useCallback(
    (value: string) => {
      setFolder(value);
      syncUrl({ folder: value, offset: 0 });
    },
    [syncUrl],
  );

  return {
    query,
    searchMode,
    folder,
    sort,
    setSearchMode,
    syncUrl,
    handleOffsetChange,
    commitSearch,
    selectSort,
    selectFolder,
  };
}

export function useFavoriteSelection(reload: () => void, reloadGames: () => void) {
  const { notify } = useToast();
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [organizing, setOrganizing] = useState<string[] | null>(null);
  const [removing, setRemoving] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);

  const clearSelection = useCallback(() => setSelected([]), []);
  const changed = useCallback(() => {
    reload();
    setRevision((value) => value + 1);
    setSelected([]);
    setSelecting(false);
    setOrganizing(null);
    setRemoving(null);
  }, [reload]);

  async function runMutation(
    action: () => Promise<void>,
    successMessage: string,
    errorFallback: string,
  ) {
    setBusy(true);
    try {
      await action();
      notify({ tone: "good", message: successMessage });
      changed();
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : errorFallback });
      reloadGames();
    } finally {
      setBusy(false);
    }
  }

  function remove(ids = removing) {
    if (!ids) {
      return;
    }
    void runMutation(
      () => Promise.all(ids.map((id) => toggleFavorite(id, false))).then(() => undefined),
      `已取消 ${ids.length} 款游戏的收藏`,
      "取消收藏失败，请重试。",
    );
  }

  function clearFolders() {
    void runMutation(
      () => Promise.all(selected.map((id) => toggleFavorite(id, true, []))).then(() => undefined),
      `已将 ${selected.length} 款游戏移至未分类`,
      "整理失败，请重试。",
    );
  }

  function choose(id: string) {
    setSelected((values) =>
      values.includes(id) ? values.filter((value) => value !== id) : [...values, id],
    );
  }

  return {
    selecting,
    selected,
    organizing,
    removing,
    busy,
    revision,
    setSelecting,
    setSelected,
    setOrganizing,
    setRemoving,
    bumpRevision: () => setRevision((value) => value + 1),
    clearSelection,
    changed,
    remove,
    clearFolders,
    choose,
  };
}
