"use client";
import { useSyncExternalStore } from "react";
import { AppIcon } from "@/components/app-icon";

function subscribeScroll(callback: () => void) {
  window.addEventListener("scroll", callback, { passive: true });
  window.addEventListener("resize", callback, { passive: true });
  return () => {
    window.removeEventListener("scroll", callback);
    window.removeEventListener("resize", callback);
  };
}

function readScrolledPastPage() {
  const threshold = Math.max(400, Math.round(window.innerHeight * 0.9));
  return window.scrollY > threshold;
}

/** Floating bottom-right mobile action button that appears after scrolling past one viewport height. */
export function MobileBackToTop({ enabled }: { enabled: boolean }) {
  const visible = useSyncExternalStore(subscribeScroll, readScrolledPastPage, () => false);

  if (!enabled || !visible) {
    return null;
  }

  function handleClick() {
    const reduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
  }

  return (
    <button
      type="button"
      className="mobile-back-to-top"
      aria-label="返回顶部"
      title="返回顶部"
      onClick={handleClick}
    >
      <AppIcon name="arrow-up" />
    </button>
  );
}
