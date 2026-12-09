"use client";
import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import { useEdgeFadeRail } from "@/lib/use-edge-fade-rail";
import type { Schema } from "@/lib/api/types";
import { AppIcon } from "@/components/app-icon";
import { returnBackLabel, useGameReturnPath } from "@/lib/return-path";
import { DetailLaunch } from "./detail-launch";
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
  const { game } = detail;
  const latest = detail.saves[0];
  const video = game.media.find((media) => media.kind === "video");
  const cover = game.media.find((media) => media.kind === "cover");
  const resolvedReturn = useGameReturnPath(game.id, props.returnTo);
  const backHref = mode === "review" ? "/admin/reviews" : resolvedReturn;
  const backLabel = mode === "review" ? "返回待审核" : `返回${returnBackLabel(backHref)}`;
  return (
    <div className="game-detail-content">
      <nav className="game-detail-breadcrumb" aria-label="返回导航">
        <Link href={backHref}>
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
        <DetailControls {...props} contentLoading={contentLoading}
          onContentLoadingChange={setContentLoading} />
        <DetailPreview save={latest} video={video} />
      </section>
      <DetailOverview game={game} />
      <DetailSaves detail={detail} onChange={onChange} contentLoading={contentLoading} />
    </div>
  );
}
function DetailControls({
  detail,
  mode,
  onFavorite,
  onReview,
  busy,
  contentLoading,
  onContentLoadingChange,
}: DetailProps & {
  contentLoading: ContentLoading;
  onContentLoadingChange: (value: ContentLoading) => void;
}) {
  const { game } = detail;
  const tagRail = useEdgeFadeRail<HTMLDivElement>();
  return (
    <div className="game-detail-main">
      {mode === "review" ? (
        <p className="game-detail-eyebrow" title={game.directoryName}>{game.directoryName}</p>
      ) : (
        <Link
          className="game-detail-eyebrow"
          href={`/library?platformInstanceId=${encodeURIComponent(game.platformInstanceId)}`}
          title={`在游戏库中查看「${game.directoryName}」`}
        >
          {game.directoryName}
        </Link>
      )}
      <div className="game-detail-title-row">
        <DetailTitle title={game.title} />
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
          </div>
        ) : null}
      </div>
      <div className="game-detail-tags edge-fade-rail" ref={tagRail}>
        {game.tags.map((tag) => (
          <Link
            className="status neutral"
            href={`/library?tagId=${tag.id}`}
            title={tag.name}
            key={tag.id}
          >
            {tag.name}
          </Link>
        ))}
      </div>
      <DetailLaunch detail={detail} review={mode === "review"} contentLoading={contentLoading}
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
function DetailPreview({
  save,
  video,
}: {
  save: Schema<"Save"> | undefined;
  video: Schema<"GameMedia"> | undefined;
}) {
  const [preview, setPreview] = useState<"save" | "video">("save");
  const showVideo = (preview === "video" || !save?.screenshotUrl) && video;
  return (
    <section className="game-detail-feature-preview" aria-label="游戏预览">
      <div className="game-detail-preview-frame">
        {save?.screenshotUrl || video ? <div className="game-detail-preview-heading is-overlay">
          <div className="game-detail-preview-tabs" role="tablist" aria-label="游戏预览内容">
            {save?.screenshotUrl ? (
              <button
                className="button secondary option-tab"
                role="tab"
                aria-selected={!showVideo}
                onClick={() => setPreview("save")}
              >
                最近存档
              </button>
            ) : null}
            {video ? (
              <button
                className="button secondary option-tab"
                role="tab"
                aria-selected={!!showVideo}
                onClick={() => setPreview("video")}
              >
                视频预览
              </button>
            ) : null}
          </div>
        </div> : null}
        <div className="game-detail-feature-shot">
          {showVideo ? (
            <video
              src={video.url}
              controls
              playsInline
              preload="metadata"
              className="game-detail-media-video is-playing"
            />
          ) : save?.screenshotUrl ? (
            <Image
              src={save.screenshotUrl}
              alt="最近存档画面"
              fill
              unoptimized
              sizes="640px"
            />
          ) : (
            <div className="game-detail-preview-placeholder">
              <AppIcon name="gamepad" />
              <span>暂无游戏预览</span>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
function DetailOverview({ game }: { game: Schema<"Game"> }) {
  const facts = [
    ["发行年份", game.releaseYear],
    ["玩家数", game.players],
    ["开发商", game.developer],
    ["发行商", game.publisher],
    ["类型", game.genre],
    ["游戏平台", game.platformId],
    ["游戏目录", game.directoryName],
  ];
  return (
    <div className="game-detail-overview">
      <section className="game-detail-about">
        <h2>关于游戏</h2>
        <div className="game-detail-description">
          <p>{game.description || "暂无介绍。"}</p>
        </div>
      </section>
      <section className="game-detail-facts">
        <h2>游戏资料</h2>
        <div className="game-detail-info-strip">
          {facts.map(([label, value]) => (
            <div className="game-detail-fact" key={label}>
              <span>{label}</span>
              <strong>{value ?? "—"}</strong>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
function DetailSaves({
  detail,
  onChange,
  contentLoading,
}: {
  detail: Schema<"GameDetail">;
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
        <Link href={`/saves?gameId=${detail.game.id}`}>查看全部存档</Link>
      </div>
      {detail.saves.length ? (
        <div className="game-detail-save-grid">
          {detail.saves.slice(0, 3).map((save) => (
            <SaveCard compact save={save} key={save.id} onChange={onChange}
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
