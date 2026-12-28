"use client";
import { useSyncExternalStore } from "react";

const mobileEditBlockedQuery = "(max-width: 767px), (hover: none) and (pointer: coarse)";

function subscribe(onChange: () => void) {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const query = window.matchMedia(mobileEditBlockedQuery);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function getSnapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return !window.matchMedia(mobileEditBlockedQuery).matches;
}

/** Editing input profiles is desktop-only in V1; mobile auto-applies PC-saved profiles read-only. */
export function useInputProfileEditable(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}
