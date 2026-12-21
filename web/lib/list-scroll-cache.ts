export type CachedWindowPage<T = unknown> = {
  items: T[];
  total: number;
  offset: number;
  limit: number;
};

export type ListScrollSnapshot<P extends CachedWindowPage = CachedWindowPage, L = unknown> = {
  href: string;
  page: P;
  letters?: readonly L[];
  meta?: Record<string, unknown>;
  scrollY: number;
  gameId: string;
  viewMode: "grid" | "list";
};

export type PersistedListPosition = {
  href: string;
  base: number;
  loadedCount: number;
  scrollY: number;
  gameId: string;
  viewMode: "grid" | "list";
};

export type ListScrollRestoreTarget<P extends CachedWindowPage = CachedWindowPage, L = unknown> =
  | {
      kind: "snapshot";
      href: string;
      page: P;
      letters?: readonly L[];
      meta?: Record<string, unknown>;
      scrollY: number;
      gameId: string;
      viewMode: "grid" | "list";
    }
  | {
      kind: "reload";
      href: string;
      offset: number;
      count: number;
      scrollY: number;
      gameId: string;
      viewMode: "grid" | "list";
    };

const MAX_SNAPSHOTS = 3;
const MAX_FALLBACK_RELOAD_COUNT = 240;
const STORAGE_KEY = "retrom.listScroll.snapshot";

const snapshots = new Map<string, ListScrollSnapshot>();
const cacheListeners = new Set<() => void>();
let pendingRestoreHref: string | null = null;
let popstateBound = false;

function notifyCacheListeners() {
  for (const listener of cacheListeners) {
    listener();
  }
}

export function subscribeListScrollCache(listener: () => void) {
  cacheListeners.add(listener);
  return () => {
    cacheListeners.delete(listener);
  };
}

export function normalizeListHref(href: string): string {
  try {
    const url = new URL(href, "https://retrom.invalid");
    const entries = [...url.searchParams.entries()].sort(([aKey, aVal], [bKey, bVal]) =>
      aKey === bKey ? aVal.localeCompare(bVal) : aKey.localeCompare(bKey),
    );
    const params = new URLSearchParams(entries);
    const search = params.toString();
    return search ? `${url.pathname}?${search}` : url.pathname;
  } catch {
    return href;
  }
}

function isPersistedPosition(parsed: unknown): parsed is PersistedListPosition {
  if (typeof parsed !== "object" || parsed === null) {
    return false;
  }
  const record = parsed as Record<string, unknown>;
  const validStrings = typeof record.href === "string" && typeof record.gameId === "string";
  const validNumbers =
    typeof record.base === "number" &&
    typeof record.loadedCount === "number" &&
    typeof record.scrollY === "number";
  const validViewMode = record.viewMode === "grid" || record.viewMode === "list";
  return validStrings && validNumbers && validViewMode;
}

function readPersistedPosition(): PersistedListPosition | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isPersistedPosition(parsed)) {
      return null;
    }
    return {
      href: normalizeListHref(parsed.href),
      base: Math.max(0, Math.floor(parsed.base)),
      loadedCount: Math.max(0, Math.floor(parsed.loadedCount)),
      scrollY: Math.max(0, parsed.scrollY),
      gameId: parsed.gameId,
      viewMode: parsed.viewMode,
    };
  } catch {
    return null;
  }
}

function writePersistedPosition(position: PersistedListPosition | null) {
  if (typeof window === "undefined") {
    return;
  }
  try {
    if (!position) {
      window.sessionStorage.removeItem(STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(position));
    }
  } catch {
    // Ignore storage quota or private browsing restrictions.
  }
}

function handlePopState() {
  if (typeof window === "undefined") {
    return;
  }
  const href = normalizeListHref(`${window.location.pathname}${window.location.search}`);
  if (hasListScrollSnapshot(href)) {
    pendingRestoreHref = href;
  } else {
    pendingRestoreHref = null;
  }
}

export function ensureListScrollPopstateListener() {
  if (popstateBound || typeof window === "undefined") {
    return;
  }
  popstateBound = true;
  window.addEventListener("popstate", handlePopState, { capture: true });
}

ensureListScrollPopstateListener();

export function saveListScrollSnapshot<P extends CachedWindowPage, L = unknown>(
  snapshot: ListScrollSnapshot<P, L>,
) {
  ensureListScrollPopstateListener();
  const key = normalizeListHref(snapshot.href);
  const normalized: ListScrollSnapshot<P, L> = {
    ...snapshot,
    href: key,
    scrollY: Math.max(0, snapshot.scrollY),
  };
  snapshots.delete(key);
  snapshots.set(key, normalized);
  while (snapshots.size > MAX_SNAPSHOTS) {
    const oldest = snapshots.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    snapshots.delete(oldest);
  }
  writePersistedPosition({
    href: key,
    base: normalized.page.offset,
    loadedCount: normalized.page.items.length,
    scrollY: normalized.scrollY,
    gameId: normalized.gameId,
    viewMode: normalized.viewMode,
  });
  notifyCacheListeners();
}

export function hasListScrollSnapshot(href: string): boolean {
  const key = normalizeListHref(href);
  if (snapshots.has(key)) {
    return true;
  }
  const persisted = readPersistedPosition();
  return persisted !== null && persisted.href === key && persisted.loadedCount > 0;
}

export function requestListScrollRestore(href: string) {
  const key = normalizeListHref(href);
  if (hasListScrollSnapshot(key)) {
    pendingRestoreHref = key;
  }
}

export function peekListScrollRestore<P extends CachedWindowPage, L = unknown>(
  href: string,
): ListScrollRestoreTarget<P, L> | null {
  const key = normalizeListHref(href);
  if (pendingRestoreHref !== key) {
    return null;
  }
  const entry = snapshots.get(key) as ListScrollSnapshot<P, L> | undefined;
  if (entry) {
    return {
      kind: "snapshot",
      href: key,
      page: entry.page,
      letters: entry.letters,
      meta: entry.meta,
      scrollY: entry.scrollY,
      gameId: entry.gameId,
      viewMode: entry.viewMode,
    };
  }
  const persisted = readPersistedPosition();
  if (persisted && persisted.href === key && persisted.loadedCount > 0) {
    return {
      kind: "reload",
      href: key,
      offset: persisted.base,
      count: Math.min(persisted.loadedCount, MAX_FALLBACK_RELOAD_COUNT),
      scrollY: persisted.scrollY,
      gameId: persisted.gameId,
      viewMode: persisted.viewMode,
    };
  }
  return null;
}

export function finishListScrollRestore(href: string) {
  const key = normalizeListHref(href);
  if (pendingRestoreHref === key) {
    pendingRestoreHref = null;
  }
}

export function invalidateListScrollSnapshot(href: string) {
  const key = normalizeListHref(href);
  snapshots.delete(key);
  if (pendingRestoreHref === key) {
    pendingRestoreHref = null;
  }
  const persisted = readPersistedPosition();
  if (persisted?.href === key) {
    writePersistedPosition(null);
  }
  notifyCacheListeners();
}

function isFavoritesHref(href: string): boolean {
  return href === "/favorites" || href.startsWith("/favorites?");
}

function isGameRecord(value: unknown): value is { id: string; favorite?: boolean } {
  return typeof value === "object" && value !== null && "id" in value && typeof value.id === "string";
}

function matchesGameId(value: unknown, gameId: string): boolean {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as { id?: unknown; game?: { id?: unknown } };
  return record.id === gameId || record.game?.id === gameId;
}

function removeGameFromEntry(entry: ListScrollSnapshot, gameId: string): ListScrollSnapshot | null {
  const nextItems = entry.page.items.filter((item) => !matchesGameId(item, gameId));
  if (nextItems.length === entry.page.items.length) {
    return null;
  }
  const removed = entry.page.items.length - nextItems.length;
  return {
    ...entry,
    page: {
      ...entry.page,
      items: nextItems,
      total: Math.max(0, entry.page.total - removed),
    },
  };
}

function patchFavoriteInEntry(
  entry: ListScrollSnapshot,
  gameId: string,
  favorite: boolean,
): ListScrollSnapshot | null {
  let changed = false;
  const nextItems = entry.page.items.map((item) => {
    if (isGameRecord(item) && item.id === gameId) {
      changed = true;
      return { ...item, favorite };
    }
    return item;
  });
  return changed ? { ...entry, page: { ...entry.page, items: nextItems } } : null;
}

export function updateCachedListGameFavorite(gameId: string, favorite: boolean) {
  for (const [key, entry] of [...snapshots.entries()]) {
    if (isFavoritesHref(key)) {
      if (favorite) {
        snapshots.delete(key);
        continue;
      }
      const next = removeGameFromEntry(entry, gameId);
      if (next) {
        snapshots.set(key, next);
      }
      continue;
    }
    const next = patchFavoriteInEntry(entry, gameId, favorite);
    if (next) {
      snapshots.set(key, next);
    }
  }
}

export function removeCachedListGame(gameId: string) {
  for (const [key, entry] of [...snapshots.entries()]) {
    const next = removeGameFromEntry(entry, gameId);
    if (next) {
      snapshots.set(key, next);
    }
  }
}

export function clearListScrollCache() {
  snapshots.clear();
  pendingRestoreHref = null;
  writePersistedPosition(null);
  notifyCacheListeners();
}
