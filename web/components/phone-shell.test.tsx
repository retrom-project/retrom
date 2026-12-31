import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  clearListScrollCache,
  hasListScrollSnapshot,
  peekListScrollRestore,
  registerActiveScrollCapture,
  saveListScrollSnapshot,
} from "@/lib/list-scroll-cache";
import { consumeInAppGameReturn, rememberGameReturnPath } from "@/lib/return-path";
import { PhoneShell } from "./phone-shell";

const nav = vi.hoisted(() => ({ back: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ back: nav.back }),
}));
vi.mock("@/features/auth/auth-provider", () => ({
  useAuth: () => ({ context: { user: { displayName: "Player" } } }),
}));

beforeEach(() => {
  nav.back.mockReset();
  consumeInAppGameReturn();
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("prevents redundant navigation and scrolls to top when tapping the active root tab, while allowing reset from scoped sub-views", () => {
  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  Object.defineProperty(window, "scrollY", { value: 480, configurable: true, writable: true });

  const view = render(
    <PhoneShell pathname="/library" search="">
      <div>content</div>
    </PhoneShell>,
  );

  const libraryTab = screen.getByRole("link", { name: "游戏库" });
  const sameTabClick = fireEvent.click(libraryTab);
  expect(sameTabClick).toBe(false);
  expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });

  // Inside a directory (/library?platformInstanceId=dir-1), tapping "游戏库" navigates back to /library.
  scrollTo.mockClear();
  view.rerender(
    <PhoneShell pathname="/library" search="platformInstanceId=dir-1">
      <div>content</div>
    </PhoneShell>,
  );
  const resetClick = fireEvent.click(screen.getByRole("link", { name: "游戏库" }));
  expect(resetClick).toBe(true);
  expect(scrollTo).not.toHaveBeenCalled();
});

it("pops history for in-app game detail returns and falls back to link navigation for deep links", () => {
  window.history.pushState(null, "", "/library?platformInstanceId=nes");
  window.history.pushState(null, "", "/games/g-1");
  rememberGameReturnPath("g-1", "/library?platformInstanceId=nes");

  const view = render(
    <PhoneShell pathname="/games/g-1" search="">
      <div>detail</div>
    </PhoneShell>,
  );
  const header = screen.getByRole("banner");
  const backLink = within(header).getByRole("link", { name: "游戏库" });
  const inAppClick = fireEvent.click(backLink);
  expect(inAppClick).toBe(false);
  expect(nav.back).toHaveBeenCalledOnce();

  // Without an in-app origin (e.g., direct deep link / reload), clicking navigates via the link href.
  nav.back.mockClear();
  view.rerender(
    <PhoneShell pathname="/games/g-2" search="">
      <div>detail-2</div>
    </PhoneShell>,
  );
  const deepClick = fireEvent.click(within(header).getByRole("link", { name: "游戏库" }));
  expect(deepClick).toBe(true);
  expect(nav.back).not.toHaveBeenCalled();
});

it("shows contextual back headers on secondary /me pages without looping back into a visited game detail", () => {
  window.history.pushState(null, "", "/me");
  window.history.pushState(null, "", "/favorites");

  const view = render(
    <PhoneShell pathname="/me" search="">
      <div>me</div>
    </PhoneShell>,
  );
  const header = screen.getByRole("banner");
  expect(within(header).getByRole("link", { name: "Retrom" })).toBeVisible();

  // Navigating from /me -> /favorites shows "< 我的" and pops history.
  view.rerender(
    <PhoneShell pathname="/favorites" search="">
      <div>favorites</div>
    </PhoneShell>,
  );
  const favBack = within(header).getByRole("link", { name: "我的" });
  expect(fireEvent.click(favBack)).toBe(false);
  expect(nav.back).toHaveBeenCalledOnce();

  // After returning to /favorites from /games/g-1, header still points to "< 我的" (never back into /games/g-1).
  nav.back.mockClear();
  view.rerender(
    <PhoneShell pathname="/games/g-1" search="">
      <div>detail</div>
    </PhoneShell>,
  );
  view.rerender(
    <PhoneShell pathname="/favorites" search="">
      <div>favorites</div>
    </PhoneShell>,
  );
  const backAfterDetail = within(header).getByRole("link", { name: "我的" });
  expect(backAfterDetail).toHaveAttribute("href", "/me");
  expect(fireEvent.click(backAfterDetail)).toBe(true);
  expect(nav.back).not.toHaveBeenCalled();

  // Opening /account from /library avatar shows "< 游戏库" and pops history.
  view.rerender(
    <PhoneShell pathname="/library" search="">
      <div>library</div>
    </PhoneShell>,
  );
  view.rerender(
    <PhoneShell pathname="/account" search="">
      <div>account</div>
    </PhoneShell>,
  );
  const accountBack = within(header).getByRole("link", { name: "游戏库" });
  expect(fireEvent.click(accountBack)).toBe(false);
  expect(nav.back).toHaveBeenCalledOnce();
});

it("keeps the mobile header transparent at scroll top and marks scrolled once scrolled", () => {
  Object.defineProperty(window, "scrollY", { value: 0, configurable: true, writable: true });
  render(
    <PhoneShell pathname="/rooms" search="">
      <div>rooms</div>
    </PhoneShell>,
  );
  const header = screen.getByRole("banner");
  expect(header).not.toHaveAttribute("data-scrolled");

  Object.defineProperty(window, "scrollY", { value: 32, configurable: true, writable: true });
  fireEvent.scroll(window);
  expect(header).toHaveAttribute("data-scrolled", "true");

  Object.defineProperty(window, "scrollY", { value: 0, configurable: true, writable: true });
  fireEvent.scroll(window);
  expect(header).not.toHaveAttribute("data-scrolled");
});

it("captures active list scroll before opening /account from the avatar and requests restore on back", () => {
  clearListScrollCache();
  window.history.pushState(null, "", "/library?tagId=hack");
  const unregister = registerActiveScrollCapture(() => {
    saveListScrollSnapshot({
      href: "/library?tagId=hack",
      page: { items: [{ id: "g-1" }], total: 100, offset: 0, limit: 24 },
      scrollY: 3200,
      gameId: "g-1",
      viewMode: "grid",
    });
  });

  const view = render(
    <PhoneShell pathname="/library" search="tagId=hack">
      <div>library</div>
    </PhoneShell>,
  );
  fireEvent.click(screen.getByRole("link", { name: "账户设置" }));
  expect(hasListScrollSnapshot("/library?tagId=hack")).toBe(true);
  unregister();

  window.history.pushState(null, "", "/account");
  view.rerender(
    <PhoneShell pathname="/account" search="">
      <div>account</div>
    </PhoneShell>,
  );
  const backLink = within(screen.getByRole("banner")).getByRole("link", { name: "游戏库" });
  expect(fireEvent.click(backLink)).toBe(false);
  expect(nav.back).toHaveBeenCalledOnce();
  expect(peekListScrollRestore("/library?tagId=hack")?.scrollY).toBe(3200);
});
