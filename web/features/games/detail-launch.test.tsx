import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Schema } from "@/lib/api/types";
import { DetailLaunch } from "./detail-launch";

const state = vi.hoisted(() => ({
  phone: false,
  loading: false,
  cores: [] as {id: string; name: string; fingerprint: string | null}[],
  bindings: [] as Schema<"RuntimeBinding">[],
  platforms: [] as Schema<"Platform">[],
}));
vi.mock("@/lib/use-phone-layout", () => ({usePhoneLayout: () => state.phone}));
vi.mock("@/lib/use-resource", () => ({useResource: () => ({
  data: state.loading ? null : {cores: state.cores, bindings: state.bindings, providers: [], platforms: state.platforms},
  error: "",
  loading: state.loading,
})}));
vi.mock("@/features/player/launch-button", () => ({LaunchButton: ({children, coreId, disabled}: {
  children: ReactNode; coreId?: string; disabled?: boolean;
}) => <button data-core={coreId} disabled={disabled}>{children}</button>}));
afterEach(() => {cleanup(); state.phone = false; state.loading = false; state.cores = []; state.bindings = []; state.platforms = [];});

const detail: Schema<"GameDetail"> = {
  game: {id: "game", platformInstanceId: "directory", directoryName: "Directory", platformId: "platform",
    title: "Game", titleLetter: "G", sortName: "", description: "", developer: "", publisher: "", genre: "",
    players: null, releaseYear: null, status: "published", source: "server_import", version: 1,
    contentHash: "a".repeat(64), tags: [], media: [], favorite: false, lastPlayedAtMs: null,
    createdAtMs: 0, updatedAtMs: 0},
  files: [], coreIds: ["retired-core"], defaultCoreId: "retired-core", saves: [], favoriteFolderIds: [],
  runtimeConfig: {content: {kind: "SINGLE_FILE", entryFile: "game.bin"}},
};
function editor(value = detail) {
  return <DetailLaunch detail={value} review={false} contentLoading="ON_DEMAND" onContentLoadingChange={vi.fn()} />;
}

it.each([false, true])("disables a directory's removed core without offering unrelated catalog cores (phone=%s)", phone => {
  state.phone = phone;
  state.cores = [{id: "unrelated-core", name: "Other", fingerprint: null}];
  render(editor());
  expect(screen.getByRole("button", {name: "开始游戏"})).toBeDisabled();
  fireEvent.click(screen.getByRole("button", {name: "启动选项"}));
  expect(screen.getByRole("combobox", {name: "运行核心"})).toBeDisabled();
  expect(screen.queryByRole("option", {name: /retired-core|Other/})).toBeNull();
  expect(screen.getByRole("option", {name: "暂无可用运行核心"})).toBeInTheDocument();
});

it("shows a loading placeholder instead of flashing unavailable core while catalog is loading", () => {
  state.loading = true;
  render(editor());
  expect(screen.getByText("正在读取…")).toBeInTheDocument();
  expect(screen.queryByText("暂无可用运行核心")).toBeNull();
});

it("uses a declared directory core with no installed fingerprint when the old default is removed", () => {
  state.cores = [{id: "on-demand-core", name: "Available on demand", fingerprint: null}];
  render(editor({...detail, coreIds: ["retired-core", "on-demand-core"]}));
  expect(screen.getByRole("button", {name: "开始游戏"})).toBeEnabled();
  expect(screen.getByRole("button", {name: "开始游戏"})).toHaveAttribute("data-core", "on-demand-core");
  fireEvent.click(screen.getByRole("button", {name: "启动选项"}));
  expect(screen.getByRole("option", {name: "Available on demand"})).toBeInTheDocument();
  expect(screen.queryByRole("option", {name: /retired-core/})).toBeNull();
});

it("retains a selected declared core and falls back when a refreshed catalog removes it", () => {
  state.cores = [{id: "first", name: "First", fingerprint: null}, {id: "second", name: "Second", fingerprint: null}];
  const value = {...detail, coreIds: ["first", "second"], defaultCoreId: "first"};
  const view = render(editor(value));
  fireEvent.click(screen.getByRole("button", {name: "启动选项"}));
  fireEvent.change(screen.getByRole("combobox", {name: "运行核心"}), {target: {value: "second"}});
  view.rerender(editor(value));
  expect(screen.getByRole("button", {name: "开始游戏"})).toHaveAttribute("data-core", "second");
  state.cores = state.cores.slice(0, 1);
  view.rerender(editor(value));
  expect(screen.getByRole("button", {name: "开始游戏"})).toHaveAttribute("data-core", "first");
  expect(screen.queryByRole("option", {name: "Second"})).toBeNull();
});

it("shows supported input devices and opens the core-specific control guide on desktop and phone", () => {
  state.platforms = [{id: "platform", name: "NES"}];
  state.cores = [
    {id: "first", name: "First Core", fingerprint: null},
    {id: "second", name: "Second Core", fingerprint: null},
  ];
  state.bindings = [
    {
      coreId: "first", providerId: "emulatorjs", targetId: "first", platformIds: ["platform"], contentKinds: ["SINGLE_FILE"],
      controlGuide: {
        summary: "First layout",
        schemes: [
          {device: "keyboard", label: "键盘", groups: [{title: "操作", bindings: [{action: "跳跃", keys: ["K"]}]}]},
          {device: "gamepad", label: "手柄", groups: [{title: "操作", bindings: [{action: "跳跃", keys: ["A"]}]}]},
        ],
      },
    },
    {
      coreId: "second", providerId: "retrom-runtime", targetId: "second", platformIds: ["platform"], contentKinds: ["SINGLE_FILE"],
      controlGuide: {
        summary: "Second layout",
        schemes: [
          {device: "keyboard", label: "键盘", groups: [{title: "操作", bindings: [{action: "确认", keys: ["Enter"]}]}]},
          {device: "touch", label: "触屏", groups: [{title: "触控", bindings: [{action: "点击", keys: ["单指"]}]}]},
        ],
      },
    },
  ];
  const value = {...detail, coreIds: ["first", "second"], defaultCoreId: "first"};
  const view = render(editor(value));

  expect(screen.getByText("键盘 · 手柄")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", {name: "按键说明"}));
  expect(screen.getByRole("dialog", {name: "按键说明"})).toBeInTheDocument();
  expect(screen.getByText("First layout")).toBeInTheDocument();
  fireEvent.click(document.querySelector(".responsive-sheet-close")!);

  fireEvent.click(screen.getByRole("button", {name: "启动选项"}));
  fireEvent.change(screen.getByRole("combobox", {name: "运行核心"}), {target: {value: "second"}});
  fireEvent.click(document.querySelector(".responsive-sheet-close")!);

  expect(screen.getByText("键盘 · 触屏")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", {name: "按键说明"}));
  expect(screen.getByText("Second layout")).toBeInTheDocument();
  fireEvent.click(document.querySelector(".responsive-sheet-close")!);

  state.phone = true;
  view.rerender(editor(value));
  fireEvent.click(screen.getByRole("button", {name: "启动选项"}));
  expect(screen.getByText("支持操作：键盘 · 触屏")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", {name: "按键说明"}));
  expect(screen.getByRole("dialog", {name: "按键说明"})).toBeInTheDocument();
  expect(screen.getByRole("tab", {name: "触屏"})).toHaveAttribute("aria-selected", "true");
});
