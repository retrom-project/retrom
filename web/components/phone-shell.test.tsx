import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PhoneShell } from "./phone-shell";

vi.mock("@/features/auth/auth-provider", () => ({
  useAuth: () => ({ context: { user: { displayName: "Player" } } }),
}));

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
