"use client";
import Link from "next/link";
import type { Schema } from "@/lib/api/types";
import { AppIcon } from "@/components/app-icon";
import { BrowserTime } from "@/components/browser-time";
import { formatBytes } from "@/lib/format-bytes";
import { resolveCoreDisplayName } from "@/lib/runtime-catalog";
import type { ReviewCheck } from "./review-bios-status";

type CheckTone = "good" | "warn" | "bad" | "neutral";

type CheckItem = {
  href: string;
  label: string;
  value: string;
  tone: CheckTone;
};

export function ReviewChecklistCard({
  detail,
  coreId,
  catalog,
  check,
}: {
  detail: Schema<"GameDetail">;
  coreId: string;
  catalog: Schema<"RuntimeCatalog"> | null;
  check: ReviewCheck;
}) {
  const readiness = readinessItem(check);
  const metadata = metadataItem(detail.game);
  const media = mediaItem(detail.game);
  const runtime = runtimeItem(coreId, catalog);
  const items = [readiness, metadata, media, runtime];
  const doneCount = items.filter((item) => item.tone === "good").length;
  const badgeTone = summaryBadgeTone(check, doneCount, items.length);
  const totalBytes = detail.files.reduce((sum, file) => sum + file.sizeBytes, 0);

  return (
    <aside className="panel admin-detail-aside" aria-label="审核清单与包摘要">
      <div className="admin-detail-aside-head">
        <h2>审核清单</h2>
        <span className={`status ${badgeTone}`}>{doneCount} / {items.length} 项</span>
      </div>
      <ul className="admin-detail-checklist">
        {items.map((item) => <ChecklistRow key={item.href} item={item} />)}
      </ul>
      <div className="admin-detail-aside-meta">
        <span>受管文件 <strong>{detail.files.length} 个</strong> · <strong>{formatBytes(totalBytes)}</strong></span>
        <span>入库 <BrowserTime value={detail.game.createdAtMs} /></span>
      </div>
    </aside>
  );
}

export function AdminGameStatusCard({
  detail,
  coreId,
  catalog,
}: {
  detail: Schema<"GameDetail">;
  coreId: string;
  catalog: Schema<"RuntimeCatalog"> | null;
}) {
  const items = [
    metadataItem(detail.game),
    mediaItem(detail.game),
    runtimeItem(coreId, catalog),
  ];

  return (
    <aside className="panel admin-detail-aside" aria-label="条目状态与快捷预览">
      <div className="admin-detail-aside-head">
        <h2>条目状态</h2>
        <span className="status good">已发布</span>
      </div>
      <ul className="admin-detail-checklist">
        {items.map((item) => <ChecklistRow key={item.href} item={item} />)}
      </ul>
      <div className="admin-detail-aside-meta">
        <span>版本 <strong>v{detail.game.version}</strong> · 入库 <BrowserTime value={detail.game.createdAtMs} /></span>
      </div>
      <div className="admin-detail-aside-action">
        <Link className="button secondary admin-detail-preview-link" href={`/games/${detail.game.id}`}>
          在用户侧查看详情
          <AppIcon name="arrow-right" />
        </Link>
      </div>
    </aside>
  );
}

function ChecklistRow({ item }: { item: CheckItem }) {
  return (
    <li>
      <a href={item.href}>
        <span className="admin-detail-check-label">
          <i className={`admin-detail-dot is-${item.tone}`} aria-hidden="true" />
          {item.label}
        </span>
        <span className={`admin-detail-check-value is-${item.tone}`}>{item.value}</span>
      </a>
    </li>
  );
}

function summaryBadgeTone(check: ReviewCheck, doneCount: number, total: number): CheckTone {
  if (check.loading) { return "neutral"; }
  if (!check.approvable) { return "bad"; }
  if (check.warnings.length > 0) { return "warn"; }
  return doneCount === total ? "good" : "neutral";
}

function readinessItem(check: ReviewCheck): CheckItem {
  if (check.loading) {
    return { href: "#review-readiness", label: "运行条件", value: "检查中…", tone: "neutral" };
  }
  if (!check.approvable) {
    return { href: "#review-readiness", label: "运行条件", value: "缺少必需文件", tone: "bad" };
  }
  if (check.warnings.length > 0) {
    return { href: "#review-readiness", label: "运行条件", value: `${check.warnings.length} 项 CRC 提示`, tone: "warn" };
  }
  return { href: "#review-readiness", label: "运行条件", value: "已就绪", tone: "good" };
}

function metadataItem(game: Schema<"Game">): CheckItem {
  const filled = [
    Boolean(game.description.trim()),
    Boolean(game.developer.trim() || game.publisher.trim()),
    game.releaseYear !== null,
    game.tags.length > 0,
  ].filter(Boolean).length;
  if (filled === 4) {
    return { href: "#game-publish-info", label: "基础资料", value: "资料完整", tone: "good" };
  }
  return {
    href: "#game-publish-info",
    label: "基础资料",
    value: filled === 0 ? "仅标题" : `已填 ${filled} / 4`,
    tone: "neutral",
  };
}

function mediaItem(game: Schema<"Game">): CheckItem {
  const hasCover = game.media.some((item) => item.kind === "cover");
  const hasVideo = game.media.some((item) => item.kind === "video");
  if (hasCover && hasVideo) {
    return { href: "#game-media-rail", label: "封面与视频", value: "封面 · 视频", tone: "good" };
  }
  if (hasCover) {
    return { href: "#game-media-rail", label: "封面与视频", value: "有封面 · 缺视频", tone: "neutral" };
  }
  if (hasVideo) {
    return { href: "#game-media-rail", label: "封面与视频", value: "缺封面 · 有视频", tone: "neutral" };
  }
  return { href: "#game-media-rail", label: "封面与视频", value: "未设置", tone: "neutral" };
}

function runtimeItem(coreId: string, catalog: Schema<"RuntimeCatalog"> | null): CheckItem {
  if (!coreId) {
    return { href: "#game-runtime-config", label: "运行配置", value: "未选择核心", tone: "bad" };
  }
  return {
    href: "#game-runtime-config",
    label: "运行配置",
    value: resolveCoreDisplayName(catalog, coreId),
    tone: "good",
  };
}
