"use client";

export function hapticTick(pattern: number | number[] = 10): void {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return;
  }
  if (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    return;
  }
  if (typeof navigator.vibrate === "function") {
    try {
      navigator.vibrate(pattern);
    } catch {
      // Ignore vibration failures in restricted browsing contexts.
    }
  }
}
