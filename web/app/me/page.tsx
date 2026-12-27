"use client";
import Link from "next/link";
import { useAuth } from "@/features/auth/auth-provider";
import { AppIcon } from "@/components/app-icon";
import { usePwa } from "@/features/pwa/pwa-provider";

export default function Page() {
  const { context, logout } = useAuth();
  const pwa = usePwa();
  const user = context?.user;
  const displayName = user?.displayName || "玩家";
  const subtitle = [
    user?.username ? `@${user.username}` : "",
    user?.role === "admin" ? "管理员" : "玩家账号",
  ]
    .filter(Boolean)
    .join(" · ");
  const canManage = user?.role === "admin" && (!pwa || pwa.appWindow === false);

  return (
    <div className="phone-profile">
      <section className="phone-profile-identity" aria-label="当前账号">
        <span aria-hidden="true">{displayName.slice(0, 1)}</span>
        <div>
          <strong>{displayName}</strong>
          <p>{subtitle}</p>
        </div>
      </section>

      <nav className="phone-profile-links" aria-label="游戏数据">
        <Link href="/saves">
          <AppIcon name="save" />
          <span>我的存档</span>
          <AppIcon name="arrow-right" className="phone-profile-chevron" />
        </Link>
        <Link href="/favorites">
          <AppIcon name="heart" />
          <span>我的收藏</span>
          <AppIcon name="arrow-right" className="phone-profile-chevron" />
        </Link>
        <Link href="/recent">
          <AppIcon name="history" />
          <span>最近游玩</span>
          <AppIcon name="arrow-right" className="phone-profile-chevron" />
        </Link>
      </nav>

      <nav className="phone-profile-links" aria-label="账户与管理">
        <Link href="/account">
          <AppIcon name="user" />
          <span>账户设置</span>
          <AppIcon name="arrow-right" className="phone-profile-chevron" />
        </Link>
        {canManage ? (
          <Link href="/admin/games">
            <AppIcon name="settings" />
            <span>管理游戏库</span>
            <AppIcon name="arrow-right" className="phone-profile-chevron" />
          </Link>
        ) : null}
      </nav>

      <button className="button secondary" type="button" onClick={() => void logout()}>
        退出登录
      </button>
    </div>
  );
}
