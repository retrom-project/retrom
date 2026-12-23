import { PlayerShell } from "@/features/player/player-shell";
import { isReleaseMode } from "@/lib/retrom-mode";

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ runId: string }>;
  searchParams: Promise<{ returnTo?: string; contentLoading?: string; roomId?: string }>;
}) {
  const { runId } = await params;
  const query = await searchParams;
  return (
    <PlayerShell
      runId={runId}
      returnTo={query.returnTo ?? "/library"}
      roomId={query.roomId}
      contentLoading={
        query.contentLoading === "PRELOAD" ? "PRELOAD" : "ON_DEMAND"
      }
      defaultDebugOpen={!isReleaseMode()}
    />
  );
}
