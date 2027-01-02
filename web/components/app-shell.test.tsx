import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppShell } from "./app-shell";

const state = vi.hoisted(() => ({
  pathname: "/games/shared-game", search: "", replace: vi.fn(),
  context: { initialized: true, user: null as null | { role: string; displayName: string } },
  appWindow: false as boolean | null,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => state.pathname,
  useSearchParams: () => new URLSearchParams(state.search),
  useRouter: () => ({ replace: state.replace }),
}));
vi.mock("@/features/auth/auth-provider", () => ({ useAuth: () => ({ context: state.context, error: "" }) }));
vi.mock("@/features/pwa/pwa-provider", () => ({ usePwa: () => ({ appWindow: state.appWindow }) }));
vi.mock("@/lib/use-phone-layout", () => ({ usePhoneLayout: () => false }));
vi.mock("./service-health", () => ({ ServiceHealth: () => null }));

beforeEach(() => {
  state.pathname = "/games/shared-game";
  state.search = "";
  state.context = { initialized: true, user: null };
  state.appWindow = false;
  window.history.replaceState(null, "", state.pathname);
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); vi.clearAllMocks(); window.history.replaceState(null, "", "/"); });

it("preserves the protected path, query and fragment when opening login", () => {
  state.search = "from=shared&filter=%E4%B8%AD%E6%96%87";
  const destination = `${state.pathname}?${state.search}#details`;
  window.history.replaceState(null, "", destination);
  render(<AppShell>Protected game</AppShell>);
  expect(state.replace).toHaveBeenCalledWith(`/login?returnTo=${encodeURIComponent(destination)}`);
});

it("uses the login route snapshot even when browser history has advanced to the destination", () => {
  const destination = "/games/shared-game?from=shared#details";
  state.pathname = "/login";
  state.search = `returnTo=${encodeURIComponent(destination)}`;
  state.context = { initialized: true, user: { role: "user", displayName: "Player" } };
  window.history.replaceState(null, "", destination);
  const replaceDocument = vi.fn();
  vi.stubGlobal("location", { replace: replaceDocument });
  render(<AppShell>Login</AppShell>);
  expect(replaceDocument).toHaveBeenCalledWith(destination);
  expect(replaceDocument).not.toHaveBeenCalledWith("/");
});

it("leaves failed or pending logins on the same login page", () => {
  state.pathname = "/login";
  state.search = "returnTo=%2Fgames%2Fshared-game";
  render(<AppShell>Login</AppShell>);
  expect(state.replace).not.toHaveBeenCalled();
});

it("opens the home page when login has no return destination", () => {
  state.pathname = "/login";
  state.context = { initialized: true, user: { role: "user", displayName: "Player" } };
  window.history.replaceState(null, "", "/login");
  const replaceDocument = vi.fn();
  vi.stubGlobal("location", { replace: replaceDocument });
  render(<AppShell>Login</AppShell>);
  expect(replaceDocument).toHaveBeenCalledWith("/");
});

it("leaves the anonymous route cache behind after authentication", () => {
  const destination = "/games/shared-game?from=shared#details";
  const replaceDocument = vi.fn();
  state.pathname = "/login";
  state.search = `returnTo=${encodeURIComponent(destination)}`;
  state.context = { initialized: true, user: { role: "user", displayName: "Player" } };
  vi.stubGlobal("location", { replace: replaceDocument });
  render(<AppShell>Login</AppShell>);
  expect(replaceDocument).toHaveBeenCalledWith(destination);
  expect(state.replace).not.toHaveBeenCalled();
});

it("renders the compact navigation drawer with a pinned full-width context switch footer and restores focus", () => {
  state.pathname = "/";
  state.context = { initialized: true, user: { role: "admin", displayName: "Admin" } };
  render(<AppShell>Home</AppShell>);
  const trigger = screen.getByRole("button", { name: "打开主要导航" });
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  const dialog = screen.getByRole("dialog", { name: "Retrom 导航" });
  expect(dialog).toHaveClass("compact-navigation-sheet");
  const body = dialog.querySelector(".responsive-sheet-body");
  const footer = dialog.querySelector(".responsive-sheet-footer");
  expect(body?.querySelector(".side-nav")).not.toBeNull();
  expect(footer).not.toBeNull();
  const switchLink = within(footer as HTMLElement).getByRole("link", { name: "管理后台" });
  expect(switchLink).toHaveClass("context-switch");
  expect(switchLink).not.toHaveClass("button");
  expect(switchLink).toHaveAttribute("href", "/admin/imports");
  expect(switchLink.querySelector("svg.nav-icon")).not.toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "关闭Retrom 导航" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
});

it("renders the return-to-user switch in admin drawer and omits drawer footer for ordinary users", () => {
  state.pathname = "/admin/games";
  state.context = { initialized: true, user: { role: "admin", displayName: "Admin" } };
  const adminView = render(<AppShell>Admin</AppShell>);
  expect(screen.getByRole("link", { name: "语义检索" })).toHaveAttribute("href", "/admin/search");
  expect(screen.queryByRole("link", { name: "检索与语义" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "打开主要导航" }));
  const adminFooter = screen.getByRole("dialog").querySelector(".responsive-sheet-footer");
  const returnLink = within(adminFooter as HTMLElement).getByRole("link", { name: "返回用户侧" });
  expect(returnLink).toHaveClass("context-switch");
  expect(returnLink).toHaveAttribute("href", "/");
  expect(returnLink.querySelector("svg.nav-icon")).not.toBeNull();
  fireEvent.click(returnLink);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  adminView.unmount();

  state.pathname = "/";
  state.context = { initialized: true, user: { role: "user", displayName: "Player" } };
  render(<AppShell>Home</AppShell>);
  fireEvent.click(screen.getByRole("button", { name: "打开主要导航" }));
  expect(screen.getByRole("dialog").querySelector(".responsive-sheet-footer")).toBeNull();
});
