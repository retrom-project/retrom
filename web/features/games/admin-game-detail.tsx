"use client";
import Link from "next/link";
import { useState } from "react";
import type { Schema } from "@/lib/api/types";
import { BrowserTime } from "@/components/browser-time";
import { PageHeader } from "@/components/ui";
import { AdminGameCover } from "./admin-game-browser";
import { AdminGameStatusCard, ReviewChecklistCard } from "./admin-detail-aside";
import { GameEditor } from "./game-editor";
import { GameManagement } from "./game-management";
import { GameMediaEditor } from "./game-media-editor";
import { GameTranslationPanel } from "./game-translation-panel";
import { ReviewBiosStatus } from "./review-bios-status";
import { ReviewSummary } from "./review-summary";
import { formatBytes } from "@/lib/format-bytes";
import { requestListScrollRestore } from "@/lib/list-scroll-cache";
import { useGameReturnPath } from "@/lib/return-path";
import { useHasListScrollSnapshot } from "@/lib/use-list-scroll-restore";
import { loadRuntimeCatalog, resolveCoreDisplayName, resolvePlatformDisplayName } from "@/lib/runtime-catalog";
import { useResource } from "@/lib/use-resource";
import { directoryCoreSelection } from "./core-selection";
export function AdminGameDetail({ detail, mode, busy, onReview, onChange, onWithdraw }: {
  detail: Schema<"GameDetail">;
  mode: "admin" | "review";
  busy: boolean;
  onReview: (action: "approve" | "discard", coreId?: string) => void;
  onChange: () => void;
  onWithdraw?: () => void;
}) {
  const { game } = detail;
  const [selectedCore, setSelectedCore] = useState(detail.defaultCoreId);
  const catalog = useResource(loadRuntimeCatalog);
  const {coreId} = directoryCoreSelection(detail.coreIds, selectedCore, detail.defaultCoreId, catalog.data);
  const platformLabel = resolvePlatformDisplayName(catalog.data, game.platformId);
  const defaultCoreLabel = detail.defaultCoreId ? resolveCoreDisplayName(catalog.data, detail.defaultCoreId) : "—";
  const totalBytes = detail.files.reduce((sum, file) => sum + file.sizeBytes, 0);
  const review = mode === "review";
  return <div className="admin-detail-page">
    <PageHeader
      title={review ? "审核条目" : game.title}
      description={review ? "核对资料与运行配置；修改后请先保存，再通过并发布。" : "维护发布信息、媒体与标签，查看游戏文件及管理操作。"}
      actions={<AdminDetailActions gameId={game.id} review={review} busy={busy} onWithdraw={onWithdraw} />}
    />
    <div className={`admin-game-detail${review ? " review-game-detail" : ""}`}>
      {review ? <ReviewOverview detail={detail} coreId={coreId} platformLabel={platformLabel} catalog={catalog.data} busy={busy} onReview={onReview} onChange={onChange} /> : <>
        <section className="admin-game-hero">
          <AdminGameCover game={game} platformLabel={platformLabel} />
          <div className="admin-game-hero-copy"><h2>{game.title}</h2><p>{[platformLabel, game.directoryName !== platformLabel ? game.directoryName : "", game.developer].filter(Boolean).join(" · ")}</p><div><span className="status good">用户可见</span><span className="status neutral">{game.media.some((media) => media.kind === "cover") ? "已设置封面" : "暂无封面"}</span></div></div>
          <div className="admin-game-hero-update"><span>最近更新</span><strong><BrowserTime value={game.updatedAtMs} /></strong><small>{detail.files.length} 个受管文件 · {detail.coreIds.length} 种运行方式</small></div>
        </section>
        <section className="admin-game-overview" aria-label="游戏概览">
          <div><span>所属目录</span><strong>{game.directoryName}</strong></div>
          <div><span>推荐运行方式</span><strong>{defaultCoreLabel}</strong></div>
          <div><span>当前游戏文件</span><strong title={detail.files[0]?.logicalKey}>{detail.files[0]?.logicalKey ?? "—"}</strong></div>
          <div><span>受管总大小</span><strong title={`${totalBytes.toLocaleString("zh-CN")} 字节`}>{formatBytes(totalBytes)}</strong></div>
        </section>
        <div className="admin-detail-rail">
          <AdminGameStatusCard detail={detail} coreId={coreId} catalog={catalog.data} />
          <GameMediaEditor game={game} onChange={onChange} />
        </div>
      </>}
      <GameEditor key={game.version} detail={detail} coreId={coreId} onCoreChange={setSelectedCore} mode={mode} onSaved={onChange} showMedia={false} />
      <GameTranslationPanel detail={detail} coreId={coreId} catalog={catalog.data} />
      {!review ? <GameManagement detail={detail} onChange={onChange} /> : null}
    </div>
  </div>;
}
function AdminDetailActions({
  gameId,
  review,
  busy,
  onWithdraw,
}: {
  gameId: string;
  review: boolean;
  busy: boolean;
  onWithdraw?: () => void;
}) {
  const defaultHref = review ? "/admin/reviews" : "/admin/games";
  const storedReturn = useGameReturnPath(gameId);
  const backHref =
    storedReturn === defaultHref || storedReturn.startsWith(`${defaultHref}?`)
      ? storedReturn
      : defaultHref;
  const restoreOnBack = useHasListScrollSnapshot(backHref, true);
  return (
    <>
      <Link
        className="button secondary"
        href={backHref}
        scroll={!restoreOnBack}
        onClick={() => requestListScrollRestore(backHref)}
      >
        {review ? "返回待审核列表" : "返回游戏管理"}
      </Link>
      {!review && onWithdraw ? (
        <button
          className="button secondary"
          disabled={busy}
          onClick={onWithdraw}
          title="重新进入待审核，保留游戏文件和存档，发布前将暂时从游戏库隐藏。"
        >
          退回审核
        </button>
      ) : null}
    </>
  );
}
function ReviewOverview({ detail, coreId, platformLabel, catalog, busy, onReview, onChange }: {
  detail: Schema<"GameDetail">;
  coreId: string;
  platformLabel: string;
  catalog: Schema<"RuntimeCatalog"> | null;
  busy: boolean;
  onReview: (action: "approve" | "discard", coreId?: string) => void;
  onChange: () => void;
}) {
  return <ReviewBiosStatus
    detail={detail}
    coreId={coreId}
    catalog={catalog}
    aside={(check) => (
      <div className="admin-detail-rail">
        <ReviewChecklistCard detail={detail} coreId={coreId} catalog={catalog} check={check} />
        <GameMediaEditor game={detail.game} onChange={onChange} />
      </div>
    )}
  >
    {check => <ReviewSummary detail={detail} coreId={coreId} platformLabel={platformLabel} busy={busy} onReview={onReview} check={check} />}
  </ReviewBiosStatus>;
}
