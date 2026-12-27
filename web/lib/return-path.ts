"use client";
import { useSyncExternalStore } from "react";

const disallowedPrefixes = ["/login", "/setup", "/register", "/reset-password", "/play/"];
const STORAGE_KEY = "retrom.gameDetail.returnTo";
let inAppGameReturn: { gameId: string; path: string } | null = null;

/** Accepts only same-origin absolute paths outside auth/player routes. */
export function safeReturnPath(value: string | null | undefined, fallback = "/library"): string {
  if (
    !value ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    /[\\\u0000-\u001f\u007f]/u.test(value)
  ) {
    return fallback;
  }
  const normalized = new URL(value, "https://retrom.invalid").pathname;
  if (
    disallowedPrefixes.some(
      (prefix) =>
        normalized === prefix ||
        normalized.startsWith(`${prefix}/`) ||
        (prefix.endsWith("/") && normalized.startsWith(prefix)),
    )
  ) {
    return fallback;
  }
  return value;
}

export function returnBackLabel(path: string): string {
  const pathname = new URL(path, "https://retrom.invalid").pathname;
  if (pathname === "/") {
    return "首页";
  }
  if (pathname === "/me") {
    return "我的";
  }
  if (pathname === "/rooms" || pathname.startsWith("/rooms/")) {
    return "联机";
  }
  if (pathname === "/favorites" || pathname.startsWith("/favorites/")) {
    return "我的收藏";
  }
  if (pathname === "/recent" || pathname.startsWith("/recent/")) {
    return "最近游玩";
  }
  if (pathname === "/saves" || pathname.startsWith("/saves/")) {
    return "我的存档";
  }
  if (pathname.startsWith("/games/")) {
    return "游戏详情";
  }
  return "游戏库";
}

export function rememberGameReturnPath(gameId: string, returnTo?: string) {
  if (!returnTo) {
    return;
  }
  const safe = safeReturnPath(returnTo, "");
  if (!safe) {
    return;
  }
  inAppGameReturn = { gameId, path: safe };
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ gameId, path: safe }));
  } catch {
    // Ignore storage restrictions in private browsing modes.
  }
}

export function canPopGameReturn(gameId: string, backHref: string): boolean {
  return (
    inAppGameReturn?.gameId === gameId &&
    inAppGameReturn.path === backHref &&
    typeof window !== "undefined" &&
    window.history.length > 1
  );
}

export function consumeInAppGameReturn(): void {
  inAppGameReturn = null;
}

export function readGameReturnPath(gameId: string, fallback = "/library"): string {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return fallback;
    }
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "gameId" in parsed &&
      "path" in parsed &&
      parsed.gameId === gameId &&
      typeof parsed.path === "string"
    ) {
      return safeReturnPath(parsed.path, fallback);
    }
  } catch {
    // Ignore malformed or restricted storage.
  }
  return fallback;
}

const noopSubscribe = () => () => {};

/** Resolves the safe return path for a game detail page without polluting the /games/:id URL. */
export function useGameReturnPath(gameId: string, explicitReturnTo?: string): string {
  const explicit = safeReturnPath(explicitReturnTo, "");
  const stored = useSyncExternalStore(
    noopSubscribe,
    () => readGameReturnPath(gameId, "/library"),
    () => "/library",
  );
  return explicit || stored;
}
