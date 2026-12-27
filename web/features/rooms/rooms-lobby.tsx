"use client";
import { useCallback, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/features/auth/auth-provider";
import { api, result } from "@/lib/api/client";
import { useResource } from "@/lib/use-resource";
import { usePhoneLayout } from "@/lib/use-phone-layout";
import { getCachedRooms, setCachedRooms } from "@/lib/view-cache";
import { MobilePullToRefresh } from "@/components/mobile-pull-to-refresh";
import { ResourceState } from "@/components/resource-state";
import { AppIcon } from "@/components/app-icon";
import { useToast } from "@/components/toast-provider";

export function RoomsLobby() {
  const { context } = useAuth();
  const phone = usePhoneLayout();
  const userId = context?.user?.id ?? "";
  const [inviteCode, setInviteCode] = useState("");
  const [joining, setJoining] = useState(false);
  const [closingId, setClosingId] = useState<string | null>(null);
  const router = useRouter();
  const { notify } = useToast();

  const loader = useCallback(async () => {
    return result(await api.GET("/api/v1/rooms"));
  }, []);
  const rooms = useResource(loader, {
    initialData: getCachedRooms(),
    onSuccess: setCachedRooms,
  });

  async function handleCloseRoom(roomId: string) {
    if (closingId) { return; }
    setClosingId(roomId);
    try {
      const res = await api.DELETE("/api/v1/rooms/{roomId}", { params: { path: { roomId } } });
      if (res.error) { throw new Error(res.error.message); }
      notify({ tone: "good", message: "已关闭联机房间。" });
      await rooms.reload();
    } catch (error) {
      notify({ tone: "bad", message: error instanceof Error ? error.message : "关闭房间失败。" });
    } finally {
      setClosingId(null);
    }
  }

  async function handleJoinByCode(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = inviteCode.trim().toUpperCase();
    if (!trimmed || joining) { return; }
    setJoining(true);
    try {
      const room = result(
        await api.POST("/api/v1/rooms/join-by-code", {
          body: { inviteCode: trimmed },
        }),
      );
      router.push(`/rooms/${room.id}`);
    } catch (error) {
      notify({ tone: "bad", message: error instanceof Error ? error.message : "无效或已过期的邀请码。" });
    } finally {
      setJoining(false);
    }
  }

  return (
    <section className="page rooms-lobby-page">
      <MobilePullToRefresh enabled={phone} onRefresh={rooms.reload} />
      <header className="page-head rooms-lobby-head">
        <div>
          <h1>联机大厅</h1>
          <p className="rooms-lobby-subtitle">加入朋友开启的远程同乐或观战房间；也可以在任意游戏详情页创建房间。</p>
        </div>
        {!phone ? (
          <button className="button secondary" onClick={() => void rooms.reload()}>
            刷新列表
          </button>
        ) : null}
      </header>

      <form className="rooms-join-bar" onSubmit={(e) => void handleJoinByCode(e)}>
        <input
          type="text"
          className="rooms-code-input"
          value={inviteCode}
          onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
          placeholder="输入 8 位房间邀请码"
          maxLength={16}
          aria-label="房间邀请码"
        />
        <button className="button" type="submit" disabled={joining || inviteCode.trim().length < 8}>
          <AppIcon name="gamepad-2" />
          {joining ? "正在加入…" : "通过邀请码加入"}
        </button>
      </form>

      <ResourceState resource={rooms}>
        {(data) =>
          data.items.length === 0 ? (
            <div className="rooms-empty-state">
              <div className="rooms-empty-icon" aria-hidden="true">
                <AppIcon name="gamepad-2" />
              </div>
              <h2>当前暂无进行中的联机房间</h2>
              <p>打开任意游戏详情页点击“创建联机房间”，即可邀请好友一起同屏游玩或观战。</p>
              <Link className="button" href="/library">前往游戏库</Link>
            </div>
          ) : (
            <div className="rooms-grid">
              {data.items.map((room) => (
                <article key={room.id} className="room-card">
                  <div className="room-card-cover">
                    {room.gameCoverUrl ? (
                      <Image src={room.gameCoverUrl} fill unoptimized sizes="84px" alt={room.gameTitle} />
                    ) : (
                      <div className="room-card-placeholder">
                        <AppIcon name="gamepad-2" />
                      </div>
                    )}
                  </div>
                  <div className="room-card-body">
                    <div className="room-card-head">
                      <strong>{room.gameTitle}</strong>
                      <small>{room.directoryName} · {room.coreId}</small>
                    </div>
                    <div className="room-card-meta">
                      <span>房主：{room.hostUserId === userId ? `${room.hostDisplayName}（你）` : room.hostDisplayName}</span>
                      <span>
                        座位 {room.seats.ports.length}/{room.maxPlayers}
                        {room.spectatorCount > 0 ? ` · 观战 ${room.spectatorCount}` : ""}
                      </span>
                    </div>
                    <div className="room-card-actions">
                      {room.hostUserId === userId ? (
                        <>
                          <button
                            className="button secondary"
                            disabled={closingId === room.id}
                            onClick={() => void handleCloseRoom(room.id)}
                          >
                            {closingId === room.id ? "关闭中…" : "关闭房间"}
                          </button>
                          <Link className="button" href={`/play/${room.hostRunId}?returnTo=%2Frooms&roomId=${room.id}`}>
                            回到房主画面
                          </Link>
                        </>
                      ) : (
                        <Link className="button" href={`/rooms/${room.id}`}>
                          进入房间
                        </Link>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )
        }
      </ResourceState>
    </section>
  );
}
