"use client";
import { useEffect, useState, type RefObject } from "react";

const TOP_ANCHOR_PX = 160;

/** Tracks which letter section heading is closest to the top of the viewport while scrolling. */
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
      for (const heading of headings) {
        const letter = heading.dataset.letterHeading ?? "";
        if (!letter) {
          continue;
        }
        if (!active || heading.getBoundingClientRect().top <= TOP_ANCHOR_PX) {
          active = letter;
        } else {
          break;
        }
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
