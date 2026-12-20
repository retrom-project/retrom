"use client";
import { useEffect, useState, type RefObject } from "react";

const TOP_ANCHOR_PX = 160;
const SAME_ROW_TOLERANCE_PX = 4;

/** Tracks which letter anchor is closest to the top of the viewport while scrolling. */
export function useActiveLetter(
  enabled: boolean,
  fallbackLetter: string,
  containerRef: RefObject<HTMLElement | null>,
  revision: string,
): string {
  const [observed, setObserved] = useState("");

  useEffect(() => {
    if (!enabled) {
      return;
    }
    let frame = 0;
    const measure = () => {
      frame = 0;
      const root = containerRef.current;
      if (!root) {
        return;
      }
      const headings = root.querySelectorAll<HTMLElement>("[data-letter-heading]");
      let active = "";
      let activeRowTop: number | null = null;
      for (const heading of headings) {
        const letter = heading.dataset.letterHeading ?? "";
        if (!letter) {
          continue;
        }
        const rect = heading.getBoundingClientRect();
        if (!active) {
          active = letter;
          activeRowTop = rect.top;
          if (rect.top > TOP_ANCHOR_PX) {
            break;
          }
          continue;
        }
        if (rect.top > TOP_ANCHOR_PX) {
          break;
        }
        const sameRow = activeRowTop !== null && Math.abs(rect.top - activeRowTop) <= SAME_ROW_TOLERANCE_PX;
        if (sameRow && (rect.bottom > TOP_ANCHOR_PX || rect.height === 0)) {
          continue;
        }
        active = letter;
        activeRowTop = rect.top;
      }
      if (active) {
        setObserved(active);
      }
    };
    const schedule = () => {
      if (!frame) {
        frame = window.requestAnimationFrame(measure);
      }
    };
    schedule();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    return () => {
      if (frame) {
        window.cancelAnimationFrame(frame);
      }
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [enabled, containerRef, revision]);

  if (!enabled) {
    return "";
  }
  return observed || fallbackLetter;
}
