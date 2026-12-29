"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { AppIcon } from "@/components/app-icon";
import { api, result } from "@/lib/api/client";
import type { AppLogCatalog, AppLogCatalogSummary } from "./log-types";

export function CatalogLogAlert({
  catalog,
  windowMinutes = 60,
  refreshKey,
}: {
  catalog: AppLogCatalog;
  windowMinutes?: number;
  refreshKey?: number | string;
}) {
  const [summary, setSummary] = useState<AppLogCatalogSummary | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const data = result(
          await api.GET("/api/v1/admin/logs/summary", {
            params: { query: { windowMinutes } },
          }),
        );
        if (!active) {
          return;
        }
        const matched = data.items.find((item) => item.catalog === catalog) ?? null;
        setSummary(matched);
      } catch {
        if (active) {
          setSummary(null);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [catalog, windowMinutes, refreshKey]);

  const total = summary ? summary.errorCount + summary.warnCount : 0;
  if (!summary || total <= 0) {
    return null;
  }

  const tone = summary.errorCount > 0 ? "bad" : "warn";
  const windowText = windowMinutes === 60 ? "近 1 小时" : `近 ${windowMinutes} 分钟`;

  return (
    <Link
      href={`/admin/logs?catalog=${encodeURIComponent(catalog)}`}
      className={`catalog-log-alert is-${tone}`}
      title="点击查看对应模块的异常日志"
    >
      <i className="catalog-log-alert-dot" aria-hidden="true" />
      <AppIcon name="warning" className="catalog-log-alert-icon" />
      <span>{windowText}有 {total} 条异常日志</span>
      <span className="catalog-log-alert-go">查看</span>
    </Link>
  );
}
