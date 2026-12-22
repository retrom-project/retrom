import { RemotePlayerShell } from "@/features/rooms/remote-player-shell";

export default async function RoomPlayPage({
  params,
}: {
  params: Promise<{ roomId: string }>;
}) {
  const { roomId } = await params;
  return <RemotePlayerShell roomId={roomId} />;
}
