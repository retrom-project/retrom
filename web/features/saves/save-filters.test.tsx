import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SaveFilters } from "./save-filters";
import type { SaveFiltersValue } from "./save-filters";

const mocks = vi.hoisted(() => ({ phone: false }));
vi.mock("@/lib/use-phone-layout", () => ({ usePhoneLayout: () => mocks.phone }));

afterEach(() => {
  mocks.phone = false;
  cleanup();
});

const base: SaveFiltersValue = { q: "", kind: "", sort: "recent" };

it("renders desktop save filters inline without a game dropdown or reset button", () => {
  const onChange = vi.fn();
  render(
    <SaveFilters
      value={{ ...base, q: "boss", kind: "checkpoint", sort: "title" }}
      total={6}
      onChange={onChange}
    />,
  );
  expect(screen.getByRole("searchbox", { name: "搜索存档" })).toHaveValue("boss");
  expect(screen.getByRole("combobox", { name: "存档类型" })).toHaveValue("checkpoint");
  expect(screen.getByRole("combobox", { name: "排列" })).toHaveValue("title");
  expect(screen.queryByRole("button", { name: "游戏" })).toBeNull();
  expect(screen.queryByRole("button", { name: "重置" })).toBeNull();

  fireEvent.change(screen.getByRole("combobox", { name: "存档类型" }), {
    target: { value: "game_save" },
  });
  expect(onChange).toHaveBeenCalledWith({ q: "boss", kind: "game_save", sort: "title" });
});

it("collapses mobile save filters behind a filter trigger with an active count badge", () => {
  mocks.phone = true;
  const onChange = vi.fn();
  render(
    <SaveFilters
      value={{ ...base, kind: "checkpoint", sort: "title" }}
      total={3}
      onChange={onChange}
    />,
  );
  const trigger = screen.getByRole("button", { name: "筛选存档" });
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  expect(trigger).toHaveAttribute("data-filter-count", "2");
  expect(screen.queryByRole("combobox", { name: "存档类型" })).toBeNull();

  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("combobox", { name: "存档类型" })).toHaveValue("checkpoint");
  expect(screen.getByRole("combobox", { name: "排列" })).toHaveValue("title");
  expect(screen.queryByRole("button", { name: "重置筛选" })).toBeNull();
});
