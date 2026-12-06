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

function overlayCatalog(
  platformId: string,
  platformName: string,
  coreId: string,
  coreName: string,
  contentKind: Schema<"RuntimeContent">["kind"],
  encodings: string[],
  includeOverlayFields: boolean,
): Schema<"RuntimeCatalog"> {
  const properties: Record<string, unknown> = {
    textEncoding: { type: "string", enum: encodings },
  };
  if (includeOverlayFields) {
    properties.overlayRoot = { type: "string" };
    properties.overlayFontPath = { type: "string" };
  }
  return {
    platforms: [{ id: platformId, name: platformName }],
    cores: [{ id: coreId, name: coreName, platformIds: [platformId] }],
    bindings: [{
      coreId, providerId: "retrom-runtime", targetId: platformId,
      platformIds: [platformId], contentKinds: [contentKind],
    }],
    providers: [{
      providerId: "retrom-runtime",
      targets: [{
        id: platformId,
        targetOptionsSchema: {
          type: "object",
          required: ["textEncoding"],
          properties,
        },
      }],
    }],
  } as unknown as Schema<"RuntimeCatalog">;
}

it("shows LaunchSchemeSelector for BGI projects and hides managed overlay fields when schemes exist", async () => {
  mocks.catalog = overlayCatalog(
    "bgi", "BGI", "ethornell", "BGI / Ethornell", "BGI_PROJECT",
    ["auto", "cp932", "gbk", "utf-8"], true,
  );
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
  mocks.catalog = overlayCatalog(
    "bgi", "BGI", "ethornell", "BGI / Ethornell", "BGI_PROJECT",
    ["auto", "cp932", "gbk", "utf-8"], false,
  );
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

it("shows LaunchSchemeSelector for entryless ShiinaRio projects and hides managed overlay fields", async () => {
  mocks.catalog = overlayCatalog(
    "shiina", "ShiinaRio", "openshiina", "OpenShiina", "SHIINA_PROJECT",
    ["auto", "cp932", "gbk", "big5", "utf8"], true,
  );
  const original: Schema<"RuntimeConfig"> = {
    content: { kind: "SHIINA_PROJECT" },
    cores: { openshiina: { options: { textEncoding: "auto" } } },
  };
  const patched: Schema<"RuntimeConfig"> = {
    content: { kind: "SHIINA_PROJECT" },
    cores: {
      openshiina: {
        options: {
          textEncoding: "gbk",
          overlayRoot: ".retrom/patches/chs",
          overlayFontPath: ".retrom/patches/chs/font.ttf",
        },
      },
    },
  };
  mocks.post.mockResolvedValue({
    data: {
      selectedId: "original",
      items: [
        { id: "original", label: "原版资源", configuration: original },
        { id: ".retrom/patches/chs", label: "简中汉化补丁", configuration: patched },
      ],
    },
    response: new Response(),
  });
  const onChange = vi.fn();
  render(
    <RuntimeConfigEditor
      coreId="openshiina" onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
      value={original} gameId="shiina-game" coreIds={["openshiina"]} files={[]} onChange={onChange}
    />,
  );
  expect(screen.queryByLabelText("入口文件")).not.toBeInTheDocument();
  const selector = await screen.findByRole("combobox", { name: "启动方案" });
  expect(selector).toHaveValue("original");
  await waitFor(() => {
    expect(screen.queryByRole("textbox", { name: "资源覆盖目录" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "覆盖字体路径" })).not.toBeInTheDocument();
  });
  const encoding = screen.getByRole("combobox", { name: "脚本文字编码" });
  const optionGrid = encoding.closest(".form-grid");
  expect(optionGrid).not.toBeNull();
  expect(selector.closest(".form-grid")).toBe(optionGrid);

  fireEvent.change(selector, { target: { value: ".retrom/patches/chs" } });
  expect(onChange).toHaveBeenCalledWith(patched);
});

it("omits the launch scheme grid cell when a ShiinaRio project has no launch schemes", async () => {
  mocks.catalog = overlayCatalog(
    "shiina", "ShiinaRio", "openshiina", "OpenShiina", "SHIINA_PROJECT",
    ["auto", "cp932", "gbk", "big5", "utf8"], true,
  );
  mocks.post.mockResolvedValue({ data: { selectedId: "", items: [] }, response: new Response() });
  render(
    <RuntimeConfigEditor
      coreId="openshiina" onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
      value={{ content: { kind: "SHIINA_PROJECT" }, cores: { openshiina: { options: { textEncoding: "auto" } } } }}
      gameId="single-shiina" coreIds={["openshiina"]} files={[]} onChange={vi.fn()}
    />,
  );
  await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  const optionGrid = screen.getByRole("combobox", { name: "脚本文字编码" }).closest(".form-grid");
  expect(optionGrid?.children).toHaveLength(3);
  expect(optionGrid?.querySelector(".launch-scheme-selector")).toBeNull();
  expect(screen.getByRole("textbox", { name: "资源覆盖目录" })).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "覆盖字体路径" })).toBeInTheDocument();
});

it("shows LaunchSchemeSelector for entryless WOLF projects and hides managed overlay fields", async () => {
  mocks.catalog = overlayCatalog(
    "wolf", "WOLF RPG Editor", "wolf_web", "WOLF RPG Editor (wolf-web)", "WOLF_PROJECT",
    ["auto", "shift-jis", "gbk", "utf-8"], true,
  );
  const original: Schema<"RuntimeConfig"> = {
    content: { kind: "WOLF_PROJECT" },
    cores: { wolf_web: { options: { textEncoding: "auto" } } },
  };
  const patched: Schema<"RuntimeConfig"> = {
    content: { kind: "WOLF_PROJECT" },
    cores: {
      wolf_web: {
        options: {
          textEncoding: "gbk",
          overlayRoot: ".retrom/patches/chs",
          overlayFontPath: ".retrom/patches/chs/font.ttf",
        },
      },
    },
  };
  mocks.post.mockResolvedValue({
    data: {
      selectedId: "original",
      items: [
        { id: "original", label: "原版资源", configuration: original },
        { id: ".retrom/patches/chs", label: "简中汉化补丁", configuration: patched },
      ],
    },
    response: new Response(),
  });
  const onChange = vi.fn();
  render(
    <RuntimeConfigEditor
      coreId="wolf_web" onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
      value={original} gameId="wolf-game" coreIds={["wolf_web"]} files={[]} onChange={onChange}
    />,
  );
  expect(screen.queryByLabelText("入口文件")).not.toBeInTheDocument();
  const selector = await screen.findByRole("combobox", { name: "启动方案" });
  expect(selector).toHaveValue("original");
  await waitFor(() => {
    expect(screen.queryByRole("textbox", { name: "资源覆盖目录" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "覆盖字体路径" })).not.toBeInTheDocument();
  });
  fireEvent.change(selector, { target: { value: ".retrom/patches/chs" } });
  expect(onChange).toHaveBeenCalledWith(patched);
});

it("omits the launch scheme grid cell when a WOLF project has no launch schemes", async () => {
  mocks.catalog = overlayCatalog(
    "wolf", "WOLF RPG Editor", "wolf_web", "WOLF RPG Editor (wolf-web)", "WOLF_PROJECT",
    ["auto", "shift-jis", "gbk", "utf-8"], true,
  );
  mocks.post.mockResolvedValue({ data: { selectedId: "", items: [] }, response: new Response() });
  render(
    <RuntimeConfigEditor
      coreId="wolf_web" onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
      value={{ content: { kind: "WOLF_PROJECT" }, cores: { wolf_web: { options: { textEncoding: "auto" } } } }}
      gameId="single-wolf" coreIds={["wolf_web"]} files={[]} onChange={vi.fn()}
    />,
  );
  await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  const optionGrid = screen.getByRole("combobox", { name: "脚本文字编码" }).closest(".form-grid");
  expect(optionGrid?.children).toHaveLength(3);
  expect(optionGrid?.querySelector(".launch-scheme-selector")).toBeNull();
});
