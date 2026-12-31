"use client";
import { DraftRecovery } from "@/features/player/draft-recovery";
import { useCallback, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api, result } from "@/lib/api/client";
import type { Save, Schema } from "@/lib/api/types";
import { PageHeader, EmptyState } from "@/components/ui";
import { MobileBackToTop } from "@/components/mobile-back-to-top";
import { MobilePullToRefresh } from "@/components/mobile-pull-to-refresh";
import { ResourceState } from "@/components/resource-state";
import { InfiniteScrollFooter } from "@/components/infinite-scroll-footer";
import { useInfiniteResource } from "@/lib/use-infinite-resource";
import type { PageRequest } from "@/lib/use-infinite-resource";
import { useListScrollRestoreSync, useListScrollRestoreTarget } from "@/lib/use-list-scroll-restore";
import { usePhoneLayout } from "@/lib/use-phone-layout";
import { useResource } from "@/lib/use-resource";
import {
  getCachedSaves,
  getCachedSavesLatest,
  setCachedSaves,
  setCachedSavesLatest,
} from "@/lib/view-cache";
import { loadRuntimeCatalogSummary } from "@/lib/runtime-catalog";
import { loadDetail } from "@/features/library/api";
import { SaveGroups } from "./save-groups";
import { SaveFeatured } from "./save-featured";
import { SaveFilters } from "./save-filters";
import type { SaveFiltersValue } from "./save-filters";

function readSaveFiltersMeta(meta: Record<string, unknown> | null): SaveFiltersValue {
  const kind = meta?.kind === "checkpoint" || meta?.kind === "game_save" ? meta.kind : "";
  const sort = meta?.sort === "title" ? "title" : "recent";
  return {
    q: typeof meta?.q === "string" ? meta.q : "",
    kind,
    sort,
  };
}

function readLatestMeta(meta: Record<string, unknown> | null): Schema<"SavePage"> | null {
  const candidate = meta?.latest;
  return candidate && typeof candidate === "object" && "items" in candidate
    ? (candidate as Schema<"SavePage">)
    : null;
}

function useSaveManagerData(
  scopedGameId: string,
  currentHref: string,
  listRef: React.RefObject<HTMLDivElement | null>,
) {
  const restore = useListScrollRestoreTarget<Schema<"SavePage">>(currentHref, true);
  const initialFilters = useMemo(() => readSaveFiltersMeta(restore.initialMeta), [restore.initialMeta]);
  const initialLatest = useMemo(() => readLatestMeta(restore.initialMeta), [restore.initialMeta]);
  const [filters, setFilters] = useState<SaveFiltersValue>(initialFilters);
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
  const isDefaultSaves = !scopedGameId && !filters.q && !filters.kind && filters.sort === "recent";
  const handleSavesSuccess = useCallback(
    (data: Schema<"SavePage">) => {
      if (isDefaultSaves) {
        setCachedSaves(data);
      }
    },
    [isDefaultSaves],
  );
  const handleLatestSuccess = useCallback(
    (data: Schema<"SavePage">) => {
      if (!scopedGameId) {
        setCachedSavesLatest(data);
      }
    },
    [scopedGameId],
  );
  const saves = useInfiniteResource(loader, saveKey, undefined, restore.windowRestore, {
    initialData: isDefaultSaves ? getCachedSaves() : null,
    onSuccess: handleSavesSuccess,
  });
  const latest = useResource(latestLoader, {
    initialData: !scopedGameId ? getCachedSavesLatest() : null,
    onSuccess: handleLatestSuccess,
  });
  const latestData = latest.data ?? initialLatest;
  const catalog = useResource(loadRuntimeCatalogSummary);
  const meta = useMemo(
    () => ({ q: filters.q, kind: filters.kind, sort: filters.sort, latest: latestData ?? undefined }),
    [filters, latestData],
  );
  const latestPending = latest.loading && latestData === null;
  const captureBeforeNavigate = useListScrollRestoreSync({
    restoreTarget: restore.restoreTarget,
    href: currentHref,
    viewMode: "list",
    enabled: true,
    page: saves.data,
    meta,
    loading: saves.loading || latestPending,
    containerRef: listRef,
  });
  const reloadAll = useCallback(() => {
    saves.reload();
    latest.reload();
  }, [saves, latest]);
  return { filters, setFilters, saves, latestData, catalog, captureBeforeNavigate, reloadAll };
}

export function SaveManager({ gameId = "" }: { gameId?: string }) {
  const router = useRouter();
  const phone = usePhoneLayout();
  const [clearedGameId, setClearedGameId] = useState("");
  const scopedGameId = gameId && gameId !== clearedGameId ? gameId : "";
  const currentHref = scopedGameId ? `/saves?gameId=${encodeURIComponent(scopedGameId)}` : "/saves";
  const listRef = useRef<HTMLDivElement>(null);
  const { filters, setFilters, saves, latestData, catalog, captureBeforeNavigate, reloadAll } =
    useSaveManagerData(scopedGameId, currentHref, listRef);
  const clearScope = useCallback(() => {
    setClearedGameId(gameId);
    router.replace("/saves", { scroll: false });
  }, [gameId, router]);
  const fallbackTitle = latestData?.items[0]?.game.title ?? saves.data?.items[0]?.game.title;
  return (
    <>
      <MobilePullToRefresh enabled={phone} onRefresh={reloadAll} />
      <DraftRecovery />
      <SavePageHeader phone={phone} total={saves.data?.total} gameCount={saves.data?.gameCount} />
      {latestData ? (
        <SaveFeatured
          save={latestData.items.find((save) => save.restorable)}
          catalog={catalog.data}
          returnTo={currentHref}
          onOpenGame={captureBeforeNavigate}
        />
      ) : null}
      {scopedGameId ? (
        <SaveScopeBanner gameId={scopedGameId} fallbackTitle={fallbackTitle} onClear={clearScope} />
      ) : null}
      <SaveFilters value={filters} total={saves.data?.total} onChange={setFilters} />
      <ResourceState resource={saves}>
        {(data) =>
          data.items.length ? (
            <div
              ref={listRef}
              className={`stack save-results${saves.refreshing ? " is-refreshing" : ""}`}
              aria-busy={saves.refreshing}
            >
              <SaveGroups
                saves={data.items}
                catalog={catalog.data}
                returnTo={currentHref}
                onOpenGame={captureBeforeNavigate}
                onChange={reloadAll}
              />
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
      <MobileBackToTop enabled={phone} />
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

function SavePageHeader({
  phone,
  total,
  gameCount,
}: {
  phone: boolean;
  total?: number;
  gameCount?: number;
}) {
  return (
    <PageHeader
      title="我的存档"
      description="查看保存画面，找到想恢复的游戏状态，并随时从这里继续。"
      actions={!phone ? <SaveHeadSummary total={total} gameCount={gameCount} /> : undefined}
    />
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
