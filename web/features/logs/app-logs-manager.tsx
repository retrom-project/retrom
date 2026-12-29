"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { EmptyState, PageHeader, StatusBadge } from "@/components/ui";
import { useToast } from "@/components/toast-provider";
import { api, result } from "@/lib/api/client";
import { formatTime } from "@/lib/format-time";
import { useBrowserTimeZone } from "@/lib/use-browser-time-zone";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import {
  APP_LOG_CATALOG_OPTIONS,
  APP_LOG_LEVEL_OPTIONS,
  type AppLogCatalog,
  type AppLogCatalogSummary,
  type AppLogEntry,
  type AppLogLevel,
  type AppLogPage,
  catalogLabel,
  isAppLogCatalog,
  isAppLogLevel,
  levelBadge,
} from "./log-types";

const LOGS_PAGE_LIMIT = 30;

function readErrorText(failure: unknown, fallback: string): string {
  return failure instanceof Error && failure.message ? failure.message : fallback;
}

function RecentAnomalyChips({
  items,
  activeCatalog,
  onSelectCatalog,
}: {
  items: AppLogCatalogSummary[];
  activeCatalog: AppLogCatalog | "";
  onSelectCatalog: (catalog: AppLogCatalog | "") => void;
}) {
  if (items.length === 0) {
    return null;
  }
  return (
    <div className="logs-recent-bar" aria-label="近 1 小时模块异常概览">
      <span className="logs-recent-label">近 1 小时存在异常的模块：</span>
      <div className="logs-recent-chips">
        {items.map((item) => {
          const total = item.errorCount + item.warnCount;
          const isActive = activeCatalog === item.catalog;
          const tone = item.errorCount > 0 ? "bad" : "warn";
          return (
            <button
              key={item.catalog}
              type="button"
              className={`logs-recent-chip is-${tone}${isActive ? " is-selected" : ""}`}
              onClick={() => onSelectCatalog(isActive ? "" : item.catalog)}
            >
              <i aria-hidden="true" />
              <span>{catalogLabel(item.catalog)}</span>
              <strong>{total}</strong>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function LogEntryRow({ item, timeZone }: { item: AppLogEntry; timeZone: string }) {
  const badge = levelBadge(item.level);
  const repeated = item.repeatCount > 1;

  return (
    <tr>
      <td className="logs-col-time">
        <div className="logs-time-stack">
          <span>{formatTime(item.lastSeenAtMs, timeZone, "compact")}</span>
          {repeated ? (
            <small className="logs-meta-mono">
              首次 {formatTime(item.firstSeenAtMs, timeZone, "compact")}
            </small>
          ) : null}
        </div>
      </td>
      <td className="logs-col-catalog">{catalogLabel(item.catalog)}</td>
      <td className="logs-col-level">
        <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
      </td>
      <td className="logs-col-content">
        <div className="logs-summary-line">
          <strong>{item.summary}</strong>
          {repeated ? <span className="logs-repeat-pill">×{item.repeatCount}</span> : null}
        </div>
        {item.eventCode || item.targetKey ? (
          <div className="logs-meta-mono">
            {[item.eventCode, item.targetKey].filter(Boolean).join(" · ")}
          </div>
        ) : null}
        {item.detail ? (
          <details className="logs-detail-disclosure">
            <summary>查看原始详情</summary>
            <pre className="logs-detail-pre">{item.detail}</pre>
          </details>
        ) : null}
      </td>
    </tr>
  );
}

function LogTableSection({
  page,
  loading,
  timeZone,
  offset,
  hasActiveFilters,
  onPageChange,
  onResetFilters,
}: {
  page: AppLogPage | null;
  loading: boolean;
  timeZone: string;
  offset: number;
  hasActiveFilters: boolean;
  onPageChange: (nextOffset: number) => void;
  onResetFilters: () => void;
}) {
  const total = page?.total ?? 0;
  const items = page?.items ?? [];
  const truncated = Boolean(page?.truncated);

  if (loading && !page) {
    return (
      <section className="panel">
        <div className="panel-body">正在读取系统日志…</div>
      </section>
    );
  }

  if (items.length === 0) {
    return (
      <EmptyState
        title={hasActiveFilters ? "当前筛选条件下没有日志" : "暂无系统异常日志"}
        description={
          hasActiveFilters
            ? "尝试切换分类、放宽日志级别或清空关键字后再查看。"
            : "后台备份同步、扫描或系统任务出现错误与告警时，会自动持久化记录在此处（默认保留 7 天）。"
        }
        action={
          hasActiveFilters ? (
            <button type="button" className="button secondary" onClick={onResetFilters}>
              清空筛选条件
            </button>
          ) : undefined
        }
      />
    );
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>日志记录</h2>
          <p>
            {truncated
              ? `仅展示最新 ${total} 条记录（超过单页检索上限，请按模块、级别或关键字缩小范围）`
              : `共 ${total} 条匹配记录 · 自动保留近 7 天`}
          </p>
        </div>
      </div>
      <div className="panel-body">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>最近发生</th>
                <th>模块分类</th>
                <th>级别</th>
                <th>异常摘要与详情</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <LogEntryRow key={item.id} item={item} timeZone={timeZone} />
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {total > LOGS_PAGE_LIMIT ? (
        <div className="logs-pager">
          <span>
            第 {offset + 1}–{Math.min(offset + LOGS_PAGE_LIMIT, total)} 条，共 {total} 条
          </span>
          <div className="logs-pager-actions">
            <button
              className="button secondary"
              type="button"
              disabled={offset <= 0}
              onClick={() => onPageChange(Math.max(0, offset - LOGS_PAGE_LIMIT))}
            >
              上一页
            </button>
            <button
              className="button secondary"
              type="button"
              disabled={offset + LOGS_PAGE_LIMIT >= total}
              onClick={() => onPageChange(offset + LOGS_PAGE_LIMIT)}
            >
              下一页
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export function AppLogsManager() {
  const { notify } = useToast();
  const timeZone = useBrowserTimeZone();
  const router = useRouter();
  const searchParams = useSearchParams();

  const urlCatalog = searchParams.get("catalog");
  const urlLevel = searchParams.get("level");
  const urlQueryKey = `${urlCatalog ?? ""}|${urlLevel ?? ""}`;
  const [syncedUrlKey, setSyncedUrlKey] = useState(urlQueryKey);
  const [catalogFilter, setCatalogFilter] = useState<AppLogCatalog | "">(() =>
    isAppLogCatalog(urlCatalog) ? urlCatalog : "",
  );
  const [levelFilter, setLevelFilter] = useState<AppLogLevel | "">(() =>
    isAppLogLevel(urlLevel) ? urlLevel : "",
  );
  const [searchQuery, setSearchQuery] = useState("");
  const debouncedSearch = useDebouncedValue(searchQuery, 250);
  const [offset, setOffset] = useState(0);
  const [reloadTick, setReloadTick] = useState(0);

  const [page, setPage] = useState<AppLogPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [recentItems, setRecentItems] = useState<AppLogCatalogSummary[]>([]);

  if (syncedUrlKey !== urlQueryKey) {
    setSyncedUrlKey(urlQueryKey);
    setCatalogFilter(isAppLogCatalog(urlCatalog) ? urlCatalog : "");
    setLevelFilter(isAppLogLevel(urlLevel) ? urlLevel : "");
    setOffset(0);
  }

  const syncRouteFilters = useCallback(
    (nextCatalog: AppLogCatalog | "", nextLevel: AppLogLevel | "") => {
      const next = new URLSearchParams();
      if (nextCatalog) {
        next.set("catalog", nextCatalog);
      }
      if (nextLevel) {
        next.set("level", nextLevel);
      }
      const query = next.toString();
      router.replace(query ? `/admin/logs?${query}` : "/admin/logs", { scroll: false });
    },
    [router],
  );

  const updateCatalog = useCallback(
    (nextCatalog: AppLogCatalog | "") => {
      setCatalogFilter(nextCatalog);
      setOffset(0);
      syncRouteFilters(nextCatalog, levelFilter);
    },
    [levelFilter, syncRouteFilters],
  );

  const updateLevel = useCallback(
    (nextLevel: AppLogLevel | "") => {
      setLevelFilter(nextLevel);
      setOffset(0);
      syncRouteFilters(catalogFilter, nextLevel);
    },
    [catalogFilter, syncRouteFilters],
  );

  const resetFilters = useCallback(() => {
    setCatalogFilter("");
    setLevelFilter("");
    setSearchQuery("");
    setOffset(0);
    syncRouteFilters("", "");
  }, [syncRouteFilters]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const summary = result(
          await api.GET("/api/v1/admin/logs/summary", { params: { query: { windowMinutes: 60 } } }),
        );
        if (active) {
          setRecentItems(summary.items);
        }
      } catch {
        if (active) {
          setRecentItems([]);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [reloadTick]);

  useEffect(() => {
    let active = true;
    void (async () => {
      setLoading(true);
      try {
        const query: {
          catalog?: AppLogCatalog;
          level?: AppLogLevel;
          q?: string;
          limit: number;
          offset: number;
        } = { limit: LOGS_PAGE_LIMIT, offset };
        if (catalogFilter) {
          query.catalog = catalogFilter;
        }
        if (levelFilter) {
          query.level = levelFilter;
        }
        if (debouncedSearch.trim()) {
          query.q = debouncedSearch.trim();
        }
        const nextPage = result(await api.GET("/api/v1/admin/logs", { params: { query } }));
        if (active) {
          setPage(nextPage);
        }
      } catch (failure) {
        if (active) {
          notify({ tone: "bad", message: readErrorText(failure, "加载系统日志失败。") });
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [catalogFilter, levelFilter, debouncedSearch, offset, reloadTick, notify]);

  const hasActiveFilters = Boolean(catalogFilter || levelFilter || searchQuery.trim());

  return (
    <div className="page-layout logs-stack">
      <PageHeader
        title="系统日志"
        description="按模块分类查看持久化错误与告警记录，重复异常会在短窗口内折叠计数，7 天前日志自动清理。"
        actions={
          <button
            type="button"
            className="button secondary"
            disabled={loading}
            onClick={() => setReloadTick((tick) => tick + 1)}
          >
            {loading ? "刷新中…" : "刷新日志"}
          </button>
        }
      />

      <RecentAnomalyChips
        items={recentItems}
        activeCatalog={catalogFilter}
        onSelectCatalog={updateCatalog}
      />

      <div className="filter-bar">
        <div className="filter-controls">
          <label className="filter-control filter-search">
            <span className="filter-label">搜索摘要、事件码或对象</span>
            <div className="search">
              <input
                type="search"
                value={searchQuery}
                placeholder="例如 connection refused、upload_failed 或路径关键字"
                onChange={(event) => {
                  setOffset(0);
                  setSearchQuery(event.target.value);
                }}
              />
            </div>
          </label>
          <label className="filter-control">
            <span className="filter-label">模块分类</span>
            <select
              value={catalogFilter}
              onChange={(event) => {
                const value = event.target.value;
                updateCatalog(isAppLogCatalog(value) ? value : "");
              }}
            >
              <option value="">全部分类</option>
              {APP_LOG_CATALOG_OPTIONS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="filter-control">
            <span className="filter-label">日志级别</span>
            <select
              value={levelFilter}
              onChange={(event) => {
                const value = event.target.value;
                updateLevel(isAppLogLevel(value) ? value : "");
              }}
            >
              <option value="">全部级别</option>
              {APP_LOG_LEVEL_OPTIONS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {hasActiveFilters ? (
            <button type="button" className="button secondary" onClick={resetFilters}>
              重置筛选
            </button>
          ) : null}
        </div>
      </div>

      <LogTableSection
        page={page}
        loading={loading}
        timeZone={timeZone}
        offset={offset}
        hasActiveFilters={hasActiveFilters}
        onPageChange={setOffset}
        onResetFilters={resetFilters}
      />
    </div>
  );
}
