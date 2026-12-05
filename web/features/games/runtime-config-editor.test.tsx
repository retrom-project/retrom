import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as ApiClient from "@/lib/api/client";
import type * as UseResource from "@/lib/use-resource";
import type { Schema } from "@/lib/api/types";
import { RuntimeConfigEditor } from "./runtime-config-editor";

const mocks = vi.hoisted(() => ({
  catalog: null as Schema<"RuntimeCatalog"> | null,
  post: vi.fn(),
}));
vi.mock("@/lib/api/client", async (original) => ({
  ...(await original<typeof ApiClient>()),
  api: { POST: mocks.post },
}));
vi.mock("@/lib/use-resource", async (original) => {
  const actual = await original<typeof UseResource>();
  return {
    useResource: <T,>(loader: (signal?: AbortSignal) => Promise<T>) => {
      if (loader.name === "loadCatalog") {
        return { data: mocks.catalog as T, loading: false, error: "", reload: vi.fn() };
      }
      return actual.useResource(loader);
    },
  };
});

beforeEach(() => {
  mocks.catalog = null;
  mocks.post.mockReset();
});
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

it("shows LaunchSchemeSelector for BGI projects and hides managed overlay fields when schemes exist", async () => {
  mocks.catalog = {
    platforms: [{ id: "bgi", name: "BGI" }],
    cores: [{ id: "ethornell", name: "BGI / Ethornell", platformIds: ["bgi"] }],
    bindings: [{
      coreId: "ethornell", providerId: "retrom-runtime", targetId: "bgi",
      platformIds: ["bgi"], contentKinds: ["BGI_PROJECT"],
    }],
    providers: [{
      providerId: "retrom-runtime",
      targets: [{
        id: "bgi",
        targetOptionsSchema: {
          type: "object",
          required: ["textEncoding"],
          properties: {
            textEncoding: { type: "string", enum: ["auto", "cp932", "gbk", "utf-8"] },
            overlayRoot: { type: "string" },
            overlayFontPath: { type: "string" },
          },
        },
      }],
    }],
  } as unknown as Schema<"RuntimeCatalog">;
  const original: Schema<"RuntimeConfig"> = {
    content: { kind: "BGI_PROJECT", entryFile: "system.arc" },
    cores: { ethornell: { options: { textEncoding: "auto" } } },
  };
  const patched: Schema<"RuntimeConfig"> = {
    content: { kind: "BGI_PROJECT", entryFile: "system.arc" },
    cores: {
      ethornell: {
        options: {
          textEncoding: "gbk",
          overlayRoot: ".retrom/patches/chs",
          overlayFontPath: ".retrom/patches/chs/Daito_Hei.ttf",
        },
      },
    },
  };
  mocks.post.mockResolvedValue({
    data: {
      selectedId: "original",
      items: [
        { id: "original", label: "原版资源", configuration: original },
        { id: ".retrom/patches/chs", label: "简体中文补丁", configuration: patched },
      ],
    },
    response: new Response(),
  });
  const onChange = vi.fn();
  render(
    <RuntimeConfigEditor
      coreId="ethornell" onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
      value={original} gameId="bgi-game" coreIds={["ethornell"]} files={[]} onChange={onChange}
    />,
  );
  const selector = await screen.findByRole("combobox", { name: "启动方案" });
  expect(selector).toHaveValue("original");
  await waitFor(() => {
    expect(screen.queryByRole("textbox", { name: "资源覆盖目录" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "覆盖字体路径" })).not.toBeInTheDocument();
  });
  const encoding = screen.getByRole("combobox", { name: "脚本文字编码" });
  expect(encoding).toHaveValue("auto");
  const optionGrid = encoding.closest(".form-grid");
  expect(optionGrid).not.toBeNull();
  expect(selector.closest(".form-grid")).toBe(optionGrid);

  fireEvent.change(selector, { target: { value: ".retrom/patches/chs" } });
  expect(onChange).toHaveBeenCalledWith(patched);
});

it("omits the launch scheme grid cell when a BGI project has no launch schemes", async () => {
  mocks.catalog = {
    platforms: [{ id: "bgi", name: "BGI" }],
    cores: [{ id: "ethornell", name: "BGI / Ethornell", platformIds: ["bgi"] }],
    bindings: [{
      coreId: "ethornell", providerId: "retrom-runtime", targetId: "bgi",
      platformIds: ["bgi"], contentKinds: ["BGI_PROJECT"],
    }],
    providers: [{
      providerId: "retrom-runtime",
      targets: [{
        id: "bgi",
        targetOptionsSchema: {
          type: "object",
          required: ["textEncoding"],
          properties: {
            textEncoding: { type: "string", enum: ["auto", "cp932", "gbk", "utf-8"] },
          },
        },
      }],
    }],
  } as unknown as Schema<"RuntimeCatalog">;
  mocks.post.mockResolvedValue({ data: { selectedId: "", items: [] }, response: new Response() });
  render(
    <RuntimeConfigEditor
      coreId="ethornell" onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
      value={{ content: { kind: "BGI_PROJECT", entryFile: "system.arc" }, cores: { ethornell: { options: { textEncoding: "auto" } } } }}
      gameId="single-bgi" coreIds={["ethornell"]} files={[]} onChange={vi.fn()}
    />,
  );
  await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  const optionGrid = screen.getByRole("combobox", { name: "脚本文字编码" }).closest(".form-grid");
  expect(optionGrid?.children).toHaveLength(1);
  expect(optionGrid?.querySelector(".launch-scheme-selector")).toBeNull();
});
