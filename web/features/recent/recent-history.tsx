"use client";
import { useCallback, useMemo, useRef, useState } from "react";
import { api, result } from "@/lib/api/client";
import type { Schema } from "@/lib/api/types";
import { useResource } from "@/lib/use-resource";
import { usePhoneLayout } from "@/lib/use-phone-layout";
import { PageHeader, EmptyState } from "@/components/ui";
import { MobileBackToTop } from "@/components/mobile-back-to-top";
import { MobilePullToRefresh } from "@/components/mobile-pull-to-refresh";
import { ResourceState } from "@/components/resource-state";
import { InfiniteScrollFooter } from "@/components/infinite-scroll-footer";
import { useInfiniteResource } from "@/lib/use-infinite-resource";
import type { PageRequest } from "@/lib/use-infinite-resource";
import { useListScrollRestoreSync, useListScrollRestoreTarget } from "@/lib/use-list-scroll-restore";
import {
  getCachedDirectories,
  getCachedRecent,
  setCachedDirectories,
  setCachedRecent,
} from "@/lib/view-cache";
import { AppIcon } from "@/components/app-icon";
import { RecentCard } from "./recent-card";
import { loadDirectories } from "@/features/library/api";

function readRecentMeta(meta: Record<string, unknown> | null) {
  return {
    q: typeof meta?.q === "string" ? meta.q : "",
    directory: typeof meta?.directory === "string" ? meta.directory : "",
    sort: meta?.sort === "title" ? ("title" as const) : ("recent" as const),
    after: typeof meta?.after === "string" ? meta.after : "",
  };
}

export function RecentHistory() {
  const restore = useListScrollRestoreTarget<Schema<"RecentPage">>("/recent", true);
  const initialFilters = useMemo(() => readRecentMeta(restore.initialMeta), [restore.initialMeta]);
  const [q, setQ] = useState(initialFilters.q);
  const [directory, setDirectory] = useState(initialFilters.directory);
  const [sort, setSort] = useState<"title" | "recent">(initialFilters.sort);
  const [after, setAfter] = useState(initialFilters.after);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const phone = usePhoneLayout();
  const loader = useCallback(
    async ({ offset, limit, signal }: PageRequest) =>
      result(
        await api.GET("/api/v1/recent-games", {
          signal,
          params: {
            query: {
              q,
              platformInstanceId: directory || undefined,
              sort,
              afterMs: after ? new Date(after).getTime() : undefined,
              offset,
              limit,
            },
          },
        }),
      ),
    [q, directory, sort, after],
  );
  const isDefaultQuery = !q && !directory && sort === "recent" && !after;
  const handleRecentSuccess = useCallback(
    (data: Schema<"RecentPage">) => {
      if (isDefaultQuery) {
        setCachedRecent(data);
      }
    },
    [isDefaultQuery],
  );
  const recent = useInfiniteResource(loader, recentKey, undefined, restore.windowRestore, {
    initialData: isDefaultQuery ? getCachedRecent() : null,
    onSuccess: handleRecentSuccess,
  });
  const meta = useMemo(() => ({ q, directory, sort, after }), [q, directory, sort, after]);
  const captureBeforeNavigate = useListScrollRestoreSync({
    restoreTarget: restore.restoreTarget,
    href: "/recent",
    viewMode: "list",
    enabled: true,
    page: recent.data,
    meta,
    loading: recent.loading,
    containerRef: listRef,
  });
  const directories = useResource(loadDirectories, {
    initialData: getCachedDirectories(),
    onSuccess: setCachedDirectories,
  });
  const handlePullRefresh = useCallback(() => {
    recent.reload();
    directories.reload();
  }, [directories, recent]);
  const activeCount = (directory ? 1 : 0) + (sort !== "recent" ? 1 : 0) + (after ? 1 : 0);
  return (
    <>
      <MobilePullToRefresh enabled={phone} onRefresh={handlePullRefresh} />
      <PageHeader
        title="最近游玩"
        description="查看最近打开的游戏与最后游玩时间。"
      />
      <RecentFilterBar
        phone={phone}
        q={q}
        directory={directory}
        sort={sort}
        after={after}
        total={recent.data?.total}
        activeCount={activeCount}
        filtersOpen={filtersOpen}
        directories={directories.data?.items ?? []}
        onSearch={setQ}
        onDirectory={setDirectory}
        onSort={setSort}
        onAfter={setAfter}
        onToggleFilters={() => setFiltersOpen((open) => !open)}
      />
      {directories.error ? <p role="alert">{directories.error}</p> : null}
      <ResourceState resource={recent}>
        {(data) =>
          data.items.length ? (
            <div
              ref={listRef}
              className={`recent-history-list${recent.refreshing ? " is-refreshing" : ""}`}
              aria-busy={recent.refreshing}
            >
              {data.items.map((item, index) => (
                <RecentCard
                  item={item}
                  primary={index === 0}
                  onOpen={captureBeforeNavigate}
                  key={item.game.id}
                />
              ))}
              <InfiniteScrollFooter {...recent} count={data.items.length} total={data.total} />
            </div>
          ) : (
            <EmptyState
              title="还没有最近游玩"
              description="开始游戏后，它会出现在这里。"
            />
          )
        }
      </ResourceState>
      <MobileBackToTop enabled={phone} />
    </>
  );
}

function RecentFilterBar({
  phone,
  q,
  directory,
  sort,
  after,
  total,
  activeCount,
  filtersOpen,
  directories,
  onSearch,
  onDirectory,
  onSort,
  onAfter,
  onToggleFilters,
}: {
  phone: boolean;
  q: string;
  directory: string;
  sort: "title" | "recent";
  after: string;
  total: number | undefined;
  activeCount: number;
  filtersOpen: boolean;
  directories: Array<{ id: string; name: string }>;
  onSearch: (value: string) => void;
  onDirectory: (value: string) => void;
  onSort: (value: "title" | "recent") => void;
  onAfter: (value: string) => void;
  onToggleFilters: () => void;
}) {
  const directorySelect = (
    <label className="recent-filter-select">
      <span>游戏目录</span>
      <select
        value={directory}
        aria-label="游戏目录"
        onChange={(event) => onDirectory(event.target.value)}
      >
        <option value="">全部目录</option>
        {directories.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
    </label>
  );
  const sortSelect = (
    <label className="recent-filter-select">
      <span>排序方式</span>
      <select
        value={sort}
        aria-label="排序"
        onChange={(event) => {
          if (event.target.value === "title" || event.target.value === "recent") {
            onSort(event.target.value);
          }
        }}
      >
        <option value="recent">最近时间</option>
        <option value="title">游戏标题</option>
      </select>
    </label>
  );
  const dateInput = (
    <label className="recent-filter-select">
      <span>最后游玩日期之后</span>
      <input
        type="date"
        value={after}
        onChange={(event) => onAfter(event.target.value)}
      />
    </label>
  );

  if (phone) {
    return (
      <section className="recent-filter-panel recent-query-controls is-phone" aria-label="筛选最近游玩">
        <div className="recent-mobile-bar">
          <label className="recent-filter-search">
            <span className="recent-input-shell">
              <AppIcon name="search" />
              <input
                type="search"
                inputMode="search"
                enterKeyHint="search"
                autoComplete="off"
                value={q}
                aria-label="搜索最近游戏"
                placeholder="搜索游戏…"
                onChange={(event) => onSearch(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.currentTarget.blur();
                  }
                }}
              />
            </span>
          </label>
          <button
            type="button"
            className="button secondary icon-only recent-mobile-filter-trigger"
            aria-label="筛选记录"
            aria-expanded={filtersOpen}
            data-filter-count={activeCount > 0 ? String(activeCount) : undefined}
            onClick={onToggleFilters}
          >
            <AppIcon name="filter" />
          </button>
        </div>
        {filtersOpen ? (
          <div className="panel recent-mobile-filters">
            {directorySelect}
            {sortSelect}
            {dateInput}
          </div>
        ) : null}
        <div className="recent-mobile-meta">
          <p className="recent-result-count">共 <strong>{total ?? "—"}</strong> 款</p>
        </div>
      </section>
    );
  }

  return (
    <section className="recent-filter-panel recent-query-controls" aria-label="筛选最近游玩">
      <label className="recent-filter-search">
        <span>搜索游戏</span>
        <span className="recent-input-shell">
          <AppIcon name="search" />
          <input
            type="search"
            inputMode="search"
            enterKeyHint="search"
            autoComplete="off"
            value={q}
            aria-label="搜索最近游戏"
            placeholder="搜索游戏…"
            onChange={(event) => onSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.currentTarget.blur();
              }
            }}
          />
        </span>
      </label>
      {directorySelect}
      {sortSelect}
      {dateInput}
      <div className="recent-filter-summary">
        <p className="recent-result-count">共 <strong>{total ?? "—"}</strong> 款</p>
      </div>
    </section>
  );
}

function recentKey(item: Schema<"RecentPage">["items"][number]) { return item.game.id; }
