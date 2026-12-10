"use client";
import { DraftRecovery } from "@/features/player/draft-recovery";
import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { api, result } from "@/lib/api/client";
import type { Save } from "@/lib/api/types";
import { PageHeader, EmptyState } from "@/components/ui";
import { ResourceState } from "@/components/resource-state";
import { InfiniteScrollFooter } from "@/components/infinite-scroll-footer";
import { useInfiniteResource } from "@/lib/use-infinite-resource";
import type { PageRequest } from "@/lib/use-infinite-resource";
import { useResource } from "@/lib/use-resource";
import { loadRuntimeCatalog } from "@/lib/runtime-catalog";
import { loadDetail } from "@/features/library/api";
import { SaveGroups } from "./save-groups";
import { SaveFeatured } from "./save-featured";
import { SaveFilters } from "./save-filters";
import type { SaveFiltersValue } from "./save-filters";
export function SaveManager({ gameId = "" }: { gameId?: string }) {
  const router = useRouter();
  const [clearedGameId, setClearedGameId] = useState("");
  const scopedGameId = gameId && gameId !== clearedGameId ? gameId : "";
  const [filters, setFilters] = useState<SaveFiltersValue>({
    q: "",
    kind: "",
    sort: "recent",
  });
  const loader = useCallback(
    async ({ offset, limit, signal }: PageRequest) =>
      result(
        await api.GET("/api/v1/saves", {
          signal,
          params: {
            query: {
              ...filters,
              gameId: scopedGameId || undefined,
              kind: filters.kind || undefined,
              offset,
              limit,
            },
          },
        }),
      ),
    [filters, scopedGameId],
  );
  const latestLoader = useCallback(
    async (signal?: AbortSignal) =>
      result(
        await api.GET("/api/v1/saves", {
          signal,
          params: {
            query: {
              gameId: scopedGameId || undefined,
              sort: "recent",
              offset: 0,
              limit: 10,
            },
          },
        }),
      ),
    [scopedGameId],
  );
  const saves = useInfiniteResource(loader, saveKey);
  const latest = useResource(latestLoader);
  const catalog = useResource(loadRuntimeCatalog);
  const reloadAll = useCallback(() => {
    saves.reload();
    latest.reload();
  }, [saves, latest]);
  const clearScope = useCallback(() => {
    setClearedGameId(gameId);
    router.replace("/saves", { scroll: false });
  }, [gameId, router]);
  const fallbackTitle = latest.data?.items[0]?.game.title ?? saves.data?.items[0]?.game.title;
  return (
    <>
      <DraftRecovery />
      <PageHeader
        title="我的存档"
        description="查看保存画面，找到想恢复的游戏状态，并随时从这里继续。"
        actions={<SaveHeadSummary total={saves.data?.total} gameCount={saves.data?.gameCount} />}
      />
      {latest.data ? (
        <SaveFeatured save={latest.data.items.find((save) => save.restorable)} catalog={catalog.data} />
      ) : null}
      {scopedGameId ? (
        <SaveScopeBanner gameId={scopedGameId} fallbackTitle={fallbackTitle} onClear={clearScope} />
      ) : null}
      <SaveFilters value={filters} total={saves.data?.total} onChange={setFilters} />
      <ResourceState resource={saves}>
        {(data) =>
          data.items.length ? (
            <div className={`stack save-results${saves.refreshing ? " is-refreshing" : ""}`} aria-busy={saves.refreshing}>
              <SaveGroups saves={data.items} catalog={catalog.data} onChange={reloadAll} />
              <InfiniteScrollFooter {...saves} count={data.items.length} total={data.total} />
            </div>
          ) : (
            <EmptyState
              title="还没有存档"
              description="开始游戏后，可以保存即时进度或同步游戏内存档。"
            />
          )
        }
      </ResourceState>
    </>
  );
}

function SaveScopeBanner({
  gameId,
  fallbackTitle,
  onClear,
}: {
  gameId: string;
  fallbackTitle?: string;
  onClear: () => void;
}) {
  const detailLoader = useCallback(
    async () => (fallbackTitle ? null : (await loadDetail(gameId, "user")).game),
    [fallbackTitle, gameId],
  );
  const detail = useResource(detailLoader);
  return (
    <div className="save-scope-banner">
      <span>
        当前仅显示「<strong>{fallbackTitle ?? detail.data?.title ?? "当前游戏"}</strong>」的存档
      </span>
      <button type="button" className="button secondary" onClick={onClear}>
        查看全部存档
      </button>
    </div>
  );
}

function SaveHeadSummary({
  total,
  gameCount,
}: {
  total?: number;
  gameCount?: number;
}) {
  return (
    <div className="save-head-summary">
      <div>
        <span>存档</span>
        <strong>{total ?? "—"} 份</strong>
      </div>
      <div>
        <span>涉及游戏</span>
        <strong>{gameCount ?? "—"} 款</strong>
      </div>
    </div>
  );
}

function saveKey(save: Save) { return save.id; }
