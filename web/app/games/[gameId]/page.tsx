"use client";
import { useParams, useSearchParams } from "next/navigation";
import { GameDetail } from "@/features/games/game-detail";
import { safeReturnPath } from "@/lib/return-path";

export default function Page() {
  const params = useParams<{ gameId?: string | string[] }>();
  const searchParams = useSearchParams();
  const rawId = Array.isArray(params.gameId) ? params.gameId[0] : params.gameId;
  const gameId = rawId ?? "";
  const rawReturnTo = searchParams.get("returnTo");
  const returnTo = rawReturnTo ? safeReturnPath(rawReturnTo, "/library") : undefined;
  return <GameDetail gameId={gameId} mode="user" returnTo={returnTo} />;
}
