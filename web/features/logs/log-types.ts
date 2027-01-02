import type { components } from "@/lib/api/generated/schema";
import type { StatusTone } from "@/lib/status";

export type AppLogCatalog = components["schemas"]["AppLogCatalog"];
export type AppLogLevel = components["schemas"]["AppLogLevel"];
export type AppLogEntry = components["schemas"]["AppLogEntry"];
export type AppLogPage = components["schemas"]["AppLogPage"];
export type AppLogCatalogSummary = components["schemas"]["AppLogCatalogSummary"];
export type AppLogSummaryResponse = components["schemas"]["AppLogSummaryResponse"];

export const APP_LOG_CATALOG_OPTIONS: Array<[AppLogCatalog, string]> = [
  ["backup", "数据备份"],
  ["search", "语义检索"],
  ["scan", "入库扫描"],
  ["bios", "运行依赖"],
  ["cleanup", "文件清理"],
  ["system", "系统运行"],
];

export const APP_LOG_LEVEL_OPTIONS: Array<[AppLogLevel, string]> = [
  ["error", "错误"],
  ["warn", "告警"],
  ["info", "信息"],
];

const CATALOG_LABEL_MAP: Record<string, string> = Object.fromEntries(APP_LOG_CATALOG_OPTIONS);

export function isAppLogCatalog(value: string | null | undefined): value is AppLogCatalog {
  return typeof value === "string" && Object.hasOwn(CATALOG_LABEL_MAP, value);
}

export function isAppLogLevel(value: string | null | undefined): value is AppLogLevel {
  return value === "error" || value === "warn" || value === "info";
}

export function catalogLabel(catalog: string): string {
  return CATALOG_LABEL_MAP[catalog] ?? catalog;
}

export function levelBadge(level: string): { label: string; tone: StatusTone } {
  switch (level) {
    case "error":
      return { label: "错误", tone: "bad" };
    case "warn":
      return { label: "告警", tone: "warn" };
    default:
      return { label: "信息", tone: "info" };
  }
}
