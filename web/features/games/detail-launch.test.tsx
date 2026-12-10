import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Schema } from "@/lib/api/types";
import { DetailLaunch } from "./detail-launch";

const state = vi.hoisted(() => ({phone: false, loading: false, cores: [] as {id: string; name: string; fingerprint: string | null}[]}));
vi.mock("@/lib/use-phone-layout", () => ({usePhoneLayout: () => state.phone}));
vi.mock("@/lib/use-resource", () => ({useResource: () => ({
  data: state.loading ? null : {cores: state.cores, bindings: [], providers: []}, error: "", loading: state.loading,
})}));
vi.mock("@/features/player/launch-button", () => ({LaunchButton: ({children, coreId, disabled}: {
  children: ReactNode; coreId?: string; disabled?: boolean;
}) => <button data-core={coreId} disabled={disabled}>{children}</button>}));
afterEach(() => {cleanup(); state.phone = false; state.loading = false; state.cores = [];});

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
