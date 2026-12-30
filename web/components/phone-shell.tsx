"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { AppIcon } from "./app-icon";
import type { AppIconName } from "./app-icon";
import { BrandMark } from "./brand-mark";
import { useAuth } from "@/features/auth/auth-provider";
import { hapticTick } from "@/lib/haptics";
import { captureActiveScrollSnapshot, requestListScrollRestore } from "@/lib/list-scroll-cache";
import { useHasListScrollSnapshot } from "@/lib/use-list-scroll-restore";
import {
  canPopGameReturn,
  consumeInAppGameReturn,
  returnBackLabel,
  useGameReturnPath,
} from "@/lib/return-path";

type RouteEntry = { pathname: string; full: string };

const SUB_ROUTES = new Set(["/favorites", "/saves", "/recent", "/account"]);
const ACCOUNT_POP_ORIGINS = new Set(["/", "/library", "/rooms", "/me"]);

function resolveSubBack(
  pathname: string,
  search: string,
  previous: RouteEntry | null,
): { href: string; label: string; canPop: boolean } {
  const canHistoryBack = typeof window !== "undefined" && window.history.length > 1;
  if (pathname === "/account" && previous && ACCOUNT_POP_ORIGINS.has(previous.pathname)) {
    return {
      href: previous.full,
      label: returnBackLabel(previous.pathname),
      canPop: canHistoryBack,
    };
  }
  if (
    pathname === "/saves" &&
    new URLSearchParams(search).has("gameId") &&
    previous &&
    (previous.pathname === "/" || previous.pathname.startsWith("/games/"))
  ) {
    return {
      href: previous.full,
      label: returnBackLabel(previous.pathname),
      canPop: canHistoryBack,
    };
  }
  return {
    href: "/me",
    label: "我的",
    canPop: canHistoryBack && previous?.pathname === "/me",
  };
}

function fullRoute(pathname: string, search: string): string {
  return search ? `${pathname}?${search}` : pathname;
}

export function PhoneShell({
  pathname,
  search = "",
  children,
}: {
  pathname: string;
  search?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const { context } = useAuth();
  const full = fullRoute(pathname, search);
  const [navHistory, setNavHistory] = useState<{
    current: RouteEntry;
    previous: RouteEntry | null;
  }>(() => ({ current: { pathname, full }, previous: null }));

  if (navHistory.current.full !== full) {
    const previous =
      navHistory.current.pathname !== pathname
        ? navHistory.current
        : navHistory.previous;
    setNavHistory({ current: { pathname, full }, previous });
  }

  return (
    <div className="phone-app-frame">
      <PhoneHeader
        pathname={pathname}
        search={search}
        previous={navHistory.previous}
        displayName={context?.user?.displayName ?? ""}
        onPop={() => {
          if (typeof router.back === "function") {
            router.back();
            return true;
          }
          return false;
        }}
      />
      <main className="phone-content">{children}</main>
      <nav className="phone-bottom-nav" aria-label="手机主导航">
        {links.map(([href, label, icon]) => (
          <Link
            key={href}
            href={href}
            prefetch={false}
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

function PhoneHeader({
  pathname,
  search,
  previous,
  displayName,
  onPop,
}: {
  pathname: string;
  search: string;
  previous: RouteEntry | null;
  displayName: string;
  onPop: () => boolean;
}) {
  const detail = pathname.startsWith("/games/");
  const subRoute = !detail && SUB_ROUTES.has(pathname);
  const gameId = detail ? (pathname.slice("/games/".length).split("/")[0] ?? "") : "";
  const explicitReturn = detail
    ? (new URLSearchParams(search).get("returnTo") ?? undefined)
    : undefined;
  const detailBackHref = useGameReturnPath(gameId, explicitReturn);
  const subBack = resolveSubBack(pathname, search, previous);
  const subCanPop = subRoute && subBack.canPop;
  const backHref = detail ? detailBackHref : subBack.href;
  const backLabel = detail ? returnBackLabel(detailBackHref) : subBack.label;
  const restoreOnBack = useHasListScrollSnapshot(backHref, detail || subRoute);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const update = () => {
      const next = window.scrollY > 8;
      setScrolled((current) => (current === next ? current : next));
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, [pathname]);

  function handleBackClick(event: MouseEvent<HTMLAnchorElement>) {
    hapticTick(8);
    if (detail) {
      requestListScrollRestore(detailBackHref);
      if (canPopGameReturn(gameId, detailBackHref) && onPop()) {
        consumeInAppGameReturn();
        event.preventDefault();
      }
      return;
    }
    if (subRoute) {
      requestListScrollRestore(subBack.href);
    }
    if (subCanPop && onPop()) {
      event.preventDefault();
    }
  }

  return (
    <header className="phone-app-header" data-scrolled={scrolled ? "true" : undefined}>
      {detail || subRoute ? (
        <Link
          className="phone-back"
          href={backHref}
          prefetch={false}
          scroll={!restoreOnBack}
          onClick={handleBackClick}
        >
          <AppIcon name="arrow-left" />
          <strong>{backLabel}</strong>
        </Link>
      ) : (
        <Link className="phone-brand" href="/" prefetch={false}>
          <BrandMark />
          <strong>Retrom</strong>
        </Link>
      )}
      <Link
        className="phone-avatar"
        href="/account"
        prefetch={false}
        aria-label="账户设置"
        onClick={() => captureActiveScrollSnapshot()}
      >
        <span>
          <span className="phone-avatar-initial">{displayName.slice(0, 1)}</span>
        </span>
      </Link>
    </header>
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
    return ["/me", "/account", "/saves", "/favorites", "/recent"].includes(path);
  }
  return path === href;
}
