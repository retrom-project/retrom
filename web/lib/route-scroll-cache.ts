export type DirectoryLandingScrollSnapshot = {
  scrollY: number;
  directoryId: string;
  viewportWidth?: number;
  anchorTop?: number;
};

export type DirectoryTreeScrollSnapshot = {
  scrollTop: number;
  anchorDirectoryId?: string;
  anchorOffset?: number;
  collapsedGroups?: string[];
  filterText?: string;
};

export type RouteScrollSnapshot = {
  href: string;
  scrollY: number;
};

const MAX_ROUTE_SNAPSHOTS = 6;
const DIRECTORY_LANDING_STORAGE_KEY = "retrom.libraryLandingScroll.snapshot";
const ROUTE_SCROLL_STORAGE_KEY = "retrom.routeScroll.snapshot";

const routeSnapshots = new Map<string, RouteScrollSnapshot>();
let pendingRouteRestoreHref: string | null = null;
let directoryLandingSnapshot: DirectoryLandingScrollSnapshot | null = null;
let pendingDirectoryLandingRestore = false;
let activeScrollCapture: (() => void) | null = null;

export function normalizeScrollHref(href: string): string {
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

export function normalizeAnchorTop(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : undefined;
}

function normalizeCollapsedGroups(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const unique = new Set<string>();
  for (const item of value) {
    if (typeof item === "string" && item.length > 0) {
      unique.add(item);
    }
  }
  return unique.size > 0 ? [...unique] : undefined;
}

export function normalizeDirectoryTreeSnapshot(
  value: unknown,
): DirectoryTreeScrollSnapshot | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.scrollTop !== "number" || !Number.isFinite(record.scrollTop)) {
    return undefined;
  }
  const anchorDirectoryId =
    typeof record.anchorDirectoryId === "string" && record.anchorDirectoryId.length > 0
      ? record.anchorDirectoryId
      : undefined;
  const anchorOffset = normalizeAnchorTop(record.anchorOffset);
  const collapsedGroups = normalizeCollapsedGroups(record.collapsedGroups);
  const filterText =
    typeof record.filterText === "string" && record.filterText.length > 0
      ? record.filterText
      : undefined;
  return {
    scrollTop: Math.max(0, Math.round(record.scrollTop)),
    ...(anchorDirectoryId ? { anchorDirectoryId } : {}),
    ...(anchorOffset !== undefined ? { anchorOffset } : {}),
    ...(collapsedGroups ? { collapsedGroups } : {}),
    ...(filterText ? { filterText } : {}),
  };
}

export function readSessionJson(key: string): unknown {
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

export function writeSessionJson(key: string, value: unknown) {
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

function isRouteScrollSnapshot(parsed: unknown): parsed is RouteScrollSnapshot {
  if (typeof parsed !== "object" || parsed === null) {
    return false;
  }
  const record = parsed as Record<string, unknown>;
  return (
    typeof record.href === "string" &&
    typeof record.scrollY === "number" &&
    Number.isFinite(record.scrollY)
  );
}

function readPersistedRouteScroll(): RouteScrollSnapshot | null {
  const parsed = readSessionJson(ROUTE_SCROLL_STORAGE_KEY);
  if (!isRouteScrollSnapshot(parsed)) {
    return null;
  }
  return {
    href: normalizeScrollHref(parsed.href),
    scrollY: Math.max(0, parsed.scrollY),
  };
}

export function saveRouteScrollSnapshot(href: string, scrollY: number) {
  const key = normalizeScrollHref(href);
  const normalized: RouteScrollSnapshot = {
    href: key,
    scrollY: Math.max(0, Math.round(scrollY)),
  };
  routeSnapshots.delete(key);
  routeSnapshots.set(key, normalized);
  while (routeSnapshots.size > MAX_ROUTE_SNAPSHOTS) {
    const oldest = routeSnapshots.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    routeSnapshots.delete(oldest);
  }
  writeSessionJson(ROUTE_SCROLL_STORAGE_KEY, normalized);
}

export function hasRouteScrollSnapshot(href: string): boolean {
  const key = normalizeScrollHref(href);
  if (routeSnapshots.has(key)) {
    return true;
  }
  const persisted = readPersistedRouteScroll();
  return persisted !== null && persisted.href === key;
}

export function requestRouteScrollRestore(href: string) {
  const key = normalizeScrollHref(href);
  if (hasRouteScrollSnapshot(key)) {
    pendingRouteRestoreHref = key;
  }
}

export function syncRouteScrollPopstate(href: string) {
  const key = normalizeScrollHref(href);
  pendingRouteRestoreHref = hasRouteScrollSnapshot(key) ? key : null;
  pendingDirectoryLandingRestore = key === "/library" && hasDirectoryLandingScrollSnapshot();
}

export function peekRouteScrollRestore(href: string): RouteScrollSnapshot | null {
  const key = normalizeScrollHref(href);
  if (pendingRouteRestoreHref !== key) {
    return null;
  }
  const entry = routeSnapshots.get(key);
  if (entry) {
    return entry;
  }
  const persisted = readPersistedRouteScroll();
  return persisted && persisted.href === key ? persisted : null;
}

export function finishRouteScrollRestore(href: string) {
  const key = normalizeScrollHref(href);
  if (pendingRouteRestoreHref === key) {
    pendingRouteRestoreHref = null;
  }
}

export function saveDirectoryLandingScrollState(snapshot: DirectoryLandingScrollSnapshot) {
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

export function registerActiveScrollCapture(capture: () => void): () => void {
  activeScrollCapture = capture;
  return () => {
    if (activeScrollCapture === capture) {
      activeScrollCapture = null;
    }
  };
}

export function captureActiveScrollSnapshot() {
  activeScrollCapture?.();
}

export function clearRouteAndLandingScrollCache() {
  routeSnapshots.clear();
  pendingRouteRestoreHref = null;
  directoryLandingSnapshot = null;
  pendingDirectoryLandingRestore = false;
  writeSessionJson(DIRECTORY_LANDING_STORAGE_KEY, null);
  writeSessionJson(ROUTE_SCROLL_STORAGE_KEY, null);
}
