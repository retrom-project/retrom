import Image from "next/image";
import Link from "next/link";
import type { Save, Schema } from "@/lib/api/types";
import { AppIcon } from "@/components/app-icon";
import { BrowserTime } from "@/components/browser-time";
import { LaunchButton } from "@/features/player/launch-button";
import { formatBytes } from "@/lib/format-bytes";
import { rememberGameReturnPath } from "@/lib/return-path";
import { resolveCoreDisplayName } from "@/lib/runtime-catalog";
export function SaveFeatured({
  save,
  catalog,
  returnTo = "/saves",
  onOpenGame,
}: {
  save: Save | undefined;
  catalog?: Schema<"RuntimeCatalogSummary"> | null;
  returnTo?: string;
  onOpenGame?: (gameId: string) => void;
}) {
  const remember = () => {
    if (!save) {
      return;
    }
    rememberGameReturnPath(save.game.id, returnTo);
    onOpenGame?.(save.game.id);
  };
  return (
    <section
      className="save-latest-section"
      aria-label="最近保存"
    >
      {save ? (
        <div className="save-latest-card">
          <div className="save-latest-shot">
            {save.screenshotUrl ? (
              <>
                <Image
                  className="save-shot-backdrop"
                  src={save.screenshotUrl}
                  alt=""
                  aria-hidden="true"
                  fill
                  unoptimized
                  sizes="360px"
                />
                <Image
                  className="save-shot-foreground"
                  src={save.screenshotUrl}
                  alt={`${save.game.title}最近存档画面`}
                  fill
                  unoptimized
                  sizes="360px"
                />
              </>
            ) : (
              <span className="save-screenshot-placeholder">暂无截图</span>
            )}
          </div>
          <div className="save-latest-copy">
            <div className="save-latest-kicker">
              <i />
              最近保存
            </div>
            <Link href={`/games/${save.game.id}`} onClick={remember}>
              <h3>{save.game.title}</h3>
            </Link>
            <p>
              {save.game.directoryName} · {resolveCoreDisplayName(catalog, save.extinfo.coreId)}
            </p>
            <div className="save-latest-facts">
              <div>
                <span>保存时间</span>
                <strong>
                  <BrowserTime value={save.updatedAtMs} />
                </strong>
              </div>
              <div>
                <span>存档类型</span>
                <strong>
                  {save.kind === "game_save" ? "游戏内存档" : "即时存档"} · {formatBytes(save.sizeBytes)}
                </strong>
              </div>
              <div>
                <span>存档状态</span>
                <strong data-tone={save.restoreWarning ? "warn" : "good"}>
                  {save.restoreWarning ? "可尝试加载" : "可以继续"}
                </strong>
              </div>
            </div>
          </div>
          <div className="save-latest-actions">
            <LaunchButton
              gameId={save.game.id}
              coreId={save.extinfo.coreId}
              saveId={save.id} restoreWarning={save.restoreWarning}
              returnTo="/saves"
            >
              {save.restoreWarning === "core_changed" ? null : <AppIcon name="play" />}
              从这里继续
            </LaunchButton>
            <Link className="button secondary" href={`/games/${save.game.id}`} onClick={remember}>
              查看游戏详情
            </Link>
            <small>
              {save.restoreWarning ? "确认兼容风险后尝试恢复" : save.kind === "game_save"
                ? "恢复后使用游戏内读档菜单"
                : "直接恢复这份即时存档"}
            </small>
          </div>
        </div>
      ) : (
        <div className="save-latest-unavailable">
          当前没有可以恢复的存档，请在下方查看原因。
        </div>
      )}
    </section>
  );
}
