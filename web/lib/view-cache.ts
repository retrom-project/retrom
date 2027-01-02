import type { HomeData } from "@/features/home/home-data";
import type { Game, Schema } from "@/lib/api/types";

type DiscoverScope = "phone" | "desktop";

type CacheScope = {
  userId: string;
  allowNsfw: boolean;
};

type PersistedSnapshot = CacheScope & {
  savedAtMs: number;
  home: HomeData | null;
  directories: Schema<"DirectoryList"> | null;
};

export type FavoriteFoldersSummary = {
  folders: Schema<"FavoriteFolder">[];
  total: number;
  unclassified: number;
};

type ViewCacheState = {
  home: HomeData | null;
  directories: Schema<"DirectoryList"> | null;
  tags: Schema<"TagList"> | null;
  searchCapabilities: Schema<"SearchCapabilities"> | null;
  discover: Record<DiscoverScope, Schema<"GamePage"> | null>;
  rooms: Schema<"RoomList"> | null;
  recent: Schema<"RecentPage"> | null;
  saves: Schema<"SavePage"> | null;
  savesLatest: Schema<"SavePage"> | null;
  favoriteFolders: FavoriteFoldersSummary | null;
};

const STORAGE_KEY = "retrom.viewCache.v1";
const PERSIST_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const DETAIL_CACHE_LIMIT = 16;

let activeScope: CacheScope | null = null;

const cache: ViewCacheState = {
  home: null,
  directories: null,
  tags: null,
  searchCapabilities: null,
  discover: { phone: null, desktop: null },
  rooms: null,
  recent: null,
  saves: null,
  savesLatest: null,
  favoriteFolders: null,
};

const gamePreviews = new Map<string, Game>();
const gameDetails = new Map<string, Schema<"GameDetail">>();

function getStorage(): Storage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function removePersistedSnapshot(): void {
  const storage = getStorage();
  if (!storage) {
    return;
  }
  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage removal errors in private/restricted contexts.
  }
}

function readPersistedSnapshot(): PersistedSnapshot | null {
  const storage = getStorage();
  if (!storage) {
    return null;
  }
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof (parsed as PersistedSnapshot).userId !== "string" ||
      typeof (parsed as PersistedSnapshot).allowNsfw !== "boolean" ||
      typeof (parsed as PersistedSnapshot).savedAtMs !== "number"
    ) {
      removePersistedSnapshot();
      return null;
    }
    const snapshot = parsed as PersistedSnapshot;
    if (Date.now() - snapshot.savedAtMs > PERSIST_MAX_AGE_MS || snapshot.savedAtMs > Date.now() + 60_000) {
      removePersistedSnapshot();
      return null;
    }
    return snapshot;
  } catch {
    removePersistedSnapshot();
    return null;
  }
}

function persistSnapshot(): void {
  if (!activeScope) {
    return;
  }
  const storage = getStorage();
  if (!storage) {
    return;
  }
  const payload: PersistedSnapshot = {
    userId: activeScope.userId,
    allowNsfw: activeScope.allowNsfw,
    savedAtMs: Date.now(),
    home: cache.home,
    directories: cache.directories,
  };
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota/storage write failures; in-memory cache still works.
  }
}

function clearMemoryCache(): void {
  cache.home = null;
  cache.directories = null;
  cache.tags = null;
  cache.searchCapabilities = null;
  cache.discover.phone = null;
  cache.discover.desktop = null;
  cache.rooms = null;
  cache.recent = null;
  cache.saves = null;
  cache.savesLatest = null;
  cache.favoriteFolders = null;
  gamePreviews.clear();
  gameDetails.clear();
}

function setBounded<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > DETAIL_CACHE_LIMIT) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    map.delete(oldest);
  }
}

export function syncViewCacheScope(userId: string | null, allowNsfw: boolean): void {
  if (!userId) {
    clearViewCache();
    return;
  }
  const scopeChanged =
    activeScope !== null &&
    (activeScope.userId !== userId || activeScope.allowNsfw !== allowNsfw);
  if (scopeChanged) {
    clearMemoryCache();
  }
  activeScope = { userId, allowNsfw };
  const snapshot = readPersistedSnapshot();
  if (!snapshot) {
    return;
  }
  if (snapshot.userId !== userId || snapshot.allowNsfw !== allowNsfw) {
    removePersistedSnapshot();
    return;
  }
  if (!cache.home && snapshot.home) {
    cache.home = snapshot.home;
  }
  if (!cache.directories && snapshot.directories) {
    cache.directories = snapshot.directories;
  }
}

export function getCachedHome(): HomeData | null {
  return cache.home;
}

export function setCachedHome(data: HomeData) {
  cache.home = data;
  cache.directories = { items: data.directories };
  persistSnapshot();
}

export function getCachedDirectories(): Schema<"DirectoryList"> | null {
  return cache.directories;
}

export function setCachedDirectories(data: Schema<"DirectoryList">) {
  cache.directories = data;
  persistSnapshot();
}

export function getCachedTags(): Schema<"TagList"> | null {
  return cache.tags;
}

export function setCachedTags(data: Schema<"TagList">) {
  cache.tags = data;
}

export function getCachedSearchCapabilities(): Schema<"SearchCapabilities"> | null {
  return cache.searchCapabilities;
}

export function setCachedSearchCapabilities(data: Schema<"SearchCapabilities">) {
  cache.searchCapabilities = data;
}

export function getCachedDiscover(scope: DiscoverScope): Schema<"GamePage"> | null {
  return cache.discover[scope];
}

export function setCachedDiscover(scope: DiscoverScope, data: Schema<"GamePage">) {
  cache.discover[scope] = data;
}

export function getCachedRooms(): Schema<"RoomList"> | null {
  return cache.rooms;
}

export function setCachedRooms(data: Schema<"RoomList">) {
  cache.rooms = data;
}

export function getCachedRecent(): Schema<"RecentPage"> | null {
  return cache.recent;
}

export function setCachedRecent(data: Schema<"RecentPage">) {
  cache.recent = data;
}

export function getCachedSaves(): Schema<"SavePage"> | null {
  return cache.saves;
}

export function setCachedSaves(data: Schema<"SavePage">) {
  cache.saves = data;
}

export function getCachedSavesLatest(): Schema<"SavePage"> | null {
  return cache.savesLatest;
}

export function setCachedSavesLatest(data: Schema<"SavePage">) {
  cache.savesLatest = data;
}

export function getCachedFavoriteFolders(): FavoriteFoldersSummary | null {
  return cache.favoriteFolders;
}

export function setCachedFavoriteFolders(data: FavoriteFoldersSummary) {
  cache.favoriteFolders = data;
}

export function seedGamePreview(game: Game): void {
  setBounded(gamePreviews, game.id, game);
}

export function getSeededGamePreview(gameId: string): Game | null {
  return gamePreviews.get(gameId) ?? null;
}

export function getCachedGameDetail(gameId: string): Schema<"GameDetail"> | null {
  return gameDetails.get(gameId) ?? null;
}

export function setCachedGameDetail(detail: Schema<"GameDetail">): void {
  setBounded(gameDetails, detail.game.id, detail);
  setBounded(gamePreviews, detail.game.id, detail.game);
}

export function updateCachedGameDetailFavorite(gameId: string, favorite: boolean): void {
  const detail = gameDetails.get(gameId);
  if (detail) {
    gameDetails.set(gameId, { ...detail, game: { ...detail.game, favorite } });
  }
  const preview = gamePreviews.get(gameId);
  if (preview) {
    gamePreviews.set(gameId, { ...preview, favorite });
  }
}

export function removeCachedGameDetail(gameId: string): void {
  gameDetails.delete(gameId);
  gamePreviews.delete(gameId);
}

export function clearViewCache() {
  activeScope = null;
  clearMemoryCache();
  removePersistedSnapshot();
}
