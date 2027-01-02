"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  normalizeDirectoryTreeSnapshot,
  type DirectoryTreeScrollSnapshot,
} from "@/lib/list-scroll-cache";
import { findAttributeItem, scheduleScrollRestore } from "@/lib/use-list-scroll-restore";

const TREE_ITEM_ATTR = "data-tree-directory-id";
export const ALL_DIRECTORIES_TREE_ID = "__all__";

export type DirectoryTreeScrollController = {
  filterText: string;
  setFilterText: (next: string) => void;
  collapsedGroups: readonly string[];
  toggleGroup: (id: string) => void;
  capture: () => DirectoryTreeScrollSnapshot | undefined;
  readRestoreTarget: () => DirectoryTreeScrollSnapshot | null;
  hasPendingRestore: () => boolean;
  finishRestore: (settled: DirectoryTreeScrollSnapshot | null) => void;
  recordSnapshot: (snapshot: DirectoryTreeScrollSnapshot) => void;
  registerLiveReader: (reader: () => DirectoryTreeScrollSnapshot | null) => () => void;
};

export function resolveTreeScrollContainer(nav: HTMLElement | null): HTMLElement | null {
  if (!nav) {
    return null;
  }
  return nav.closest<HTMLElement>(".responsive-sheet-body") ?? nav;
}

export function isTreeHiddenByLayout(nav: HTMLElement | null): boolean {
  if (!nav || typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return false;
  }
  const panel = nav.closest(".library-floating-directory");
  return panel instanceof HTMLElement && window.getComputedStyle(panel).display === "none";
}

function measureRect(element: HTMLElement | null): DOMRect | null {
  if (!element || typeof element.getBoundingClientRect !== "function") {
    return null;
  }
  const rect = element.getBoundingClientRect();
  return rect.height > 0 && Number.isFinite(rect.top) ? rect : null;
}

function findVisibleTreeAnchor(
  scrollContainer: HTMLElement,
  nav: HTMLElement,
  selected: string,
): { anchorDirectoryId: string; anchorOffset: number } | null {
  const containerRect = measureRect(scrollContainer);
  if (!containerRect) {
    return null;
  }
  if (selected) {
    const selectedRect = measureRect(findAttributeItem(nav, TREE_ITEM_ATTR, selected));
    if (selectedRect && selectedRect.bottom > containerRect.top && selectedRect.top < containerRect.bottom) {
      return {
        anchorDirectoryId: selected,
        anchorOffset: Math.round(selectedRect.top - containerRect.top),
      };
    }
  }
  const centerY = containerRect.top + containerRect.height / 2;
  let best: { anchorDirectoryId: string; anchorOffset: number; distance: number } | null = null;
  for (const node of nav.querySelectorAll<HTMLElement>(`[${TREE_ITEM_ATTR}]`)) {
    const id = node.getAttribute(TREE_ITEM_ATTR) ?? "";
    const rect = id ? measureRect(node) : null;
    if (!rect || rect.bottom <= containerRect.top || rect.top >= containerRect.bottom) {
      continue;
    }
    const distance = Math.abs(rect.top + rect.height / 2 - centerY);
    if (!best || distance < best.distance) {
      best = {
        anchorDirectoryId: id,
        anchorOffset: Math.round(rect.top - containerRect.top),
        distance,
      };
    }
  }
  return best ? { anchorDirectoryId: best.anchorDirectoryId, anchorOffset: best.anchorOffset } : null;
}

function captureDirectoryTreeSnapshot(
  nav: HTMLElement | null,
  selected: string,
  collapsedGroups: readonly string[],
  filterText: string,
): DirectoryTreeScrollSnapshot | null {
  if (!nav || isTreeHiddenByLayout(nav)) {
    return null;
  }
  const scrollContainer = resolveTreeScrollContainer(nav);
  if (!scrollContainer) {
    return null;
  }
  const anchor = findVisibleTreeAnchor(scrollContainer, nav, selected);
  return (
    normalizeDirectoryTreeSnapshot({
      scrollTop: scrollContainer.scrollTop,
      ...(anchor ?? {}),
      collapsedGroups: [...collapsedGroups],
      filterText,
    }) ?? null
  );
}

function alignTreeAnchor(
  scrollContainer: HTMLElement,
  nav: HTMLElement,
  anchorDirectoryId: string,
  anchorOffset: number,
): "settled" | "adjusted" | "unavailable" {
  const containerRect = measureRect(scrollContainer);
  const itemRect = measureRect(findAttributeItem(nav, TREE_ITEM_ATTR, anchorDirectoryId));
  if (!containerRect || !itemRect) {
    return "unavailable";
  }
  const delta = itemRect.top - containerRect.top - anchorOffset;
  if (Math.abs(delta) <= 1) {
    return "settled";
  }
  const before = scrollContainer.scrollTop;
  const nextTop = Math.max(0, Math.round(before + delta));
  if (nextTop === Math.round(before)) {
    return "settled";
  }
  scrollContainer.scrollTop = nextTop;
  return scrollContainer.scrollTop === before ? "settled" : "adjusted";
}

function applyDirectoryTreeScroll(
  scrollContainer: HTMLElement,
  nav: HTMLElement,
  target: DirectoryTreeScrollSnapshot,
): boolean {
  if (target.anchorDirectoryId && typeof target.anchorOffset === "number") {
    const outcome = alignTreeAnchor(
      scrollContainer,
      nav,
      target.anchorDirectoryId,
      target.anchorOffset,
    );
    if (outcome !== "unavailable") {
      return outcome === "settled";
    }
  }
  const before = scrollContainer.scrollTop;
  const nextTop = Math.max(0, Math.round(target.scrollTop));
  if (Math.abs(before - nextTop) <= 1) {
    return true;
  }
  scrollContainer.scrollTop = nextTop;
  return scrollContainer.scrollTop === before || Math.abs(scrollContainer.scrollTop - nextTop) <= 1;
}

function revealSelectedDirectory(
  scrollContainer: HTMLElement,
  nav: HTMLElement,
  selected: string,
) {
  if (!selected) {
    return;
  }
  const containerRect = measureRect(scrollContainer);
  const itemRect = measureRect(findAttributeItem(nav, TREE_ITEM_ATTR, selected));
  if (!containerRect || !itemRect) {
    return;
  }
  if (itemRect.top >= containerRect.top && itemRect.bottom <= containerRect.bottom) {
    return;
  }
  const centeredOffset = (containerRect.height - itemRect.height) / 2;
  const nextTop = Math.max(
    0,
    Math.round(scrollContainer.scrollTop + (itemRect.top - containerRect.top) - centeredOffset),
  );
  scrollContainer.scrollTop = nextTop;
}

/** Coordinates directory tree scroll, filter, and group collapse state across navigations and panel toggles. */
export function useLibraryDirectoryTreeScroll(
  initialRestore: DirectoryTreeScrollSnapshot | null,
): DirectoryTreeScrollController {
  const [filterText, setFilterText] = useState(() => initialRestore?.filterText ?? "");
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>(
    () => initialRestore?.collapsedGroups ?? [],
  );
  const pendingRestoreRef = useRef<DirectoryTreeScrollSnapshot | null>(initialRestore);
  const lastSnapshotRef = useRef<DirectoryTreeScrollSnapshot | null>(initialRestore);
  const liveReaderRef = useRef<(() => DirectoryTreeScrollSnapshot | null) | null>(null);

  const toggleGroup = useCallback((id: string) => {
    setCollapsedGroups((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  }, []);

  const capture = useCallback((): DirectoryTreeScrollSnapshot | undefined => {
    if (pendingRestoreRef.current) {
      return pendingRestoreRef.current;
    }
    const live = liveReaderRef.current?.();
    if (live) {
      lastSnapshotRef.current = live;
      return live;
    }
    return lastSnapshotRef.current ?? undefined;
  }, []);

  const readRestoreTarget = useCallback(
    () => pendingRestoreRef.current ?? lastSnapshotRef.current,
    [],
  );

  const hasPendingRestore = useCallback(() => pendingRestoreRef.current !== null, []);

  const finishRestore = useCallback((settled: DirectoryTreeScrollSnapshot | null) => {
    pendingRestoreRef.current = null;
    if (settled) {
      lastSnapshotRef.current = settled;
    }
  }, []);

  const recordSnapshot = useCallback((snapshot: DirectoryTreeScrollSnapshot) => {
    lastSnapshotRef.current = snapshot;
  }, []);

  const registerLiveReader = useCallback((reader: () => DirectoryTreeScrollSnapshot | null) => {
    liveReaderRef.current = reader;
    return () => {
      if (liveReaderRef.current === reader) {
        liveReaderRef.current = null;
      }
    };
  }, []);

  return useMemo(
    () => ({
      filterText,
      setFilterText,
      collapsedGroups,
      toggleGroup,
      capture,
      readRestoreTarget,
      hasPendingRestore,
      finishRestore,
      recordSnapshot,
      registerLiveReader,
    }),
    [
      filterText,
      collapsedGroups,
      toggleGroup,
      capture,
      readRestoreTarget,
      hasPendingRestore,
      finishRestore,
      recordSnapshot,
      registerLiveReader,
    ],
  );
}

/** Binds a rendered LibraryDirectoryTree nav element to scroll capture and restoration. */
export function useDirectoryTreeScrollBinding({
  navRef,
  controller,
  selected,
  collapsedGroups,
  filterText,
  populatedCount,
  directoriesLoaded,
}: {
  navRef: RefObject<HTMLElement | null>;
  controller?: DirectoryTreeScrollController;
  selected: string;
  collapsedGroups: readonly string[];
  filterText: string;
  populatedCount: number;
  directoriesLoaded: boolean;
}) {
  const restoredRef = useRef(false);
  const stateRef = useRef({ selected, collapsedGroups, filterText });
  useLayoutEffect(() => {
    stateRef.current = { selected, collapsedGroups, filterText };
  }, [selected, collapsedGroups, filterText]);

  const readLive = useCallback(() => {
    const { selected: currentSelected, collapsedGroups: currentGroups, filterText: currentFilter } =
      stateRef.current;
    return captureDirectoryTreeSnapshot(navRef.current, currentSelected, currentGroups, currentFilter);
  }, [navRef]);

  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!controller || !nav || isTreeHiddenByLayout(nav)) {
      return;
    }
    const unregister = controller.registerLiveReader(readLive);
    return () => {
      if (restoredRef.current && !controller.hasPendingRestore()) {
        const snapshot = readLive();
        if (snapshot) {
          controller.recordSnapshot(snapshot);
        }
      }
      unregister();
    };
  }, [controller, navRef, readLive]);

  const ready = populatedCount > 0;
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (restoredRef.current || !ready || !nav || isTreeHiddenByLayout(nav)) {
      return;
    }
    const scrollContainer = resolveTreeScrollContainer(nav);
    if (!scrollContainer) {
      return;
    }
    const target = controller?.readRestoreTarget() ?? null;
    if (!target) {
      revealSelectedDirectory(scrollContainer, nav, stateRef.current.selected);
      restoredRef.current = true;
      return;
    }
    return scheduleScrollRestore(
      () => applyDirectoryTreeScroll(scrollContainer, nav, target),
      () => {
        restoredRef.current = true;
        controller?.finishRestore(readLive());
      },
      scrollContainer,
    );
  }, [controller, navRef, ready, readLive]);

  useEffect(() => {
    const nav = navRef.current;
    if (!controller || !directoriesLoaded || ready || isTreeHiddenByLayout(nav)) {
      return;
    }
    restoredRef.current = true;
    controller.finishRestore(null);
  }, [controller, directoriesLoaded, navRef, ready]);
}
