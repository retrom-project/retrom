"use client";
import { useCallback, useMemo, useState } from "react";
import type { Game } from "@/lib/api/types";
import { rememberGameReturnPath } from "@/lib/return-path";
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
    rememberGameReturnPath(game.id, returnTo);
    onOpen?.(game.id);
  }, [game.id, returnTo, onOpen]);

  async function toggle() {
    setBusy(true);
    try {
      await toggleFavorite(game.id, !game.favorite);
      notify({ tone: "good", message: game.favorite ? "已取消收藏" : "已收藏游戏" });
      onChange?.();
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : "操作失败，请重试。" });
    } finally {
      setBusy(false);
    }
  }

  return { organizing, setOrganizing, busy, ids, target, cover, remember, toggle };
}
