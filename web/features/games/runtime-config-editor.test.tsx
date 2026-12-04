import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Schema } from "@/lib/api/types";
import { RuntimeConfigEditor } from "./runtime-config-editor";

vi.mock("@/lib/use-resource", () => ({
  useResource: () => ({ data: null, error: "" }),
}));
afterEach(cleanup);

it("removes an optional DOS program while retaining its archive and per-core options", () => {
  const original: Schema<"RuntimeConfig"> = {
    content: {
      kind: "DOS_BUNDLE",
      entryFile: "game.zip",
      entryPath: "GAME.EXE",
    },
    cores: { dosbox_pure: { options: { cpuType: "auto" } } },
  };
  let next = original;
  const onChange = (value: Schema<"RuntimeConfig">) => {
    next = value;
  };
  const view = render(
    <RuntimeConfigEditor coreId="dosbox_pure" onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
      value={original}
      gameId="game"
      coreIds={["dosbox_pure"]}
      files={[]}
      onChange={onChange}
    />,
  );
  fireEvent.focus(screen.getByRole("combobox", { name: "启动程序" }));
  fireEvent.click(screen.getByRole("option", { name: "使用核心启动菜单" }));
  expect(next.content).not.toHaveProperty("entryPath");
  expect(next.content.entryFile).toBe("game.zip");
  expect(next.cores).toEqual(original.cores);
  expect(original.content.entryPath).toBe("GAME.EXE");
  view.rerender(
    <RuntimeConfigEditor coreId="dosbox_pure" onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
      value={next}
      gameId="game"
      coreIds={["dosbox_pure"]}
      files={[]}
      onChange={onChange}
    />,
  );
  expect(screen.getByRole("combobox", { name: "启动程序" })).toHaveValue("使用核心启动菜单");
});

it("renders entryless LÖVE projects without an entry-file selector", () => {
  render(
    <RuntimeConfigEditor coreId="love" onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
      value={{ content: { kind: "LOVE_PROJECT" } }}
      gameId="game"
      coreIds={["love"]}
      files={[]}
      onChange={vi.fn()}
    />,
  );
  expect(screen.getByText("LÖVE 游戏项目")).toBeInTheDocument();
  expect(screen.queryByLabelText("入口文件")).not.toBeInTheDocument();
});
