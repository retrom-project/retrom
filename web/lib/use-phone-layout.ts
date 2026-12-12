"use client";
import { useSyncExternalStore } from "react";
const phoneQuery =
  "(max-width: 767px), (pointer: coarse) and (max-width: 1023px) and (max-height: 767px)";
function subscribe(listener: () => void) {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const query = window.matchMedia(phoneQuery);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}
export function usePhoneLayout() {
  return useSyncExternalStore(
    subscribe,
    () => typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(phoneQuery).matches
      : false,
    () => false,
  );
}
