"use client";
import { useRouter } from "next/navigation";
import { GameDetailContent } from "./game-detail-content";
import { GameDetailPreview } from "./game-detail-preview";
import { useCallback, useState } from "react";
import { api, result, ApiError } from "@/lib/api/client";
import { hapticTick } from "@/lib/haptics";
import { removeCachedListGame, updateCachedListGameFavorite } from "@/lib/list-scroll-cache";
import { useResource } from "@/lib/use-resource";
import {
  getCachedGameDetail,
  getSeededGamePreview,
  removeCachedGameDetail,
  setCachedGameDetail,
  updateCachedGameDetailFavorite,
} from "@/lib/view-cache";
import { loadDetail, toggleFavorite } from "@/features/library/api";
import { ResourceState } from "@/components/resource-state";
import { AdminGameDetail } from "./admin-game-detail";
import { useToast } from "@/components/toast-provider";
import { useAuth } from "@/features/auth/auth-provider";
import { usePwa } from "@/features/pwa/pwa-provider";
export function GameDetail({
  gameId,
  mode = "user",
  returnTo,
}: {
  gameId: string;
  mode?: "user" | "admin" | "review";
  returnTo?: string;
}) {
  const router = useRouter();
  const loader = useCallback(() => loadDetail(gameId, mode), [gameId, mode]);
  const handleDetailSuccess = useCallback(
    (data: Parameters<typeof setCachedGameDetail>[0]) => {
      if (mode === "user") {
        setCachedGameDetail(data);
      }
    },
    [mode],
  );
  const detail = useResource(loader, {
    initialData: mode === "user" ? getCachedGameDetail(gameId) : null,
    onSuccess: handleDetailSuccess,
  });
  const preview =
    mode === "user" && detail.loading && !detail.data ? getSeededGamePreview(gameId) : null;
  const [busy, setBusy] = useState(false);
  const { notify } = useToast();
  const { context } = useAuth();
  const pwa = usePwa();
  const canWithdraw = context?.user?.role === "admin" && (!pwa || pwa.appWindow === false) && detail.data?.game.status === "published";
  async function nextReview() {
    let nextId: string | undefined;
    try {
      const pending = result(await api.GET("/api/v1/admin/reviews", {
        params: { query: { offset: 0, limit: 1 } },
      }));
      nextId = pending.items[0]?.id;
    } catch {
      notify({ tone: "warn", message: "游戏已发布，但无法读取下一条待审核游戏，已返回待审核列表。" });
    }
    router.replace(nextId ? `/admin/reviews/${nextId}` : "/admin/reviews");
  }
  async function review(action: "approve" | "discard", coreId?: string) {
    if (!detail.data || busy) {
      return;
    }
    setBusy(true);
    const params = { path: { gameId } };
    const body = { version: detail.data.game.version };
    try {
      if (action === "approve") {
        result(
          await api.POST("/api/v1/admin/reviews/{gameId}/approve", {
            params,
            body: { ...body, ...(coreId ? { coreId } : {}) },
          }),
        );
        notify({ tone: "good", message: "游戏已通过审核并发布" });
        await nextReview();
      } else {
        const response = await api.POST(
          "/api/v1/admin/reviews/{gameId}/discard",
          { params, body },
        );
        if (response.error) {
          throw new ApiError(response.error.code, response.error.message, response.response.status);
        }
        notify({ tone: "good", message: "审核条目已丢弃" });
        router.push("/admin/reviews");
      }
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : "审核操作失败，请重试。" });
      detail.reload();
    } finally {
      setBusy(false);
    }
  }
  async function withdraw() {
    if (!detail.data || busy || !canWithdraw) { return; }
    setBusy(true);
    try {
      result(await api.POST("/api/v1/admin/games/{gameId}/withdraw", {
        params: { path: { gameId } }, body: { version: detail.data.game.version },
      }));
      removeCachedListGame(gameId);
      removeCachedGameDetail(gameId);
      notify({ tone: "good", message: "游戏已退回审核，文件与存档已保留" });
      router.replace(`/admin/reviews/${gameId}`);
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : "退回审核失败，请重试。" });
      detail.reload();
    } finally { setBusy(false); }
  }
  async function favorite() {
    if (!detail.data || busy) {
      return;
    }
    setBusy(true);
    hapticTick(12);
    try {
      const nextFavorite = !detail.data.game.favorite;
      await toggleFavorite(gameId, nextFavorite);
      updateCachedListGameFavorite(gameId, nextFavorite);
      updateCachedGameDetailFavorite(gameId, nextFavorite);
      notify({ tone: "good", message: nextFavorite ? "已收藏游戏" : "已取消收藏" });
      detail.reload();
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : "收藏操作失败，请重试。" });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="page-layout page-layout-detail game-detail-page">
      {preview ? (
        <GameDetailPreview game={preview} returnTo={returnTo} />
      ) : (
        <ResourceState resource={detail}>
          {(data) => (
            mode === "user" ? <GameDetailContent
              detail={data}
              mode={mode}
              returnTo={returnTo}
              onFavorite={() => void favorite()}
              onReview={(action) => void review(action)}
              onWithdraw={canWithdraw ? () => void withdraw() : undefined}
              onChange={detail.reload}
              busy={busy}
            /> : <AdminGameDetail
              key={data.game.id}
              detail={data}
              mode={mode}
              onReview={(action, coreId) => void review(action, coreId)}
              onWithdraw={canWithdraw ? () => void withdraw() : undefined}
              onChange={detail.reload}
              busy={busy}
            />
          )}
        </ResourceState>
      )}
    </div>
  );
}
