"use client";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import type { TitleLetter } from "@/lib/letter-sections";
import type { LibraryViewMode } from "@/lib/use-view-mode";
import type { WindowedPage, WindowRestoreTarget } from "@/lib/use-windowed-resource";
import {
  extractListGameId,
  finishDirectoryLandingScrollRestore,
  finishListScrollRestore,
  finishRouteScrollRestore,
  hasDirectoryLandingScrollSnapshot,
  hasListScrollSnapshot,
  peekDirectoryLandingScrollRestore,
  peekListScrollRestore,
  peekRouteScrollRestore,
  registerActiveScrollCapture,
  requestDirectoryLandingScrollRestore,
  saveDirectoryLandingScroll,
  saveListScrollSnapshot,
  saveRouteScrollSnapshot,
  subscribeListScrollCache,
  type DirectoryLandingScrollSnapshot,
  type DirectoryTreeScrollSnapshot,
  type ListScrollRestoreTarget,
  type RouteScrollSnapshot,
} from "@/lib/list-scroll-cache";

type SyncOptions<P extends WindowedPage> = {
  restoreTarget: ListScrollRestoreTarget<P, TitleLetter> | null;
  href: string;
  viewMode: LibraryViewMode;
  enabled: boolean;
  page: P | null;
  letters?: readonly TitleLetter[];
  meta?: Record<string, unknown>;
  captureDirectoryTree?: () => DirectoryTreeScrollSnapshot | undefined;
  loading: boolean;
  containerRef: RefObject<HTMLElement | null>;
};

const USER_SCROLL_EVENTS: ReadonlyArray<keyof WindowEventMap> = [
  "wheel",
  "touchstart",
  "pointerdown",
  "keydown",
];

const MIN_RESTORE_FRAMES = 2;
const MAX_RESTORE_FRAMES = 6;

export function findAttributeItem(root: HTMLElement | null, attribute: string, value: string): HTMLElement | null {
  if (!root || !value) {
    return null;
  }
  const escaped =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(value)
      : value.replace(/["\\]/gu, "\\$&");
  return root.querySelector<HTMLElement>(`[${attribute}="${escaped}"]`);
}

function measureAnchorTop(root: HTMLElement | null, attribute: string, value: string): number | undefined {
  const element = findAttributeItem(root, attribute, value);
  if (!element || typeof element.getBoundingClientRect !== "function") {
    return undefined;
  }
  const rect = element.getBoundingClientRect();
  return rect.height > 0 && Number.isFinite(rect.top) ? Math.round(rect.top) : undefined;
}

function findViewportAnchor(
  root: HTMLElement | null,
  attribute: string,
): { id: string; top?: number } | null {
  if (!root) {
    return null;
  }
  const nodes = root.querySelectorAll<HTMLElement>(`[${attribute}]`);
  const centerY = (typeof window !== "undefined" ? window.innerHeight : 800) / 2;
  let bestId = "";
  let bestDistance = Number.POSITIVE_INFINITY;
  let bestTop: number | undefined;
  for (const node of nodes) {
    const id = node.getAttribute(attribute) ?? "";
    if (!id || typeof node.getBoundingClientRect !== "function") {
      continue;
    }
    const rect = node.getBoundingClientRect();
    if (rect.height <= 0 || !Number.isFinite(rect.top)) {
      continue;
    }
    const distance = Math.abs(rect.top + rect.height / 2 - centerY);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestId = id;
      bestTop = Math.round(rect.top);
    }
  }
  return bestId ? { id: bestId, top: bestTop } : null;
}

function alignAnchorElement(element: HTMLElement, expectedTop: number): "settled" | "adjusted" | "unavailable" {
  if (typeof element.getBoundingClientRect !== "function") {
    return "unavailable";
  }
  const rect = element.getBoundingClientRect();
  if (rect.height <= 0 || !Number.isFinite(rect.top)) {
    return "unavailable";
  }
  const delta = rect.top - expectedTop;
  if (Math.abs(delta) <= 1) {
    return "settled";
  }
  const nextY = Math.max(0, Math.round(window.scrollY + delta));
  if (nextY === Math.round(window.scrollY)) {
    return "settled";
  }
  window.scrollTo(0, nextY);
  return "adjusted";
}

export function scheduleScrollRestore(
  apply: () => boolean,
  onFinish: () => void,
  cancelTarget: EventTarget = window,
) {
  apply();
  let cancelled = false;
  let frameCount = 0;
  let settledFrames = 0;
  let rafId = 0;
  const finish = () => {
    if (cancelled) {
      return;
    }
    cancelled = true;
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    for (const event of USER_SCROLL_EVENTS) {
      cancelTarget.removeEventListener(event, finish);
    }
    onFinish();
  };
  for (const event of USER_SCROLL_EVENTS) {
    cancelTarget.addEventListener(event, finish, { passive: true, once: true });
  }
  const step = () => {
    if (cancelled) {
      return;
    }
    frameCount += 1;
    const settled = apply();
    settledFrames = settled ? settledFrames + 1 : 0;
    if (
      (frameCount >= MIN_RESTORE_FRAMES && settledFrames >= MIN_RESTORE_FRAMES) ||
      frameCount >= MAX_RESTORE_FRAMES
    ) {
      finish();
      return;
    }
    rafId = window.requestAnimationFrame(step);
  };
  rafId = window.requestAnimationFrame(step);
  return () => {
    cancelled = true;
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    for (const event of USER_SCROLL_EVENTS) {
      cancelTarget.removeEventListener(event, finish);
    }
  };
}

function applyRestoreScroll(
  target: ListScrollRestoreTarget<WindowedPage, TitleLetter>,
  viewMode: LibraryViewMode,
  container: HTMLElement | null,
): boolean {
  const card =
    findAttributeItem(container, "data-window-item", target.gameId) ??
    (target.fallbackGameId
      ? findAttributeItem(container, "data-window-item", target.fallbackGameId)
      : null);
  if (card) {
    if (target.viewMode !== viewMode) {
      if (typeof card.scrollIntoView === "function") {
        card.scrollIntoView({ block: "center", behavior: "auto" });
        return true;
      }
    } else if (typeof target.anchorTop === "number" && Number.isFinite(target.anchorTop)) {
      const outcome = alignAnchorElement(card, target.anchorTop);
      if (outcome !== "unavailable") {
        return outcome === "settled";
      }
    }
  }
  window.scrollTo(0, target.scrollY);
  return true;
}

function applyDirectoryLandingScroll(
  target: DirectoryLandingScrollSnapshot,
  container: HTMLElement | null,
): boolean {
  const card = target.directoryId
    ? findAttributeItem(container, "data-directory-id", target.directoryId)
    : null;
  if (card) {
    if (target.viewportWidth && Math.abs(target.viewportWidth - window.innerWidth) > 40) {
      if (typeof card.scrollIntoView === "function") {
        card.scrollIntoView({ block: "center", behavior: "auto" });
        return true;
      }
    } else if (typeof target.anchorTop === "number" && Number.isFinite(target.anchorTop)) {
      const outcome = alignAnchorElement(card, target.anchorTop);
      if (outcome !== "unavailable") {
        return outcome === "settled";
      }
    }
  }
  window.scrollTo(0, target.scrollY);
  return true;
}

/** Hydration-safe check for whether returning to href can restore a saved list position. */
export function useHasListScrollSnapshot(href: string, enabled = true): boolean {
  return useSyncExternalStore(
    subscribeListScrollCache,
    () => (enabled ? hasListScrollSnapshot(href) : false),
    () => false,
  );
}

/** Reads any pending return-navigation snapshot before windowed data hooks initialize. */
export function useListScrollRestoreTarget<P extends WindowedPage>(href: string, enabled: boolean) {
  const [restoreTarget] = useState<ListScrollRestoreTarget<P, TitleLetter> | null>(() =>
    enabled ? peekListScrollRestore<P, TitleLetter>(href) : null,
  );

  const windowRestore = useMemo<WindowRestoreTarget<P> | null>(() => {
    if (!restoreTarget) {
      return null;
    }
    return restoreTarget.kind === "snapshot"
      ? { kind: "snapshot", page: restoreTarget.page }
      : { kind: "reload", offset: restoreTarget.offset, count: restoreTarget.count };
  }, [restoreTarget]);

  const initialLetters =
    restoreTarget?.kind === "snapshot" && restoreTarget.letters
      ? restoreTarget.letters
      : null;

  const initialMeta =
    restoreTarget?.kind === "snapshot" && restoreTarget.meta
      ? restoreTarget.meta
      : null;

  return { restoreTarget, windowRestore, initialLetters, initialMeta };
}

/**
 * Applies scroll restoration once restored items are mounted and returns a capture callback
 * to invoke when opening a game detail page.
 */
export function useListScrollRestoreSync<P extends WindowedPage>({
  restoreTarget,
  href,
  viewMode,
  enabled,
  page,
  letters = [],
  meta,
  captureDirectoryTree,
  loading,
  containerRef,
}: SyncOptions<P>) {
  const finishedRef = useRef(false);
  const latestRef = useRef({ href, viewMode, page, letters, meta, captureDirectoryTree });
  useLayoutEffect(() => {
    latestRef.current = { href, viewMode, page, letters, meta, captureDirectoryTree };
  }, [href, viewMode, page, letters, meta, captureDirectoryTree]);

  useLayoutEffect(() => {
    if (!enabled || !restoreTarget || finishedRef.current || loading || !page || !page.items.length) {
      return;
    }
    return scheduleScrollRestore(
      () => applyRestoreScroll(restoreTarget, viewMode, containerRef.current),
      () => {
        finishedRef.current = true;
        finishListScrollRestore(restoreTarget.href);
      },
    );
  }, [enabled, restoreTarget, loading, page, viewMode, containerRef]);

  useEffect(() => {
    if (!restoreTarget) {
      finishListScrollRestore(href);
    }
  }, [href, restoreTarget]);

  const captureForGame = useCallback(
    (gameId: string, anchorTopOverride?: number) => {
      const current = latestRef.current;
      if (!current.page || !current.page.items.length) {
        return;
      }
      const anchorTop =
        anchorTopOverride ?? measureAnchorTop(containerRef.current, "data-window-item", gameId);
      const directoryTree = current.captureDirectoryTree?.();
      saveListScrollSnapshot({
        href: current.href,
        page: current.page,
        letters: current.letters.length ? current.letters : undefined,
        meta: current.meta,
        ...(directoryTree ? { directoryTree } : {}),
        scrollY: window.scrollY,
        gameId,
        ...(anchorTop !== undefined ? { anchorTop } : {}),
        viewMode: current.viewMode,
      });
    },
    [containerRef],
  );

  useEffect(() => {
    if (!enabled) {
      return;
    }
    return registerActiveScrollCapture(() => {
      const current = latestRef.current;
      if (!current.page || !current.page.items.length) {
        return;
      }
      const viewportAnchor = findViewportAnchor(containerRef.current, "data-window-item");
      const fallbackId = extractListGameId(current.page.items[0]) ?? "";
      const targetId = viewportAnchor?.id ?? fallbackId;
      if (!targetId) {
        return;
      }
      captureForGame(targetId, viewportAnchor?.top);
    });
  }, [enabled, containerRef, captureForGame]);

  return useCallback((gameId: string) => captureForGame(gameId), [captureForGame]);
}

/** Coordinates saving scroll before leaving /library directory landing and restoring on return. */
export function useDirectoryLandingScroll(showDirectoryLanding: boolean) {
  const wasLandingRef = useRef(showDirectoryLanding);
  useLayoutEffect(() => {
    if (wasLandingRef.current && !showDirectoryLanding) {
      window.scrollTo(0, 0);
    }
    wasLandingRef.current = showDirectoryLanding;
  }, [showDirectoryLanding]);

  const captureBeforeLeave = useCallback(
    (directoryId = "") => {
      if (!showDirectoryLanding) {
        return;
      }
      const viewportAnchor =
        !directoryId && typeof document !== "undefined"
          ? findViewportAnchor(document.body, "data-directory-id")
          : null;
      const targetId = directoryId || viewportAnchor?.id || "";
      const anchorTop = directoryId
        ? typeof document !== "undefined"
          ? measureAnchorTop(document.body, "data-directory-id", directoryId)
          : undefined
        : viewportAnchor?.top;
      saveDirectoryLandingScroll({
        scrollY: window.scrollY,
        directoryId: targetId,
        viewportWidth: window.innerWidth,
        ...(anchorTop !== undefined ? { anchorTop } : {}),
      });
    },
    [showDirectoryLanding],
  );

  useEffect(() => {
    if (!showDirectoryLanding) {
      return;
    }
    return registerActiveScrollCapture(() => captureBeforeLeave(""));
  }, [showDirectoryLanding, captureBeforeLeave]);

  const prepareReturnToLanding = useCallback(() => {
    if (hasDirectoryLandingScrollSnapshot()) {
      requestDirectoryLandingScrollRestore();
    } else {
      window.scrollTo(0, 0);
    }
  }, []);

  return { captureBeforeLeave, prepareReturnToLanding };
}

/** Restores the mobile /library directory landing scroll position once cards are rendered. */
export function useDirectoryLandingScrollRestore({
  ready,
  loading,
  containerRef,
}: {
  ready: boolean;
  loading: boolean;
  containerRef: RefObject<HTMLElement | null>;
}) {
  const [restoreTarget] = useState<DirectoryLandingScrollSnapshot | null>(() =>
    peekDirectoryLandingScrollRestore(),
  );
  const finishedRef = useRef(false);

  useLayoutEffect(() => {
    if (!restoreTarget || finishedRef.current || !ready) {
      return;
    }
    return scheduleScrollRestore(
      () => applyDirectoryLandingScroll(restoreTarget, containerRef.current),
      () => {
        finishedRef.current = true;
        finishDirectoryLandingScrollRestore();
      },
    );
  }, [restoreTarget, ready, containerRef]);

  useEffect(() => {
    if (!restoreTarget || (!loading && !ready)) {
      finishedRef.current = true;
      finishDirectoryLandingScrollRestore();
    }
  }, [restoreTarget, loading, ready]);
}

/** Saves and restores scroll position for non-windowed routes (e.g. Home) on return navigation. */
export function useRouteScrollRestore(href: string, ready: boolean) {
  const [restoreTarget] = useState<RouteScrollSnapshot | null>(() => peekRouteScrollRestore(href));
  const finishedRef = useRef(false);

  useEffect(
    () =>
      registerActiveScrollCapture(() => {
        saveRouteScrollSnapshot(href, window.scrollY);
      }),
    [href],
  );

  useLayoutEffect(() => {
    if (!restoreTarget || finishedRef.current || !ready) {
      return;
    }
    return scheduleScrollRestore(
      () => {
        window.scrollTo(0, restoreTarget.scrollY);
        return true;
      },
      () => {
        finishedRef.current = true;
        finishRouteScrollRestore(restoreTarget.href);
      },
    );
  }, [restoreTarget, ready]);

  useEffect(() => {
    if (!restoreTarget) {
      finishRouteScrollRestore(href);
    }
  }, [href, restoreTarget]);
}
