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
  fallbackGameId?: string;
  anchorTop?: number;
  viewMode: "grid" | "list";
};

export type PersistedListPosition = {
  href: string;
  base: number;
  loadedCount: number;
  scrollY: number;
  gameId: string;
  fallbackGameId?: string;
  anchorTop?: number;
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
      fallbackGameId?: string;
      anchorTop?: number;
      viewMode: "grid" | "list";
    }
  | {
      kind: "reload";
      href: string;
      offset: number;
      count: number;
      scrollY: number;
      gameId: string;
      fallbackGameId?: string;
      anchorTop?: number;
      viewMode: "grid" | "list";
    };

export type DirectoryLandingScrollSnapshot = {
  scrollY: number;
  directoryId: string;
  viewportWidth?: number;
  anchorTop?: number;
};

const MAX_SNAPSHOTS = 3;
const MAX_FALLBACK_RELOAD_COUNT = 720;
const STORAGE_KEY = "retrom.listScroll.snapshot";
const DIRECTORY_LANDING_STORAGE_KEY = "retrom.libraryLandingScroll.snapshot";

const snapshots = new Map<string, ListScrollSnapshot>();
const cacheListeners = new Set<() => void>();
let pendingRestoreHref: string | null = null;
let directoryLandingSnapshot: DirectoryLandingScrollSnapshot | null = null;
let pendingDirectoryLandingRestore = false;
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

function normalizeAnchorTop(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : undefined;
}

function isPersistedPosition(parsed: unknown): parsed is PersistedListPosition {
  if (typeof parsed !== "object" || parsed === null) {
    return false;
  }
  const record = parsed as Record<string, unknown>;
  const validStrings =
    typeof record.href === "string" &&
    typeof record.gameId === "string" &&
    (record.fallbackGameId === undefined || typeof record.fallbackGameId === "string");
  const validNumbers =
    typeof record.base === "number" &&
    typeof record.loadedCount === "number" &&
    typeof record.scrollY === "number" &&
    (record.anchorTop === undefined ||
      (typeof record.anchorTop === "number" && Number.isFinite(record.anchorTop)));
  const validViewMode = record.viewMode === "grid" || record.viewMode === "list";
  return validStrings && validNumbers && validViewMode;
}

function readSessionJson(key: string): unknown {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

function writeSessionJson(key: string, value: unknown) {
  if (typeof window === "undefined") {
    return;
  }
  try {
    if (value === null) {
      window.sessionStorage.removeItem(key);
    } else {
      window.sessionStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // Ignore storage quota or private browsing restrictions.
  }
}

function readPersistedPosition(): PersistedListPosition | null {
  const parsed = readSessionJson(STORAGE_KEY);
  if (!isPersistedPosition(parsed)) {
    return null;
  }
  const anchorTop = normalizeAnchorTop(parsed.anchorTop);
  return {
    href: normalizeListHref(parsed.href),
    base: Math.max(0, Math.floor(parsed.base)),
    loadedCount: Math.max(0, Math.floor(parsed.loadedCount)),
    scrollY: Math.max(0, parsed.scrollY),
    gameId: parsed.gameId,
    ...(parsed.fallbackGameId ? { fallbackGameId: parsed.fallbackGameId } : {}),
    ...(anchorTop !== undefined ? { anchorTop } : {}),
    viewMode: parsed.viewMode,
  };
}

function writePersistedPosition(position: PersistedListPosition | null) {
  writeSessionJson(STORAGE_KEY, position);
}

function isDirectoryLandingSnapshot(parsed: unknown): parsed is DirectoryLandingScrollSnapshot {
  if (typeof parsed !== "object" || parsed === null) {
    return false;
  }
  const record = parsed as Record<string, unknown>;
  const validWidth =
    record.viewportWidth === undefined ||
    (typeof record.viewportWidth === "number" &&
      Number.isFinite(record.viewportWidth) &&
      record.viewportWidth > 0);
  const validAnchor =
    record.anchorTop === undefined ||
    (typeof record.anchorTop === "number" && Number.isFinite(record.anchorTop));
  return (
    typeof record.scrollY === "number" &&
    Number.isFinite(record.scrollY) &&
    typeof record.directoryId === "string" &&
    validWidth &&
    validAnchor
  );
}

function readPersistedDirectoryLanding(): DirectoryLandingScrollSnapshot | null {
  const parsed = readSessionJson(DIRECTORY_LANDING_STORAGE_KEY);
  if (!isDirectoryLandingSnapshot(parsed)) {
    return null;
  }
  const anchorTop = normalizeAnchorTop(parsed.anchorTop);
  return {
    scrollY: Math.max(0, parsed.scrollY),
    directoryId: parsed.directoryId,
    viewportWidth: parsed.viewportWidth,
    ...(anchorTop !== undefined ? { anchorTop } : {}),
  };
}

function handlePopState() {
  if (typeof window === "undefined") {
    return;
  }
  const href = normalizeListHref(`${window.location.pathname}${window.location.search}`);
  pendingRestoreHref = hasListScrollSnapshot(href) ? href : null;
  pendingDirectoryLandingRestore = href === "/library" && hasDirectoryLandingScrollSnapshot();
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
  const anchorTop = normalizeAnchorTop(snapshot.anchorTop);
  const fallbackGameId =
    snapshot.fallbackGameId || findNeighborGameId(snapshot.page.items, snapshot.gameId);
  const normalized: ListScrollSnapshot<P, L> = {
    ...snapshot,
    href: key,
    scrollY: Math.max(0, snapshot.scrollY),
    ...(fallbackGameId ? { fallbackGameId } : {}),
    ...(anchorTop !== undefined ? { anchorTop } : {}),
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
    ...(fallbackGameId ? { fallbackGameId } : {}),
    ...(anchorTop !== undefined ? { anchorTop } : {}),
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
      ...(entry.fallbackGameId ? { fallbackGameId: entry.fallbackGameId } : {}),
      ...(entry.anchorTop !== undefined ? { anchorTop: entry.anchorTop } : {}),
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
      ...(persisted.fallbackGameId ? { fallbackGameId: persisted.fallbackGameId } : {}),
      ...(persisted.anchorTop !== undefined ? { anchorTop: persisted.anchorTop } : {}),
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

function extractGameId(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const record = value as { id?: unknown; game?: { id?: unknown } };
  if (record.game && typeof record.game.id === "string") {
    return record.game.id;
  }
  if (typeof record.id === "string") {
    return record.id;
  }
  return undefined;
}

function findNeighborGameId(items: readonly unknown[], gameId: string): string | undefined {
  const index = items.findIndex((item) => extractGameId(item) === gameId);
  if (index < 0) {
    return undefined;
  }
  for (let i = index + 1; i < items.length; i += 1) {
    const candidate = extractGameId(items[i]);
    if (candidate && candidate !== gameId) {
      return candidate;
    }
  }
  for (let i = index - 1; i >= 0; i -= 1) {
    const candidate = extractGameId(items[i]);
    if (candidate && candidate !== gameId) {
      return candidate;
    }
  }
  return undefined;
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
  let fallbackGameId = entry.fallbackGameId;
  if (fallbackGameId === gameId) {
    fallbackGameId = findNeighborGameId(entry.page.items, gameId);
    if (fallbackGameId === entry.gameId) {
      fallbackGameId = findNeighborGameId(nextItems, entry.gameId);
    }
  }
  return {
    ...entry,
    fallbackGameId,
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

export function saveDirectoryLandingScroll(snapshot: DirectoryLandingScrollSnapshot) {
  ensureListScrollPopstateListener();
  const anchorTop = normalizeAnchorTop(snapshot.anchorTop);
  const normalized: DirectoryLandingScrollSnapshot = {
    scrollY: Math.max(0, snapshot.scrollY),
    directoryId: snapshot.directoryId,
    viewportWidth:
      typeof snapshot.viewportWidth === "number" &&
      Number.isFinite(snapshot.viewportWidth) &&
      snapshot.viewportWidth > 0
        ? snapshot.viewportWidth
        : undefined,
    ...(anchorTop !== undefined ? { anchorTop } : {}),
  };
  directoryLandingSnapshot = normalized;
  pendingDirectoryLandingRestore = false;
  writeSessionJson(DIRECTORY_LANDING_STORAGE_KEY, normalized);
}

export function hasDirectoryLandingScrollSnapshot(): boolean {
  return directoryLandingSnapshot !== null || readPersistedDirectoryLanding() !== null;
}

export function requestDirectoryLandingScrollRestore() {
  if (hasDirectoryLandingScrollSnapshot()) {
    pendingDirectoryLandingRestore = true;
  }
}

export function peekDirectoryLandingScrollRestore(): DirectoryLandingScrollSnapshot | null {
  if (!pendingDirectoryLandingRestore) {
    return null;
  }
  return directoryLandingSnapshot ?? readPersistedDirectoryLanding();
}

export function finishDirectoryLandingScrollRestore() {
  pendingDirectoryLandingRestore = false;
}

export function clearListScrollCache() {
  snapshots.clear();
  pendingRestoreHref = null;
  directoryLandingSnapshot = null;
  pendingDirectoryLandingRestore = false;
  writePersistedPosition(null);
  writeSessionJson(DIRECTORY_LANDING_STORAGE_KEY, null);
  notifyCacheListeners();
}
