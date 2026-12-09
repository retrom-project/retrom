import { GameDetail } from "@/features/games/game-detail";
import { safeReturnPath } from "@/lib/return-path";

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ gameId: string }>;
  searchParams: Promise<{ returnTo?: string }>;
}) {
  const [{ gameId }, query] = await Promise.all([params, searchParams]);
  const returnTo = query.returnTo ? safeReturnPath(query.returnTo, "/library") : undefined;
  return <GameDetail gameId={gameId} mode="user" returnTo={returnTo} />;
}
