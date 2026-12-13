"use client";
import { useHorizontalWheel } from "@/lib/use-horizontal-wheel";
import Image from "next/image";
import Link from "next/link";
import { useCallback } from "react";
import { BrowserTime } from "@/components/browser-time";
import { PageHeader, EmptyState } from "@/components/ui";
import { ResourceState } from "@/components/resource-state";
import { useResource } from "@/lib/use-resource";
import { resolveCoreDisplayName, resolvePlatformDisplayName } from "@/lib/runtime-catalog";
import type { Game, Directory, Schema } from "@/lib/api/types";
import { loadCatalog, loadDirectories, loadGames, loadTags } from "@/features/library/api";
import { useLibraryQuery } from "@/features/library/use-library-query";
import type { ListFilters } from "@/features/library/use-library-query";
import { AdminGameFilters } from "./admin-game-filters";
import { useReviewApproval } from "./use-review-approval";
import { ReviewScanProgress } from "@/features/scans/review-scan-progress";
import { ReviewApprovalStatus } from "./review-approval-status";

type AdminKind = "admin" | "review";

export function AdminGameBrowser({ kind, initial }: { kind: AdminKind; initial: ListFilters }) {
  const { values, query, update } = useLibraryQuery(initial);
  const loader = useCallback(() => loadGames(kind, query), [kind, query]);
  const games = useResource(loader);
  const directories = useResource(loadDirectories);
  const tags = useResource(loadTags);
  const catalog = useResource(loadCatalog);
  const review = kind === "review";
  const approval = useReviewApproval(query, () => { update({ offset: 0 }, false); games.reload(); });

  return (
    <div className={review ? "review-library" : "admin-game-library"}>
      <AdminGameHeading
        scanId={initial.scanId}
        onProgress={games.reload}
        review={review}
        busy={approval.busy}
        available={!games.loading && !!games.data?.total}
        onApprove={() => void approval.start()}
      />
      <AdminGameFilters
        values={values}
        total={games.data?.total}
        directories={directories.data?.items ?? []}
        directoriesLoaded={directories.data !== null}
        tags={tags.data?.items ?? []}
        tagsLoaded={tags.data !== null}
        onApply={update}
        disabled={approval.busy}
      />
      {review ? <ReviewApprovalStatus busy={approval.busy} summary={approval.summary} /> : null}
      {directories.error || tags.error ? <p role="alert">{directories.error || tags.error}</p> : null}
      <ResourceState resource={games}>
        {(data) => <>
          <AdminGameResults review={review} data={data} directories={directories.data?.items ?? []} catalog={catalog.data} />
          <footer className="list-pagination">
            <span>当前展示 {data.items.length} / {data.total} 款游戏</span>
            <div>
              <button className="button secondary" disabled={approval.busy || !values.offset} onClick={() => update({ offset: Math.max(0, values.offset - 24) }, false)}>上一页</button>
              <span>第 {Math.floor(values.offset / 24) + 1} 页</span>
              <button className="button secondary" disabled={approval.busy || values.offset + 24 >= data.total} onClick={() => update({ offset: values.offset + 24 }, false)}>下一页</button>
            </div>
          </footer>
        </>}
      </ResourceState>
    </div>
  );
}

function AdminGameResults({
  review,
  data,
  directories,
  catalog,
}: {
  review: boolean;
  data: Schema<"GamePage">;
  directories: Directory[];
  catalog: Schema<"RuntimeCatalog"> | null;
}) {
  if (!data.items.length) {
    return <EmptyState title={review ? "没有待审核的游戏" : "没有可管理的游戏"} description="当前搜索和筛选条件没有匹配项，请调整后重试。" />;
  }
  return review
    ? <div className="review-queue-list">{data.items.map((game) => <ReviewRow key={game.id} game={game} catalog={catalog} />)}</div>
    : <AdminGameTable games={data.items} directories={directories} catalog={catalog} />;
}

function AdminGameHeading({
  review,
  busy,
  available,
  onApprove,
  scanId,
  onProgress,
}: {
  review: boolean;
  busy: boolean;
  available: boolean;
  onApprove: () => void;
  scanId?: string;
  onProgress: () => void;
}) {
  return <>
    <PageHeader
      title={review ? "待审核" : "游戏管理"}
      description={review ? "核对游戏资料与运行配置，批准入库或丢弃；试玩由用户自行选择。" : "维护已发布游戏的信息、媒体和运行配置，快速定位需要处理的内容。"}
      actions={review ? <button className="button" disabled={busy || !available} onClick={onApprove}>{busy ? "正在快速审批…" : "快速审批"}</button> : undefined}
    />
    {review ? <>
      <p className="review-approval-scope">快速审批会处理当前筛选结果中的全部待审游戏，跳过必需文件不完整、缺少 BIOS 或有 CRC 差异的条目。</p>
      {scanId ? <ReviewScanProgress key={scanId} scanId={scanId} onChange={onProgress} /> : null}
    </> : null}
  </>;
}

function AdminGameTable({
  games,
  directories,
  catalog,
}: {
  games: Game[];
  directories: Directory[];
  catalog: Schema<"RuntimeCatalog"> | null;
}) {
  const tableRail = useHorizontalWheel<HTMLDivElement>();
  return (
    <div ref={tableRail} className="admin-game-table-scroll" tabIndex={0} aria-label="游戏管理表格，可横向滚动">
      <table className="admin-game-table">
        <thead>
          <tr><th>封面</th><th>游戏</th><th>用户状态</th><th>运行环境 / 目录</th><th>最近更新</th><th>操作</th></tr>
        </thead>
        <tbody>
          {games.map((game) => {
            const directory = directories.find((item) => item.id === game.platformInstanceId);
            const platformLabel = resolvePlatformDisplayName(catalog, game.platformId);
            const coreLabel = directory?.defaultCoreId ? resolveCoreDisplayName(catalog, directory.defaultCoreId) : "—";
            return (
              <tr key={game.id}>
                <td>
                  <Link href={`/admin/games/${game.id}`} aria-label={`管理 ${game.title}`}>
                    <AdminGameCover game={game} platformLabel={platformLabel} />
                  </Link>
                </td>
                <td>
                  <div className="admin-game-identity">
                    <Link href={`/admin/games/${game.id}`}>{game.title}</Link>
                    <p>{platformLabel}{game.releaseYear ? ` · ${game.releaseYear}` : ""}</p>
                    {game.tags.length ? (
                      <div className="admin-game-row-tags">
                        {game.tags.slice(0, 3).map((tag) => (
                          <span className="tag-chip" key={tag.id}>{tag.name}</span>
                        ))}
                        {game.tags.length > 3 ? (
                          <span className="tag-chip tag-chip-more">+{game.tags.length - 3}</span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </td>
                <td><span className="status good">用户可见</span></td>
                <td>
                  <strong>{game.directoryName}</strong>
                  <small>推荐 {coreLabel}</small>
                </td>
                <td>
                  <strong><BrowserTime value={game.updatedAtMs} /></strong>
                </td>
                <td><Link className="button secondary" href={`/admin/games/${game.id}`}>管理</Link></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ReviewRow({ game, catalog }: { game: Game; catalog: Schema<"RuntimeCatalog"> | null }) {
  const platformLabel = resolvePlatformDisplayName(catalog, game.platformId);
  return (
    <article className="review-queue-row">
      <div className="review-source">
        <Link href={`/admin/reviews/${game.id}`} aria-label={`审核 ${game.title}`}>
          <AdminGameCover game={game} platformLabel={platformLabel} />
        </Link>
        <div>
          <Link href={`/admin/reviews/${game.id}`}><strong>{game.title}</strong></Link>
          <small>{game.tags.length ? game.tags.map((tag) => tag.name).join(" · ") : platformLabel}</small>
        </div>
      </div>
      <span>{game.directoryName}</span>
      <span className="status warn">待审核</span>
      <div className="review-queue-note"><strong>待核对资料</strong><small>确认后发布或丢弃</small></div>
      <div className="review-queue-note"><strong><BrowserTime value={game.updatedAtMs} /></strong><small>更新时间</small></div>
      <Link className="button" href={`/admin/reviews/${game.id}`}>审核</Link>
    </article>
  );
}

export function AdminGameCover({ game, platformLabel }: { game: Game; platformLabel?: string }) {
  const cover = game.media.find((media) => media.kind === "cover");
  return (
    <div className="admin-game-thumb">
      {cover ? (
        <Image src={cover.url} alt={`${game.title} 封面`} fill sizes="102px" unoptimized />
      ) : (
        <span><strong>{game.title}</strong><small>{platformLabel ?? game.platformId}</small></span>
      )}
    </div>
  );
}
