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
  finishDirectoryLandingScrollRestore,
  finishListScrollRestore,
  hasDirectoryLandingScrollSnapshot,
  hasListScrollSnapshot,
  peekDirectoryLandingScrollRestore,
  peekListScrollRestore,
  requestDirectoryLandingScrollRestore,
  saveDirectoryLandingScroll,
  saveListScrollSnapshot,
  subscribeListScrollCache,
  type DirectoryLandingScrollSnapshot,
  type ListScrollRestoreTarget,
} from "@/lib/list-scroll-cache";

type SyncOptions<P extends WindowedPage> = {
  restoreTarget: ListScrollRestoreTarget<P, TitleLetter> | null;
  href: string;
  viewMode: LibraryViewMode;
  enabled: boolean;
  page: P | null;
  letters?: readonly TitleLetter[];
  meta?: Record<string, unknown>;
  loading: boolean;
  containerRef: RefObject<HTMLElement | null>;
};

const USER_SCROLL_EVENTS: ReadonlyArray<keyof WindowEventMap> = [
  "wheel",
  "touchstart",
  "pointerdown",
  "keydown",
];

function findAttributeItem(root: HTMLElement | null, attribute: string, value: string): HTMLElement | null {
  if (!root || !value) {
    return null;
  }
  const escaped =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(value)
      : value.replace(/["\\]/gu, "\\$&");
  return root.querySelector<HTMLElement>(`[${attribute}="${escaped}"]`);
}

function scheduleScrollRestore(apply: () => void, onFinish: () => void) {
  apply();
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    onFinish();
  };
  for (const event of USER_SCROLL_EVENTS) {
    window.addEventListener(event, cancel, { passive: true, once: true });
  }
  let raf2 = 0;
  const raf1 = window.requestAnimationFrame(() => {
    if (cancelled) {
      return;
    }
    apply();
    raf2 = window.requestAnimationFrame(() => {
      if (!cancelled) {
        apply();
        onFinish();
      }
    });
  });
  return () => {
    cancelled = true;
    window.cancelAnimationFrame(raf1);
    if (raf2) {
      window.cancelAnimationFrame(raf2);
    }
    for (const event of USER_SCROLL_EVENTS) {
      window.removeEventListener(event, cancel);
    }
  };
}

function applyRestoreScroll(
  target: ListScrollRestoreTarget<WindowedPage, TitleLetter>,
  viewMode: LibraryViewMode,
  container: HTMLElement | null,
) {
  if (target.viewMode !== viewMode) {
    const card = findAttributeItem(container, "data-window-item", target.gameId);
    if (card && typeof card.scrollIntoView === "function") {
      card.scrollIntoView({ block: "center", behavior: "auto" });
      return;
    }
  }
  window.scrollTo(0, target.scrollY);
}

function applyDirectoryLandingScroll(
  target: DirectoryLandingScrollSnapshot,
  container: HTMLElement | null,
) {
  if (
    target.directoryId &&
    target.viewportWidth &&
    Math.abs(target.viewportWidth - window.innerWidth) > 40
  ) {
    const card = findAttributeItem(container, "data-directory-id", target.directoryId);
    if (card && typeof card.scrollIntoView === "function") {
      card.scrollIntoView({ block: "center", behavior: "auto" });
      return;
    }
  }
  window.scrollTo(0, target.scrollY);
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
  loading,
  containerRef,
}: SyncOptions<P>) {
  const finishedRef = useRef(false);
  const latestRef = useRef({ href, viewMode, page, letters, meta });
  useLayoutEffect(() => {
    latestRef.current = { href, viewMode, page, letters, meta };
  }, [href, viewMode, page, letters, meta]);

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

  return useCallback((gameId: string) => {
    const current = latestRef.current;
    if (!current.page || !current.page.items.length) {
      return;
    }
    saveListScrollSnapshot({
      href: current.href,
      page: current.page,
      letters: current.letters.length ? current.letters : undefined,
      meta: current.meta,
      scrollY: window.scrollY,
      gameId,
      viewMode: current.viewMode,
    });
  }, []);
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
      saveDirectoryLandingScroll({
        scrollY: window.scrollY,
        directoryId,
        viewportWidth: window.innerWidth,
      });
    },
    [showDirectoryLanding],
  );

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
