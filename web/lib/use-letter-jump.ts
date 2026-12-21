"use client";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { TitleLetter } from "./letter-sections";
import { useActiveLetter } from "./use-active-letter";

type JumpOptions = {
  enabled: boolean;
  letters: readonly TitleLetter[];
  firstItemLetter: string;
  base: number;
  itemCount: number;
  containerRef: RefObject<HTMLElement | null>;
  moveTo: (offset: number) => Promise<number | null>;
  onOffsetChange?: (offset: number) => void;
};

const JUMP_HIGHLIGHT_MS = 1600;

/** Coordinates letter-index jumps, scroll alignment, and active-letter highlighting for windowed lists. */
export function useLetterJump({
  enabled,
  letters,
  firstItemLetter,
  base,
  itemCount,
  containerRef,
  moveTo,
  onOffsetChange,
}: JumpOptions) {
  const [pinnedLetter, setPinnedLetter] = useState("");
  const [highlight, setHighlight] = useState<{ letter: string; seq: number }>({ letter: "", seq: 0 });
  const pendingScroll = useRef<string | null>(null);
  const pinnedUntil = useRef(0);
  const highlightTimer = useRef<number | null>(null);
  const revision = `${base}:${itemCount}:${firstItemLetter}`;
  const observed = useActiveLetter(enabled && letters.length >= 2, firstItemLetter, containerRef, revision);

  const flashHighlight = useCallback((letter: string) => {
    if (highlightTimer.current !== null) {
      window.clearTimeout(highlightTimer.current);
      highlightTimer.current = null;
    }
    if (!letter) {
      setHighlight((prev) => ({ letter: "", seq: prev.seq }));
      return;
    }
    setHighlight((prev) => ({ letter, seq: prev.seq + 1 }));
    highlightTimer.current = window.setTimeout(() => {
      highlightTimer.current = null;
      setHighlight((prev) => ({ letter: "", seq: prev.seq }));
    }, JUMP_HIGHLIGHT_MS);
  }, []);

  useEffect(() => () => {
    if (highlightTimer.current !== null) {
      window.clearTimeout(highlightTimer.current);
      highlightTimer.current = null;
    }
  }, []);

  useEffect(() => {
    if (!pinnedLetter) {
      return;
    }
    const clearOnManualScroll = () => {
      if (Date.now() >= pinnedUntil.current) {
        setPinnedLetter("");
      }
    };
    window.addEventListener("scroll", clearOnManualScroll, { passive: true });
    return () => window.removeEventListener("scroll", clearOnManualScroll);
  }, [pinnedLetter]);

  useEffect(() => {
    const targetLetter = pendingScroll.current;
    if (!targetLetter || !containerRef.current) {
      return;
    }
    const heading = findLetterHeading(containerRef.current, targetLetter);
    if (!heading && targetLetter !== "__top__") {
      return;
    }
    pendingScroll.current = null;
    pinnedUntil.current = Date.now() + 200;
    alignTarget(containerRef.current, heading, targetLetter === "__top__");
  }, [base, itemCount, containerRef]);

  const jumpToLetter = useCallback(async (offset: number, letter: string) => {
    setPinnedLetter(letter);
    pinnedUntil.current = Date.now() + 400;
    pendingScroll.current = letter || "__top__";
    const index = await moveTo(offset);
    if (index === null) {
      pendingScroll.current = null;
      return;
    }
    onOffsetChange?.(offset);
    flashHighlight(letter);
    if (containerRef.current) {
      const target = index === 0 || !letter
        ? null
        : findLetterHeading(containerRef.current, letter);
      if (index === 0 || !letter || target) {
        pendingScroll.current = null;
        pinnedUntil.current = Date.now() + 200;
        alignTarget(containerRef.current, target, index === 0 || !letter);
      }
    }
  }, [moveTo, onOffsetChange, containerRef, flashHighlight]);

  return {
    activeLetter: pinnedLetter || observed || firstItemLetter,
    highlightedLetter: enabled ? highlight.letter : "",
    highlightPhase: (highlight.seq % 2) as 0 | 1,
    jumpToLetter,
  };
}

function findLetterHeading(root: HTMLElement, letter: string): HTMLElement | null {
  const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(letter)
    : letter.replace(/["\\]/gu, "\\$&");
  return root.querySelector<HTMLElement>(`[data-letter-heading="${escaped}"]`);
}

function alignTarget(container: HTMLElement, heading: HTMLElement | null, isWindowStart: boolean) {
  const target = isWindowStart ? container : (heading ?? container);
  if (typeof target.scrollIntoView !== "function") {
    return;
  }
  if (isWindowStart) {
    const top = container.getBoundingClientRect().top;
    // If the top of the collection is already comfortably visible below the toolbar, avoid jarring scroll jumps.
    if (top >= 64 && top <= Math.max(360, window.innerHeight * 0.45)) {
      return;
    }
  }
  target.scrollIntoView({ block: "start", behavior: "auto" });
}
