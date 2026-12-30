import Image from "next/image";
import Link from "next/link";
import type { Schema } from "@/lib/api/types";
import { BrowserTime } from "@/components/browser-time";
import { LaunchButton } from "@/features/player/launch-button";
import { AppIcon } from "@/components/app-icon";
import { rememberGameReturnPath } from "@/lib/return-path";
import { coverThumbUrl } from "@/lib/media-url";
import { seedGamePreview } from "@/lib/view-cache";
export function RecentCard({
  item,
  primary = false,
  onOpen,
}: {
  item: Schema<"RecentGame">;
  primary?: boolean;
  onOpen?: (gameId: string) => void;
}) {
  const cover = item.game.media.find((media) => media.kind === "cover");
  const href = `/games/${item.game.id}`;
  const remember = () => {
    seedGamePreview(item.game);
    rememberGameReturnPath(item.game.id, "/recent");
    onOpen?.(item.game.id);
  };
  return (
    <article className="recent-history-row" data-window-item={item.game.id}>
      <Link className="recent-history-cover" href={href} prefetch={false} onClick={remember}>
        {cover ? (
          <Image src={coverThumbUrl(cover.url)} fill unoptimized sizes="120px" alt="" />
        ) : (
          <span>{item.game.title}</span>
        )}
      </Link>
      <div className="recent-history-content">
        <div className="recent-history-main">
          <Link href={href} prefetch={false} onClick={remember}>
            <h2>{item.game.title}</h2>
          </Link>
          <p>
            <AppIcon name="gamepad-retro" />
            <span title={item.game.directoryName}>{item.game.directoryName}</span>
          </p>
        </div>
        <div className="recent-history-facts">
          <div className="recent-history-fact">
            <span>
              <AppIcon name="clock" />
              最后游玩
            </span>
            <strong>
              <BrowserTime value={item.lastPlayedAtMs} />
            </strong>
          </div>
        </div>
      </div>
      <div className="recent-history-actions">
        <Link className="recent-history-detail" href={href} prefetch={false} onClick={remember}>
          游戏详情<AppIcon name="arrow-right" />
        </Link>
        <div className="recent-history-launch">
          <LaunchButton gameId={item.game.id} variant={primary ? "primary" : "secondary"}>
            <AppIcon name="play" />
            开始游戏
          </LaunchButton>
        </div>
      </div>
    </article>
  );
}
