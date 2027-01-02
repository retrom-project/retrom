import { api, result } from "@/lib/api/client";
import { loadRuntimeCatalogSummary } from "@/lib/runtime-catalog";
import type { Schema } from "@/lib/api/types";

export type SearchMode = "lexical" | "hybrid" | "semantic";
export type LibrarySort = "title" | "recent" | "relevance";
export type GameSort = LibrarySort | "random";

export type GameQuery = {
  q: string;
  offset: number;
  limit: number;
  platformInstanceId?: string;
  platformId?: string;
  tagId?: string;
  tagIds?: string[];
  excludeTagIds?: string[];
  searchMode?: SearchMode;
  sort?: GameSort;
  folderId?: string;
  unclassified?: boolean;
};

export type LetterQuery = {
  q?: string;
  platformInstanceId?: string;
  platformId?: string;
  tagId?: string;
  tagIds?: string[];
  excludeTagIds?: string[];
  folderId?: string;
  unclassified?: boolean;
};

function nonEmptyList(values?: string[]): string[] | undefined {
  return values && values.length > 0 ? values : undefined;
}

function listSort(sort?: GameSort): LibrarySort | undefined {
  return sort === "random" ? undefined : sort;
}

export async function loadGames(
  kind: "library" | "favorites" | "admin" | "review",
  query: GameQuery,
  signal?: AbortSignal,
) {
  const base = {
    q: query.q,
    offset: query.offset,
    limit: query.limit,
    platformInstanceId: query.platformInstanceId,
    platformId: query.platformId,
    tagId: query.tagId,
    tagIds: nonEmptyList(query.tagIds),
    excludeTagIds: nonEmptyList(query.excludeTagIds),
  };
  if (kind === "favorites") {
    return result(
      await api.GET("/api/v1/favorites", {
        params: {
          query: {
            ...base,
            searchMode: query.searchMode,
            sort: listSort(query.sort),
            folderId: query.folderId,
            unclassified: query.unclassified,
          },
        },
        signal,
      }),
    );
  }
  if (kind === "admin") {
    return result(
      await api.GET("/api/v1/admin/games", {
        params: {
          query: {
            ...base,
            searchMode: query.searchMode ? "lexical" : undefined,
            sort: listSort(query.sort),
          },
        },
        signal,
      }),
    );
  }
  if (kind === "review") {
    return result(
      await api.GET("/api/v1/admin/reviews", {
        params: {
          query: {
            ...base,
            searchMode: query.searchMode ? "lexical" : undefined,
            sort: listSort(query.sort),
          },
        },
        signal,
      }),
    );
  }
  return result(
    await api.GET("/api/v1/games", {
      params: {
        query: {
          ...base,
          searchMode: query.searchMode,
          sort: query.sort,
        },
      },
      signal,
    }),
  );
}

export async function loadGameLetters(
  kind: "library" | "favorites",
  query: LetterQuery,
  signal?: AbortSignal,
) {
  const base = {
    q: query.q,
    platformInstanceId: query.platformInstanceId,
    platformId: query.platformId,
    tagId: query.tagId,
    tagIds: nonEmptyList(query.tagIds),
    excludeTagIds: nonEmptyList(query.excludeTagIds),
  };
  const response = kind === "favorites"
    ? await api.GET("/api/v1/favorites/letters", {
        params: {
          query: {
            ...base,
            folderId: query.folderId,
            unclassified: query.unclassified,
          },
        },
        signal,
      })
    : await api.GET("/api/v1/games/letters", {
        params: { query: base },
        signal,
      });
  return result(response).items;
}

export async function loadSearchCapabilities(
  signal?: AbortSignal,
): Promise<Schema<"SearchCapabilities">> {
  return result(await api.GET("/api/v1/search/capabilities", { signal }));
}

export async function loadSimilarGames(
  gameId: string,
  opts?: { limit?: number; excludeHack?: boolean },
  signal?: AbortSignal,
): Promise<Schema<"SimilarGamesResponse">> {
  return result(
    await api.GET("/api/v1/games/{gameId}/similar", {
      params: {
        path: { gameId },
        query: opts,
      },
      signal,
    }),
  );
}

export async function loadCatalog() {
  return loadRuntimeCatalogSummary();
}

export async function loadDirectories() {
  return result(await api.GET("/api/v1/platform-instances"));
}

export async function loadTags() {
  return result(await api.GET("/api/v1/tags"));
}

export async function toggleFavorite(
  gameId: string,
  favorite: boolean,
  folderIds: string[] = [],
) {
  const response = favorite
    ? await api.PUT("/api/v1/favorites/{gameId}", {
        params: { path: { gameId } },
        body: { folderIds },
      })
    : await api.DELETE("/api/v1/favorites/{gameId}", {
        params: { path: { gameId } },
      });
  if (response.error) {
    throw new Error(response.error.message);
  }
}

export async function loadDetail(
  gameId: string,
  mode: "user" | "admin" | "review",
): Promise<Schema<"GameDetail">> {
  const params = { path: { gameId } };
  if (mode === "admin") {
    return result(await api.GET("/api/v1/admin/games/{gameId}", { params }));
  }
  if (mode === "review") {
    return result(await api.GET("/api/v1/admin/reviews/{gameId}", { params }));
  }
  return result(await api.GET("/api/v1/games/{gameId}", { params }));
}
