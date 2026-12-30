"use client";
import { useToast } from "@/components/toast-provider";
import Image from "next/image";
import { useState } from "react";
import { api, upload, ApiError } from "@/lib/api/client";
import type { Schema } from "@/lib/api/types";
import { ConfirmDialog } from "@/components/confirm-dialog";

type UploadKind = "cover" | "video";

const ALLOWED_IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp";
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const ALLOWED_IMAGE_EXT = /\.(?:jpe?g|png|webp)$/iu;

function validateMediaUpload(file: File, kind: UploadKind): string {
  if (kind !== "cover") {
    return "";
  }
  const type = file.type.toLowerCase();
  if (type === "image/gif" || /\.gif$/iu.test(file.name)) {
    return "不支持 GIF 图片，请上传 JPG、PNG 或 WebP 格式。";
  }
  if (type && !ALLOWED_IMAGE_TYPES.has(type)) {
    return "仅支持 JPG、PNG 或 WebP 格式的图片。";
  }
  if (!type && !ALLOWED_IMAGE_EXT.test(file.name)) {
    return "仅支持 JPG、PNG 或 WebP 格式的图片。";
  }
  return "";
}

export function GameMediaEditor({
  game,
  onChange,
}: {
  game: Schema<"Game">;
  onChange: () => void;
}) {
  const cover = game.media.find((media) => media.kind === "cover");
  const video = game.media.find((media) => media.kind === "video");
  const screenshot = game.media.find((media) => media.kind === "screenshot");
  const { notify } = useToast();
  const [busyKind, setBusyKind] = useState<UploadKind | "remove" | null>(null);
  const [removing, setRemoving] = useState<Schema<"GameMedia"> | null>(null);
  const busy = busyKind !== null;

  async function send(file: File, kind: UploadKind) {
    const problem = validateMediaUpload(file, kind);
    if (problem) {
      notify({ tone: "bad", message: problem });
      return;
    }
    setBusyKind(kind);
    const body = new FormData();
    body.set("file", file);
    body.set("kind", kind);
    body.set("version", String(game.version));
    try {
      await upload<Schema<"GameDetail">>(`/api/v1/admin/games/${game.id}/media`, body);
      notify({ tone: "good", message: kind === "cover" ? "游戏封面已更新" : "游戏视频已更新" });
      onChange();
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : "上传失败，请重试。" });
    } finally {
      setBusyKind(null);
    }
  }

  async function remove() {
    if (!removing) {
      return;
    }
    setBusyKind("remove");
    try {
      const response = await api.DELETE("/api/v1/admin/games/{gameId}/media/{mediaId}", {
        params: { path: { gameId: game.id, mediaId: removing.id } },
        body: { version: game.version },
      });
      if (response.error) {
        throw new ApiError(response.error.code, response.error.message, response.response.status);
      }
      notify({ tone: "good", message: "游戏媒体已移除" });
      setRemoving(null);
      onChange();
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : "删除失败，请重试。" });
    } finally {
      setBusyKind(null);
    }
  }

  return (
    <aside id="game-media-rail" className="admin-game-media-rail" aria-label="游戏媒体">
      <MediaCard
        title="封面"
        description="游戏封面与画面"
        emptyLabel="暂无封面"
        stageClass="is-cover"
        media={cover}
        alt={`${game.title} 封面`}
        accept={ALLOWED_IMAGE_ACCEPT}
        uploadLabel={cover ? "替换封面" : "上传封面"}
        uploading={busyKind === "cover"}
        busy={busy}
        onUpload={(file) => void send(file, "cover")}
        onRemove={cover ? () => setRemoving(cover) : undefined}
      />
      <MediaCard
        title="视频"
        description="游戏预览视频"
        emptyLabel="暂无视频"
        stageClass="is-video"
        media={video}
        alt={`${game.title} 预览视频`}
        accept="video/*"
        uploadLabel={video ? "替换视频" : "上传视频"}
        uploading={busyKind === "video"}
        busy={busy}
        onUpload={(file) => void send(file, "video")}
        onRemove={video ? () => setRemoving(video) : undefined}
      />
      {screenshot ? (
        <MediaCard
          title="截图"
          description="游戏参考截图"
          emptyLabel="暂无截图"
          stageClass="is-video"
          media={screenshot}
          alt={`${game.title} 截图`}
          busy={busy}
          onRemove={() => setRemoving(screenshot)}
        />
      ) : null}
      <ConfirmDialog
        open={!!removing}
        title="删除游戏媒体"
        description="游戏内容与存档不受影响。"
        tone="danger"
        busy={busy}
        onCancel={() => setRemoving(null)}
        onConfirm={() => void remove()}
      />
    </aside>
  );
}

function MediaCard({
  title,
  description,
  emptyLabel,
  stageClass,
  media,
  alt,
  accept,
  uploadLabel,
  uploading = false,
  busy,
  onUpload,
  onRemove,
}: {
  title: string;
  description: string;
  emptyLabel: string;
  stageClass: "is-cover" | "is-video";
  media: Schema<"GameMedia"> | undefined;
  alt: string;
  accept?: string;
  uploadLabel?: string;
  uploading?: boolean;
  busy: boolean;
  onUpload?: (file: File) => void;
  onRemove?: () => void;
}) {
  return (
    <section className="panel admin-game-media">
      <div className="panel-head">
        <h2>{title}</h2>
        <span className={`status ${media ? "good" : "neutral"}`}>{media ? "已设置" : "未设置"}</span>
      </div>
      <div className="panel-body">
        <div className={`admin-game-media-stage ${stageClass}${media ? "" : " is-empty"}`}>
          <MediaStagePreview media={media} alt={alt} emptyLabel={emptyLabel} />
        </div>
        <div className="admin-game-media-footer">
          <span>{description}</span>
          <div>
            {onUpload && accept && uploadLabel ? (
              <label className="button secondary">
                {uploading ? "上传中…" : uploadLabel}
                <input
                  type="file"
                  accept={accept}
                  disabled={busy}
                  hidden
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) { onUpload(file); }
                  }}
                />
              </label>
            ) : null}
            {onRemove ? (
              <button type="button" className="button secondary" disabled={busy} onClick={onRemove}>
                移除
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

function MediaStagePreview({
  media,
  alt,
  emptyLabel,
}: {
  media: Schema<"GameMedia"> | undefined;
  alt: string;
  emptyLabel: string;
}) {
  if (!media) {
    return <div className="admin-game-media-empty">{emptyLabel}</div>;
  }
  if (media.kind === "video") {
    return <video src={media.url} controls preload="metadata" playsInline />;
  }
  return <Image src={media.url} alt={alt} fill sizes="(max-width: 767px) 90vw, 380px" unoptimized />;
}
