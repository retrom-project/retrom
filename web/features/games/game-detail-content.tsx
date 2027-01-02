"use client";
import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import { useEdgeFadeRail } from "@/lib/use-edge-fade-rail";
import type { Schema } from "@/lib/api/types";
import { AppIcon } from "@/components/app-icon";
import { ManualCopyLinkDialog, useGameLinkShare } from "@/components/share-game-link";
import { useResource } from "@/lib/use-resource";
import { loadRuntimeCatalog } from "@/lib/runtime-catalog";
import { requestListScrollRestore } from "@/lib/list-scroll-cache";
import { useHasListScrollSnapshot } from "@/lib/use-list-scroll-restore";
import { returnBackLabel, useGameReturnPath } from "@/lib/return-path";
import { DetailLaunch } from "./detail-launch";
import { DetailSimilarGames } from "./detail-similar-games";
import { DetailTitle } from "./detail-title";
import { SaveCard } from "@/features/saves/save-card";
import type { ContentLoading } from "@/features/player/content-loading";
type DetailProps = {
  detail: Schema<"GameDetail">;
  mode: "user" | "admin" | "review";
  returnTo?: string;
  onFavorite: () => void;
  onReview: (action: "approve" | "discard") => void;
  onChange: () => void;
  busy: boolean;
  onWithdraw?: () => void;
};
export function GameDetailContent(props: DetailProps) {
  const { detail, mode, onChange } = props;
  const [contentLoading, setContentLoading] = useState<ContentLoading>("ON_DEMAND");
  const catalog = useResource(loadRuntimeCatalog);
  const { game } = detail;
  const latest = detail.saves[0];
  const video = game.media.find((media) => media.kind === "video");
  const cover = game.media.find((media) => media.kind === "cover");
  const resolvedReturn = useGameReturnPath(game.id, props.returnTo);
  const backHref = mode === "review" ? "/admin/reviews" : resolvedReturn;
  const backLabel = mode === "review" ? "返回待审核" : `返回${returnBackLabel(backHref)}`;
  const restoreOnBack = useHasListScrollSnapshot(backHref, mode !== "review");
  return (
    <div className="game-detail-content">
      <nav className="game-detail-breadcrumb" aria-label="返回导航">
        <Link
          href={backHref}
          scroll={!restoreOnBack}
          onClick={() => {
            if (mode !== "review") {
              requestListScrollRestore(backHref);
            }
          }}
        >
          <AppIcon name="arrow-left" />
          {backLabel}
        </Link>
        {props.onWithdraw ? <button className="button secondary" disabled={props.busy} onClick={props.onWithdraw}
          title="重新进入待审核，保留游戏文件和存档，发布前将暂时从游戏库隐藏。">退回审核</button> : null}
      </nav>
      <section className="game-detail-hero">
        <div className="game-detail-poster-shell">
          <div className="game-detail-media">
            <div className="game-detail-poster">
              {cover ? (
                <Image
                  src={cover.url}
                  alt={`${game.title}封面`}
                  fill
                  loading="eager"
                  unoptimized
                  sizes="260px"
                />
              ) : (
                <div className="game-detail-media-placeholder">
                  <span>{game.title}</span>
                </div>
              )}
            </div>
          </div>
        </div>
        <DetailControls {...props} catalog={catalog} contentLoading={contentLoading}
          onContentLoadingChange={setContentLoading} />
        <DetailPreview save={latest} video={video} />
      </section>
      <DetailOverview game={game} catalog={catalog.data} />
      <DetailSaves detail={detail} catalog={catalog.data} onChange={onChange} contentLoading={contentLoading} />
      {mode === "user" ? <DetailSimilarGames gameId={game.id} /> : null}
    </div>
  );
}
function DetailControls({
  detail,
  mode,
  onFavorite,
  onReview,
  busy,
  catalog,
  contentLoading,
  onContentLoadingChange,
}: DetailProps & {
  catalog: { data: Schema<"RuntimeCatalog"> | null; loading: boolean };
  contentLoading: ContentLoading;
  onContentLoadingChange: (value: ContentLoading) => void;
}) {
  const { game } = detail;
  const tagRail = useEdgeFadeRail<HTMLDivElement>();
  const share = useGameLinkShare();
  return (
    <div className="game-detail-main">
      <div className="game-detail-eyebrow-row">
        {mode === "review" ? (
          <p className="game-detail-eyebrow" title={game.directoryName}><span>{game.directoryName}</span></p>
        ) : (
          <Link
            className="game-detail-eyebrow"
            href={`/library?platformInstanceId=${encodeURIComponent(game.platformInstanceId)}`}
            title={`在游戏库中查看「${game.directoryName}」`}
          >
            <span>{game.directoryName}</span>
          </Link>
        )}
        {mode !== "review" ? (
          <div className="favorite-actions favorite-actions-detail">
            <button
              className={`favorite-heart${game.favorite ? " is-favorite" : ""}`}
              aria-label={game.favorite ? "取消收藏" : "收藏游戏"}
              aria-pressed={game.favorite}
              disabled={busy}
              onClick={onFavorite}
            >
              <AppIcon name="heart" />
            </button>
            <button
              type="button"
              className={`detail-share-button${share.copied ? " is-copied" : ""}`}
              aria-label={share.copied ? "已复制游戏链接" : "复制游戏链接"}
              title="复制游戏链接"
              onClick={() => void share.copyGameLink(game.id)}
            >
              <AppIcon name={share.copied ? "check" : "share"} />
            </button>
          </div>
        ) : null}
      </div>
      <ManualCopyLinkDialog url={share.fallbackUrl} onClose={share.closeFallback} portalToBody />
      <div className="game-detail-title-row">
        <DetailTitle title={game.title} />
      </div>
      <div className="game-detail-tags edge-fade-rail" data-empty={game.tags.length === 0 ? "true" : undefined} ref={tagRail}>
        {game.tags.map((tag) => (
          <Link
            className="status neutral"
            href={`/library?tagId=${encodeURIComponent(tag.id)}`}
            title={tag.name}
            key={tag.id}
          >
            {tag.name}
          </Link>
        ))}
      </div>
      <DetailLaunch detail={detail} review={mode === "review"} catalog={catalog} contentLoading={contentLoading}
        onContentLoadingChange={onContentLoadingChange} />{" "}
      {mode === "review" ? (
        <div className="workspace-actions workspace-section">
          <button className="button danger" onClick={() => onReview("discard")}>
            拒绝 / 丢弃
          </button>
          <button className="button" onClick={() => onReview("approve")}>
            批准入库
          </button>
        </div>
      ) : null}
    </div>
  );
}
function DetailPreviewHeader({
  hasBoth,
  isEmpty,
  showVideo,
  videoPlaying,
  onSelect,
}: {
  hasBoth: boolean;
  isEmpty: boolean;
  showVideo: boolean;
  videoPlaying: boolean;
  onSelect: (next: "save" | "video") => void;
}) {
  if (hasBoth) {
    return (
      <div className="game-detail-preview-bar" role="tablist" aria-label="游戏预览内容">
        <button
          type="button"
          className="game-detail-preview-tab"
          role="tab"
          aria-selected={!showVideo}
          onClick={() => onSelect("save")}
        >
          最近存档
        </button>
        <button
          type="button"
          className="game-detail-preview-tab"
          role="tab"
          aria-selected={showVideo}
          onClick={() => onSelect("video")}
        >
          视频预览
        </button>
      </div>
    );
  }
  if (isEmpty) { return null; }
  return (
    <span
      className="game-detail-preview-badge"
      data-hidden={showVideo && videoPlaying ? "true" : undefined}
    >
      {showVideo ? "视频预览" : "最近存档"}
    </span>
  );
}
function DetailPreview({
  save,
  video,
}: {
  save: Schema<"Save"> | undefined;
  video: Schema<"GameMedia"> | undefined;
}) {
  const [preview, setPreview] = useState<"save" | "video">("save");
  const [videoPlaying, setVideoPlaying] = useState(false);
  const hasSave = Boolean(save?.screenshotUrl);
  const hasVideo = Boolean(video);
  const showVideo = (preview === "video" || !hasSave) && hasVideo;
  const selectPreview = (next: "save" | "video") => {
    setPreview(next);
    if (next === "save") { setVideoPlaying(false); }
  };
  return (
    <section
      className="game-detail-feature-preview"
      data-empty={!hasSave && !hasVideo ? "true" : undefined}
      aria-label="游戏预览"
    >
      <div className="game-detail-preview-frame">
        <DetailPreviewHeader
          hasBoth={hasSave && hasVideo}
          isEmpty={!hasSave && !hasVideo}
          showVideo={showVideo}
          videoPlaying={videoPlaying}
          onSelect={selectPreview}
        />
        <div className="game-detail-feature-shot">
          {showVideo && video ? (
            <video
              src={video.url}
              controls
              playsInline
              preload="metadata"
              className="game-detail-media-video is-playing"
              onPlay={() => setVideoPlaying(true)}
              onPause={() => setVideoPlaying(false)}
              onEnded={() => setVideoPlaying(false)}
            />
          ) : save?.screenshotUrl ? (
            <>
              <Image
                className="game-detail-preview-backdrop"
                src={save.screenshotUrl}
                alt=""
                aria-hidden="true"
                fill
                loading="eager"
                unoptimized
                sizes="640px"
              />
              <Image
                className="game-detail-preview-foreground"
                src={save.screenshotUrl}
                alt="最近存档画面"
                fill
                loading="eager"
                unoptimized
                sizes="640px"
              />
            </>
          ) : (
            <div className="game-detail-preview-placeholder">
              <AppIcon name="gamepad-retro" />
              <strong>暂无画面预览</strong>
              <span>游玩并保存进度后将在此展示画面</span>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
function DetailOverview({
  game,
  catalog,
}: {
  game: Schema<"Game">;
  catalog: Schema<"RuntimeCatalog"> | null;
}) {
  const platformName = catalog?.platforms?.find((p) => p.id === game.platformId)?.name
    ?? game.platformId.toUpperCase();
  const playersText = game.players?.trim() ?? "";
  const formattedPlayers = playersText && /^\d+(?:\s*[-–~]\s*\d+)?$/u.test(playersText)
    ? `${playersText} 人`
    : playersText;
  const facts: Array<[string, string | number | null | undefined]> = [
    ["发行年份", game.releaseYear],
    ["玩家数", formattedPlayers],
    ["开发商", game.developer],
    ["发行商", game.publisher],
    ["类型", game.genre],
    ["游戏平台", platformName],
    ["游戏目录", game.directoryName],
  ];
  const description = game.description.trim();
  return (
    <div className="game-detail-overview">
      <section className="panel game-detail-about">
        <h2>关于游戏</h2>
        <div className={`game-detail-description${description ? "" : " is-empty"}`}>
          <p>{description || "暂无游戏简介。"}</p>
        </div>
      </section>
      <section className="panel game-detail-facts">
        <h2>游戏资料</h2>
        <div className="game-detail-info-strip">
          {facts.map(([label, raw]) => {
            const text = raw === null || raw === undefined ? "" : String(raw).trim();
            return (
              <div className="game-detail-fact" key={label}>
                <span>{label}</span>
                <strong className={text ? undefined : "is-missing"}>{text || "—"}</strong>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
function DetailSaves({
  detail,
  catalog,
  onChange,
  contentLoading,
}: {
  detail: Schema<"GameDetail">;
  catalog: Schema<"RuntimeCatalog"> | null;
  onChange: () => void;
  contentLoading: ContentLoading;
}) {
  return (
    <section className="game-detail-saves">
      <div className="game-detail-saves-head">
        <div>
          <h2>游戏存档</h2>
          <p>最近 3 份游戏数据；原生存档恢复后请在游戏内读档。</p>
        </div>
        <Link className="game-detail-saves-all" href={`/saves?gameId=${detail.game.id}`}>查看全部存档</Link>
      </div>
      {detail.saves.length ? (
        <div className="game-detail-save-grid">
          {detail.saves.slice(0, 3).map((save) => (
            <SaveCard compact save={save} catalog={catalog} key={save.id} onChange={onChange}
              contentLoading={contentLoading} />
          ))}
        </div>
      ) : (
        <div className="game-detail-saves-empty">
          暂无存档，开始游戏后可以保存进度。
        </div>
      )}
    </section>
  );
}
