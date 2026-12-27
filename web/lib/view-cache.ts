import type { HomeData } from "@/features/home/home-data";
import type { Schema } from "@/lib/api/types";

type DiscoverScope = "phone" | "desktop";

type ViewCacheState = {
  home: HomeData | null;
  directories: Schema<"DirectoryList"> | null;
  tags: Schema<"TagList"> | null;
  discover: Record<DiscoverScope, Schema<"GamePage"> | null>;
  rooms: Schema<"RoomList"> | null;
};

const cache: ViewCacheState = {
  home: null,
  directories: null,
  tags: null,
  discover: { phone: null, desktop: null },
  rooms: null,
};

export function getCachedHome(): HomeData | null {
  return cache.home;
}

export function setCachedHome(data: HomeData) {
  cache.home = data;
  cache.directories = { items: data.directories };
}

export function getCachedDirectories(): Schema<"DirectoryList"> | null {
  return cache.directories;
}

export function setCachedDirectories(data: Schema<"DirectoryList">) {
  cache.directories = data;
}

export function getCachedTags(): Schema<"TagList"> | null {
  return cache.tags;
}

export function setCachedTags(data: Schema<"TagList">) {
  cache.tags = data;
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

export function clearViewCache() {
  cache.home = null;
  cache.directories = null;
  cache.tags = null;
  cache.discover.phone = null;
  cache.discover.desktop = null;
  cache.rooms = null;
}
