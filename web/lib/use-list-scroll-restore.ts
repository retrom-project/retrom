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
  finishListScrollRestore,
  hasListScrollSnapshot,
  peekListScrollRestore,
  saveListScrollSnapshot,
  subscribeListScrollCache,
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

function findGameItem(root: HTMLElement | null, gameId: string): HTMLElement | null {
  if (!root || !gameId) {
    return null;
  }
  const escaped =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(gameId)
      : gameId.replace(/["\\]/gu, "\\$&");
  return root.querySelector<HTMLElement>(`[data-window-item="${escaped}"]`);
}

function applyRestoreScroll(
  target: ListScrollRestoreTarget<WindowedPage, TitleLetter>,
  viewMode: LibraryViewMode,
  container: HTMLElement | null,
) {
  if (target.viewMode !== viewMode) {
    const card = findGameItem(container, target.gameId);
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
    applyRestoreScroll(restoreTarget, viewMode, containerRef.current);

    let cancelled = false;
    const cancel = () => {
      cancelled = true;
      finishedRef.current = true;
      finishListScrollRestore(restoreTarget.href);
    };
    for (const event of USER_SCROLL_EVENTS) {
      window.addEventListener(event, cancel, { passive: true, once: true });
    }

    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      if (cancelled) {
        return;
      }
      applyRestoreScroll(restoreTarget, viewMode, containerRef.current);
      raf2 = window.requestAnimationFrame(() => {
        if (!cancelled) {
          applyRestoreScroll(restoreTarget, viewMode, containerRef.current);
          finishedRef.current = true;
          finishListScrollRestore(restoreTarget.href);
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
