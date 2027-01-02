"use client";
import Link from "next/link";
import { PhoneShell } from "./phone-shell";
import { usePhoneLayout } from "@/lib/use-phone-layout";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Fragment, Suspense, useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { AppIcon } from "./app-icon";
import type { AppIconName } from "./app-icon";
import { BrandMark } from "./brand-mark";
import { ResponsiveSheet } from "./responsive-sheet";
import { ServiceHealth } from "./service-health";
import { SidebarAccount } from "./sidebar-account";
import { useAuth } from "@/features/auth/auth-provider";
import { authenticationReturnPath, isAuthenticationRoute } from "@/features/auth/return-path";
import { PwaNotice } from "@/features/pwa/pwa-controls";
import { usePwa } from "@/features/pwa/pwa-provider";
const userNav: Array<[string, string, AppIconName]> = [
  ["/", "首页", "home"],
  ["/library", "游戏库", "library"],
  ["/rooms", "联机大厅", "gamepad-2"],
  ["/saves", "我的存档", "save"],
  ["/favorites", "我的收藏", "heart"],
  ["/recent", "最近游玩", "history"],
];
const adminNav: Array<[string, string, AppIconName]> = [
  ["/admin/imports", "游戏入库", "download"],
  ["/admin/imports/server", "来源扫描", "database"],
  ["/admin/reviews", "待审核", "check"],
  ["/admin/games", "游戏管理", "library"],
  ["/admin/tags", "标签管理", "list"],
  ["/admin/platform-instances", "游戏目录", "folder"],
  ["/admin/bios", "运行依赖", "chip"],
  ["/admin/backup", "数据备份", "storage"],
  ["/admin/search", "检索与语义", "search"],
  ["/admin/logs", "系统日志", "warning"],
  ["/admin/users", "用户管理", "user"],
];
export function AppShell({ children }: { children: ReactNode }) {
  return <Suspense fallback={<main className="auth-route-loading" role="status">正在确认账号状态…</main>}>
    <AppShellContent>{children}</AppShellContent>
  </Suspense>;
}
function shellContentKey(pathname: string, allowNsfw: boolean | undefined) {
  if (
    pathname.startsWith("/admin") ||
    pathname === "/account" ||
    pathname.startsWith("/games/")
  ) {
    return "stable";
  }
  return String(Boolean(allowNsfw));
}

function isChromelessRoute(pathname: string) {
  return pathname.startsWith("/play/") || pathname.startsWith("/immersive") || pathname.startsWith("/rooms/");
}

function AuthCheckingView({
  phone,
  pathname,
  search,
  publicRoute,
}: {
  phone: boolean;
  pathname: string;
  search: string;
  publicRoute: boolean;
}) {
  if (phone && !publicRoute && !pathname.startsWith("/admin") && !isChromelessRoute(pathname)) {
    return (
      <PhoneShell pathname={pathname} search={search}>
        <div className="auth-route-loading" role="status">
          正在确认账号状态…
        </div>
      </PhoneShell>
    );
  }
  return (
    <main className="auth-route-loading" role="status">
      正在确认账号状态…
    </main>
  );
}

function AppShellContent({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const phone = usePhoneLayout();
  const router = useRouter();
  const { context, error, refresh } = useAuth();
  const appWindow = usePwa()?.appWindow;
  const publicRoute = isAuthenticationRoute(pathname);
  useEffect(() => {
    if (!context) {
      return;
    }
    if (!context.initialized && pathname !== "/setup") {
      router.replace("/setup");
    } else if (context.initialized && !context.user && !publicRoute) {
      const hash = window.location.pathname === pathname ? window.location.hash : "";
      const destination = pathname + (search ? `?${search}` : "") + hash;
      router.replace(`/login?returnTo=${encodeURIComponent(destination)}`);
    } else if (context.user && publicRoute) {
      // Authentication must discard cached anonymous routes, including their fragments.
      location.replace(authenticationReturnPath(search));
    } else if (context.user && appWindow && pathname.startsWith("/admin")) {
      router.replace("/");
    }
  }, [context, pathname, search, publicRoute, router, appWindow]);
  if (error) {
    return (
      <main className="auth-route-message" role="alert">
        <h1>服务暂不可用</h1>
        <p>{error}</p>
        <button className="button" onClick={() => void refresh()}>
          重新连接
        </button>
      </main>
    );
  }
  if (!context) {
    return (
      <AuthCheckingView
        phone={phone}
        pathname={pathname}
        search={search}
        publicRoute={publicRoute}
      />
    );
  }
  if (publicRoute) {
    return <>{children}</>;
  }
  if (!context.user || !context.initialized) {
    return (
      <main className="auth-route-loading" role="status">
        正在打开账号入口…
      </main>
    );
  }
  if (pathname.startsWith("/admin") && appWindow !== false) {
    return <main className="auth-route-loading" role="status">正在打开游戏库…</main>;
  }
  if (pathname.startsWith("/admin") && context.user.role !== "admin") {
    return (
      <main className="auth-route-message">
        <h1>没有管理权限</h1>
        <Link className="button" href="/">
          返回首页
        </Link>
      </main>
    );
  }
  if (isChromelessRoute(pathname)) {
    return <>{children}</>;
  }
  const content = (
    <Fragment key={shellContentKey(pathname, context.user.allowNsfw)}>
      {children}
    </Fragment>
  );
  return phone && !pathname.startsWith("/admin") ? (
    <PhoneShell pathname={pathname} search={search}><PwaNotice />{content}</PhoneShell>
  ) : (
    <StandardShell pathname={pathname}><PwaNotice />{content}</StandardShell>
  );
}
function Navigation({
  pathname,
  close,
}: {
  pathname: string;
  close?: () => void;
}) {
  const items = pathname.startsWith("/admin") ? adminNav : userNav;
  return (
    <nav className="side-nav" aria-label="主要导航">
      {items.map(([href, title, icon]) => {
        const child = href === "/admin/imports/server" || href === "/admin/reviews";
        const active = pathname === href || (href !== "/" && href !== "/admin/imports" && pathname.startsWith(`${href}/`));
        const context = href === "/admin/imports" && !active && (pathname.startsWith("/admin/imports/") || pathname.startsWith("/admin/reviews"));
        return (
          <Link
            key={href}
            href={href}
            prefetch={false}
            onClick={close}
            className={`nav-link${child ? " nav-child" : ""}${active ? " is-active" : ""}${context ? " is-context" : ""}`}
            aria-current={active ? "page" : undefined}
          >
            <AppIcon className="nav-icon" name={icon} />
            <span>{title}</span>
          </Link>
        );
      })}
    </nav>
  );
}
function ContextSwitchLink({
  admin,
  onNavigate,
}: {
  admin: boolean;
  onNavigate?: () => void;
}) {
  return (
    <Link
      className="context-switch"
      href={admin ? "/" : "/admin/imports"}
      prefetch={false}
      onClick={onNavigate}
    >
      <AppIcon className="nav-icon" name={admin ? "arrow-left" : "settings"} />
      {admin ? "返回用户侧" : "管理后台"}
    </Link>
  );
}
function StandardShell({
  pathname,
  children,
}: {
  pathname: string;
  children: ReactNode;
}) {
  const { context } = useAuth();
  const pwa = usePwa();
  const canManage = context?.user?.role === "admin" && (!pwa || pwa.appWindow === false);
  const [menu, setMenu] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const admin = pathname.startsWith("/admin");
  const title =
    [...userNav, ...adminNav].find(([href]) => href === pathname)?.[1] ??
    "Retrom";
  return (
    <div className={`app-frame${admin ? " admin-app-frame" : ""}`}>
      <aside className="sidebar">
        <Link className="brand" href="/" prefetch={false}>
          <BrandMark />
          <span>
            <strong>Retrom</strong>
            <small>复古游戏管理平台</small>
          </span>
        </Link>
        <Navigation pathname={pathname} />
        <div className="sidebar-foot">
          <SidebarAccount />
          {canManage ? <ContextSwitchLink admin={admin} /> : null}
        </div>
      </aside>
      <CompactHeader
        admin={admin}
        title={title}
        menuOpen={menu}
        menuButtonRef={menuButtonRef}
        onMenu={() => setMenu(true)}
      />
      <div className="app-body">
        <main className="content">{children}</main>
      </div>
      <nav className="phone-navigation" aria-label="手机主导航">
        {[
          ["/", "首页", "home"],
          ["/library", "游戏库", "library"],
          ["/rooms", "联机", "gamepad-2"],
          ["/me", "我的", "user"],
        ].map(([href, label, icon]) => (
          <Link
            key={href}
            href={href}
            prefetch={false}
            aria-current={pathname === href || (href === "/rooms" && pathname.startsWith("/rooms/")) ? "page" : undefined}
          >
            <AppIcon name={icon as AppIconName} />
            <span>{label}</span>
          </Link>
        ))}
      </nav>
      <ResponsiveSheet
        open={menu}
        title="Retrom 导航"
        placement="left"
        className="compact-navigation-sheet"
        returnFocusRef={menuButtonRef}
        onClose={() => setMenu(false)}
        footer={
          canManage ? (
            <ContextSwitchLink
              admin={admin}
              onNavigate={() => setMenu(false)}
            />
          ) : undefined
        }
      >
        <Navigation pathname={pathname} close={() => setMenu(false)} />
      </ResponsiveSheet>
    </div>
  );
}

function CompactHeader({
  admin,
  title,
  menuOpen,
  menuButtonRef,
  onMenu,
}: {
  admin: boolean;
  title: string;
  menuOpen: boolean;
  menuButtonRef: RefObject<HTMLButtonElement | null>;
  onMenu: () => void;
}) {
  const { context } = useAuth();
  return (
    <header className={`compact-app-bar is-${admin ? "admin" : "user"}`}>
      <button
        ref={menuButtonRef}
        type="button"
        className="compact-nav-trigger"
        aria-label="打开主要导航"
        aria-haspopup="dialog"
        aria-expanded={menuOpen}
        onClick={onMenu}
      >
        <AppIcon name="menu" />
      </button>
      <strong className="compact-page-title">{title}</strong>
      <div className="compact-app-actions">
        <ServiceHealth compact />
        <Link
          href="/account"
          prefetch={false}
          className="compact-account-trigger"
          aria-label="账户设置"
        >
          <span>{context?.user?.displayName.slice(0, 1)}</span>
        </Link>
      </div>
    </header>
  );
}
