"use client";
import { useCallback, useMemo, useState } from "react";
import type { Game } from "@/lib/api/types";
import { hapticTick } from "@/lib/haptics";
import { rememberGameReturnPath } from "@/lib/return-path";
import { seedGamePreview, updateCachedGameDetailFavorite } from "@/lib/view-cache";
import { useToast } from "@/components/toast-provider";
import { toggleFavorite } from "./api";

export function useGameCardActions({
  game,
  href,
  returnTo,
  onOpen,
  onChange,
}: {
  game: Game;
  href?: string;
  returnTo?: string;
  onOpen?: (gameId: string) => void;
  onChange?: () => void;
}) {
  const [organizing, setOrganizing] = useState(false);
  const [busy, setBusy] = useState(false);
  const ids = useMemo(() => [game.id], [game.id]);
  const { notify } = useToast();
  const target = href ?? `/games/${game.id}`;
  const cover = game.media.find((media) => media.kind === "cover");
  const remember = useCallback(() => {
    seedGamePreview(game);
    rememberGameReturnPath(game.id, returnTo);
    onOpen?.(game.id);
  }, [game, returnTo, onOpen]);

  async function toggle() {
    setBusy(true);
    hapticTick(12);
    try {
      const nextFavorite = !game.favorite;
      await toggleFavorite(game.id, nextFavorite);
      updateCachedGameDetailFavorite(game.id, nextFavorite);
      notify({ tone: "good", message: nextFavorite ? "已收藏游戏" : "已取消收藏" });
      onChange?.();
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : "操作失败，请重试。" });
    } finally {
      setBusy(false);
    }
  }

  return { organizing, setOrganizing, busy, ids, target, cover, remember, toggle };
}
