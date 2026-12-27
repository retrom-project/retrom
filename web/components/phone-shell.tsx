"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import { AppIcon } from "./app-icon";
import type { AppIconName } from "./app-icon";
import { BrandMark } from "./brand-mark";
import { useAuth } from "@/features/auth/auth-provider";
import { hapticTick } from "@/lib/haptics";
import { requestListScrollRestore } from "@/lib/list-scroll-cache";
import { useHasListScrollSnapshot } from "@/lib/use-list-scroll-restore";
import { returnBackLabel, useGameReturnPath } from "@/lib/return-path";
export function PhoneShell({
  pathname,
  search = "",
  children,
}: {
  pathname: string;
  search?: string;
  children: ReactNode;
}) {
  const { context } = useAuth();
  const detail = pathname.startsWith("/games/");
  const gameId = detail ? pathname.slice("/games/".length).split("/")[0] ?? "" : "";
  const explicitReturn = detail ? (new URLSearchParams(search).get("returnTo") ?? undefined) : undefined;
  const backHref = useGameReturnPath(gameId, explicitReturn);
  const restoreOnBack = useHasListScrollSnapshot(backHref, detail);
  return (
    <div className="phone-app-frame">
      <header className="phone-app-header">
        {detail ? (
          <Link
            className="phone-back"
            href={backHref}
            scroll={!restoreOnBack}
            onClick={() => requestListScrollRestore(backHref)}
          >
            <AppIcon name="arrow-left" />
            <strong>{returnBackLabel(backHref)}</strong>
          </Link>
        ) : (
          <Link className="phone-brand" href="/">
            <BrandMark />
            <strong>Retrom</strong>
          </Link>
        )}
        <Link className="phone-avatar" href="/account" aria-label="账户设置">
          <span>
            <span className="phone-avatar-initial">
              {context?.user?.displayName.slice(0, 1)}
            </span>
          </span>
        </Link>
      </header>
      <main className="phone-content">{children}</main>
      <nav className="phone-bottom-nav" aria-label="手机主导航">
        {links.map(([href, label, icon]) => (
          <Link
            key={href}
            href={href}
            aria-current={active(pathname, href) ? "page" : undefined}
            onClick={(event) => {
              hapticTick(8);
              if (pathname === href && !search) {
                event.preventDefault();
                if (window.scrollY > 0) {
                  const reduced =
                    typeof window.matchMedia === "function" &&
                    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
                  window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
                }
              }
            }}
          >
            <AppIcon name={icon} />
            <span>{label}</span>
          </Link>
        ))}
      </nav>
    </div>
  );
}
const links: Array<[string, string, AppIconName]> = [
  ["/", "首页", "home"],
  ["/library", "游戏库", "library"],
  ["/rooms", "联机", "gamepad-2"],
  ["/me", "我的", "user"],
];
function active(path: string, href: string) {
  if (href === "/library") {
    return path === "/library" || path.startsWith("/games/");
  }
  if (href === "/rooms") {
    return path === "/rooms" || path.startsWith("/rooms/");
  }
  if (href === "/me") {
    return ["/me", "/account", "/saves", "/favorites", "/recent"].includes(
      path,
    );
  }
  return path === href;
}
