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
      if (loader.name === "loadRuntimeCatalog") {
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

it.each([
  {kind: "SOFTPAL_PROJECT", core: "softpal", name: "SoftPAL / sena-rs 游戏项目"},
] as const)("edits $kind without requiring a single entry file", ({kind, core, name}) => {
  mocks.post.mockResolvedValue({data: {items: []}, response: new Response()});
  render(<RuntimeConfigEditor coreId={core} onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
    value={{content: {kind}}} gameId="game" coreIds={[core]} files={[]} onChange={vi.fn()} />);
  expect(screen.queryByLabelText("入口文件")).not.toBeInTheDocument();
  expect(screen.getByText(name)).toBeInTheDocument();
});

it.each([
  {kind: "SOFTPAL_PROJECT", core: "softpal"},
] as const)("preserves native options with the shared manual paths when no patches are recognized", async ({kind, core}) => {
  mocks.post.mockResolvedValue({data: {items: []}, response: new Response()});
  mocks.catalog = {
    items: [],
    bindings: [{coreId: core, providerId: "native", targetId: core, contentKinds: [kind]}],
    providers: [{providerId: "native", targets: [{id: core, targetOptionsSchema: {properties: {
      overlayRoot: {type: "string"}, overlayFontPath: {type: "string"},
      textEncoding: {type: "string", enum: ["sjis", "gbk"]},
    }}}]}],
    cores: [{id: core, name: core}],
  } as unknown as Schema<"RuntimeCatalog">;
  const onChange = vi.fn();
  const value: Schema<"RuntimeConfig"> = {content: {kind},
    cores: {[core]: {options: {language: "tc", soundApi: "preloaded"}}}};
  render(<RuntimeConfigEditor coreId={core} onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
    value={value} gameId="game" coreIds={[core]} files={[]} onChange={onChange} />);
  await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  expect(screen.getByLabelText("资源覆盖目录")).toBeInTheDocument();
  expect(screen.getByLabelText("覆盖字体路径")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("脚本文字编码"), {target: {value: "gbk"}});
  expect(onChange).toHaveBeenLastCalledWith({...value,
    cores: {[core]: {options: {language: "tc", soundApi: "preloaded", textEncoding: "gbk"}}}});
});

it.each([false, true])("limits editable cores to current catalog declarations without requiring an installed fingerprint (declared=%s)", declared => {
  mocks.catalog = {bindings: [], providers: [], cores: declared
    ? [{id: "declared-core", name: "Declared core", fingerprint: null}]
    : [{id: "unrelated-core", name: "Unrelated core", fingerprint: null}]} as unknown as Schema<"RuntimeCatalog">;
  render(<RuntimeConfigEditor coreId={declared ? "declared-core" : "retired-core"} onCoreChange={vi.fn()}
    version={1} onUploaded={vi.fn()} value={{content: {kind: "SINGLE_FILE", entryFile: "game.bin"}}}
    gameId="game" coreIds={["retired-core", "declared-core"]} files={[]} onChange={vi.fn()} />);
  const selector = screen.getByRole("combobox", {name: "运行核心"});
  expect(screen.queryByRole("option", {name: /retired-core|Unrelated core/})).toBeNull();
  if (declared) {
    expect(selector).toBeEnabled();
    expect(selector).toHaveValue("declared-core");
    expect(screen.getByRole("option", {name: "Declared core"})).toBeInTheDocument();
  } else {
    expect(selector).toBeDisabled();
    expect(screen.getByRole("option", {name: "暂无可用运行核心"})).toBeInTheDocument();
  }
});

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
    if (coreId === "catsystem2_web" || coreId === "livenyan") {properties.textCodepagePath = {type: "string"};}
    if (coreId === "qlie") {
      properties.gbkWrappers = { type: "boolean" };
      properties.relaxedRuby = { type: "boolean" };
    }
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

it("reuses the shared launch scheme grid for CatSystem2 without adding an entry selector", async () => {
  mocks.catalog = overlayCatalog("catsystem2", "CatSystem2", "catsystem2_web", "CatSystem2 Web", "CATSYSTEM2_PROJECT",
    ["auto", "cp932", "gbk", "big5"], true);
  const original: Schema<"RuntimeConfig"> = {content: {kind: "CATSYSTEM2_PROJECT"},
    cores: {catsystem2_web: {options: {enginePath: "engine.exe", textEncoding: "auto"}}}};
  const patched: Schema<"RuntimeConfig"> = {...original, cores: {catsystem2_web: {options: {
    enginePath: "engine.exe", textEncoding: "gbk", overlayRoot: ".retrom/patches/chs",
    overlayFontPath: ".retrom/patches/chs/font.otf",
    textCodepagePath: ".retrom/patches/chs/metadata/text-codepage.bin",
  }}}};
  mocks.post.mockResolvedValue({data: {selectedId: "original", items: [
    {id: "original", label: "原版资源", configuration: original},
    {id: ".retrom/patches/chs", label: "中文补丁", configuration: patched},
  ]}, response: new Response()});
  const onChange = vi.fn();
  render(<RuntimeConfigEditor coreId="catsystem2_web" onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
    value={original} gameId="catsystem2-game" coreIds={["catsystem2_web"]} files={[]} onChange={onChange} />);
  const selector = await screen.findByRole("combobox", {name: "启动方案"});
  await waitFor(() => {
    expect(screen.queryByRole("textbox", {name: "资源覆盖目录"})).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", {name: "覆盖字体路径"})).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", {name: "补丁文字码表"})).not.toBeInTheDocument();
  });
  expect(selector.closest(".form-grid")).toBe(screen.getByRole("combobox", {name: "脚本文字编码"}).closest(".form-grid"));
  expect(screen.queryByLabelText("入口文件")).not.toBeInTheDocument();
  fireEvent.change(selector, {target: {value: ".retrom/patches/chs"}});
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

it("shows LaunchSchemeSelector for entryless LiveMaker projects and hides managed overlay fields", async () => {
  mocks.catalog = overlayCatalog(
    "livemaker", "LiveMaker", "livenyan", "LiveMaker (livenyan)", "LIVEMAKER_PROJECT",
    ["auto", "gbk", "sjis", "utf8"], true,
  );
  const original: Schema<"RuntimeConfig"> = {
    content: { kind: "LIVEMAKER_PROJECT" },
    cores: { livenyan: { options: { textEncoding: "auto" } } },
  };
  const patched: Schema<"RuntimeConfig"> = {
    content: { kind: "LIVEMAKER_PROJECT" },
    cores: {
      livenyan: {
        options: {
          textEncoding: "sjis",
          overlayRoot: ".retrom/patches/syyh_CHS",
          overlayFontPath: ".retrom/patches/syyh_CHS/font.ttf",
          textCodepagePath: ".retrom/patches/syyh_CHS/metadata/text-codepage.bin",
        },
      },
    },
  };
  mocks.post.mockResolvedValue({
    data: {
      selectedId: "original",
      items: [
        { id: "original", label: "原版资源", configuration: original },
        { id: ".retrom/patches/syyh_CHS", label: "资源补丁：syyh_CHS", configuration: patched },
      ],
    },
    response: new Response(),
  });
  const onChange = vi.fn();
  render(
    <RuntimeConfigEditor
      coreId="livenyan" onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
      value={original} gameId="livemaker-game" coreIds={["livenyan"]} files={[]} onChange={onChange}
    />,
  );
  expect(screen.queryByLabelText("入口文件")).not.toBeInTheDocument();
  const selector = await screen.findByRole("combobox", { name: "启动方案" });
  expect(selector).toHaveValue("original");
  await waitFor(() => {
    expect(screen.queryByRole("textbox", { name: "资源覆盖目录" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "覆盖字体路径" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "补丁文字码表" })).not.toBeInTheDocument();
  });
  expect(selector.closest(".form-grid")).toBe(screen.getByRole("combobox", { name: "脚本文字编码" }).closest(".form-grid"));
  fireEvent.change(selector, { target: { value: ".retrom/patches/syyh_CHS" } });
  expect(onChange).toHaveBeenCalledWith(patched);
});

it("omits the launch scheme grid cell when a LiveMaker project has no launch schemes", async () => {
  mocks.catalog = overlayCatalog(
    "livemaker", "LiveMaker", "livenyan", "LiveMaker (livenyan)", "LIVEMAKER_PROJECT",
    ["auto", "gbk", "sjis", "utf8"], true,
  );
  mocks.post.mockResolvedValue({ data: { selectedId: "", items: [] }, response: new Response() });
  render(
    <RuntimeConfigEditor
      coreId="livenyan" onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
      value={{ content: { kind: "LIVEMAKER_PROJECT" }, cores: { livenyan: { options: { textEncoding: "auto" } } } }}
      gameId="single-livemaker" coreIds={["livenyan"]} files={[]} onChange={vi.fn()}
    />,
  );
  await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  const optionGrid = screen.getByRole("combobox", { name: "脚本文字编码" }).closest(".form-grid");
  expect(optionGrid?.children).toHaveLength(4);
  expect(optionGrid?.querySelector(".launch-scheme-selector")).toBeNull();
});

it("shows LaunchSchemeSelector for entryless QLIE projects, hides managed overlay fields, and keeps CN switches", async () => {
  mocks.catalog = overlayCatalog(
    "qlie", "QLIE", "qlie", "QLIE (CrySirror)", "QLIE_PROJECT",
    ["auto", "sjis", "gbk", "utf8"], true,
  );
  const original: Schema<"RuntimeConfig"> = {
    content: { kind: "QLIE_PROJECT" },
    cores: { qlie: { options: { textEncoding: "auto" } } },
  };
  const patched: Schema<"RuntimeConfig"> = {
    content: { kind: "QLIE_PROJECT" },
    cores: {
      qlie: {
        options: {
          textEncoding: "gbk",
          overlayRoot: ".retrom/patches/chs",
          overlayFontPath: ".retrom/patches/chs/font.ttf",
          gbkWrappers: true,
          relaxedRuby: true,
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
      coreId="qlie" onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
      value={original} gameId="qlie-game" coreIds={["qlie"]} files={[]} onChange={onChange}
    />,
  );
  expect(screen.queryByLabelText("入口文件")).not.toBeInTheDocument();
  expect(screen.getByText("QLIE 游戏项目")).toBeInTheDocument();
  const selector = await screen.findByRole("combobox", { name: "启动方案" });
  expect(selector).toHaveValue("original");
  await waitFor(() => {
    expect(screen.queryByRole("textbox", { name: "资源覆盖目录" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "覆盖字体路径" })).not.toBeInTheDocument();
  });
  expect(selector.closest(".form-grid")).toBe(screen.getByRole("combobox", { name: "脚本文字编码" }).closest(".form-grid"));
  expect(screen.getByRole("checkbox", { name: "GBK 兼容包装符" })).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "宽松注音（Ruby）解析" })).toBeInTheDocument();
  fireEvent.change(selector, { target: { value: ".retrom/patches/chs" } });
  expect(onChange).toHaveBeenCalledWith(patched);
});

it("omits the launch scheme grid cell when a QLIE project has no launch schemes", async () => {
  mocks.catalog = overlayCatalog(
    "qlie", "QLIE", "qlie", "QLIE (CrySirror)", "QLIE_PROJECT",
    ["auto", "sjis", "gbk", "utf8"], true,
  );
  mocks.post.mockResolvedValue({ data: { selectedId: "", items: [] }, response: new Response() });
  const onChange = vi.fn();
  render(
    <RuntimeConfigEditor
      coreId="qlie" onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
      value={{ content: { kind: "QLIE_PROJECT" }, cores: { qlie: { options: { textEncoding: "auto" } } } }}
      gameId="single-qlie" coreIds={["qlie"]} files={[]} onChange={onChange}
    />,
  );
  await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  const optionGrid = screen.getByRole("combobox", { name: "脚本文字编码" }).closest(".form-grid");
  expect(optionGrid?.children).toHaveLength(5);
  expect(optionGrid?.querySelector(".launch-scheme-selector")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "GBK 兼容包装符" }));
  expect(onChange).toHaveBeenLastCalledWith({
    content: { kind: "QLIE_PROJECT" },
    cores: { qlie: { options: { textEncoding: "auto", gbkWrappers: true } } },
  });
});

it.each([
  ["n2system", "N2System", "N2System (CrySirror)", "N2SYSTEM_PROJECT", "N2System 游戏项目", ["auto", "gbk", "sjis", "utf8"]],
  ["majiro", "Majiro", "Majiro (Tyranor-Next-Majiro)", "MAJIRO_PROJECT", "Majiro 游戏项目", ["auto", "cp932", "gbk", "utf-8"]],
  ["advhd", "AdvHD", "AdvHD (CrySirror)", "ADVHD_PROJECT", "AdvHD 游戏项目", ["auto", "gbk", "sjis", "utf8"]],
] as const)("shows LaunchSchemeSelector for entryless %s projects and hides managed overlay fields",
  async (id, platformName, coreName, kind, kindLabel, encodings) => {
    mocks.catalog = overlayCatalog(id, platformName, id, coreName, kind, [...encodings], true);
    const original: Schema<"RuntimeConfig"> = { content: { kind }, cores: { [id]: { options: { textEncoding: "auto" } } } };
    const patched: Schema<"RuntimeConfig"> = {
      content: { kind },
      cores: { [id]: { options: { textEncoding: "gbk", overlayRoot: ".retrom/patches/chs", overlayFontPath: ".retrom/patches/chs/font.ttf" } } },
    };
    mocks.post.mockResolvedValue({
      data: { selectedId: "original", items: [
        { id: "original", label: "原版资源", configuration: original },
        { id: ".retrom/patches/chs", label: "简中汉化补丁", configuration: patched },
      ] },
      response: new Response(),
    });
    const onChange = vi.fn();
    render(<RuntimeConfigEditor coreId={id} onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
      value={original} gameId={`${id}-game`} coreIds={[id]} files={[]} onChange={onChange} />);
    expect(screen.queryByLabelText("入口文件")).not.toBeInTheDocument();
    expect(screen.getByText(kindLabel)).toBeInTheDocument();
    const selector = await screen.findByRole("combobox", { name: "启动方案" });
    expect(selector).toHaveValue("original");
    await waitFor(() => {
      expect(screen.queryByRole("textbox", { name: "资源覆盖目录" })).not.toBeInTheDocument();
      expect(screen.queryByRole("textbox", { name: "覆盖字体路径" })).not.toBeInTheDocument();
    });
    expect(selector.closest(".form-grid")).toBe(screen.getByRole("combobox", { name: "脚本文字编码" }).closest(".form-grid"));
    fireEvent.change(selector, { target: { value: ".retrom/patches/chs" } });
    expect(onChange).toHaveBeenCalledWith(patched);
  },
);

it.each([
  ["n2system", "N2System", "N2System (CrySirror)", "N2SYSTEM_PROJECT", ["auto", "gbk", "sjis", "utf8"]],
  ["majiro", "Majiro", "Majiro (Tyranor-Next-Majiro)", "MAJIRO_PROJECT", ["auto", "cp932", "gbk", "utf-8"]],
  ["advhd", "AdvHD", "AdvHD (CrySirror)", "ADVHD_PROJECT", ["auto", "gbk", "sjis", "utf8"]],
] as const)("omits the launch scheme grid cell when a %s project has no launch schemes",
  async (id, platformName, coreName, kind, encodings) => {
    mocks.catalog = overlayCatalog(id, platformName, id, coreName, kind, [...encodings], true);
    mocks.post.mockResolvedValue({ data: { selectedId: "", items: [] }, response: new Response() });
    const onChange = vi.fn();
    render(<RuntimeConfigEditor coreId={id} onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
      value={{ content: { kind }, cores: { [id]: { options: { textEncoding: "auto" } } } }}
      gameId={`single-${id}`} coreIds={[id]} files={[]} onChange={onChange} />);
    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
    const encoding = screen.getByRole("combobox", { name: "脚本文字编码" });
    const optionGrid = encoding.closest(".form-grid");
    expect(optionGrid?.children).toHaveLength(3);
    expect(optionGrid?.querySelector(".launch-scheme-selector")).toBeNull();
    expect(screen.getByRole("textbox", { name: "资源覆盖目录" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "覆盖字体路径" })).toBeInTheDocument();
    fireEvent.change(encoding, { target: { value: "gbk" } });
    expect(onChange).toHaveBeenLastCalledWith({ content: { kind }, cores: { [id]: { options: { textEncoding: "gbk" } } } });
  },
);

function tyranoCatalog(): Schema<"RuntimeCatalog"> {
  return {
    platforms: [{ id: "tyranoscript", name: "TyranoScript" }],
    cores: [{ id: "tyranoscript", name: "TyranoScript" }],
    bindings: [{
      coreId: "tyranoscript",
      providerId: "retrom-runtime",
      targetId: "tyranoscript",
      platformIds: ["tyranoscript"],
      contentKinds: ["TYRANOSCRIPT_PROJECT"],
    }],
    providers: [{
      providerId: "retrom-runtime",
      targets: [{
        id: "tyranoscript",
        displayName: "TyranoScript",
        targetOptionsSchema: {
          type: "object",
          required: [],
          properties: {
            overlayRoot: { type: "string", format: "safe-path", maxLength: 240 },
          },
        },
      }],
    }],
  } as unknown as Schema<"RuntimeCatalog">;
}

it("shows LaunchSchemeSelector for TyranoScript projects with patches and hides managed overlayRoot", async () => {
  mocks.catalog = tyranoCatalog();
  const original: Schema<"RuntimeConfig"> = {
    content: { kind: "TYRANOSCRIPT_PROJECT", entryFile: "index.html" },
  };
  const patched: Schema<"RuntimeConfig"> = {
    content: { kind: "TYRANOSCRIPT_PROJECT", entryFile: "index.html" },
    cores: { tyranoscript: { options: { overlayRoot: ".retrom/patches/sonoyome" } } },
  };
  mocks.post.mockResolvedValue({
    data: {
      selectedId: ".retrom/patches/sonoyome",
      items: [
        { id: "original", label: "原版资源", configuration: original },
        { id: ".retrom/patches/sonoyome", label: "资源补丁：sonoyome", configuration: patched },
      ],
    },
    response: new Response(),
  });
  const onChange = vi.fn();
  render(
    <RuntimeConfigEditor
      coreId="tyranoscript" onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
      value={patched} gameId="tyrano-game" coreIds={["tyranoscript"]} files={[]} onChange={onChange}
    />,
  );
  const selector = await screen.findByRole("combobox", { name: "启动方案" });
  expect(selector).toHaveValue(".retrom/patches/sonoyome");
  await waitFor(() => {
    expect(screen.queryByRole("textbox", { name: "资源覆盖目录" })).not.toBeInTheDocument();
  });
  fireEvent.change(selector, { target: { value: "original" } });
  expect(onChange).toHaveBeenCalledWith(original);
});

it("omits LaunchSchemeSelector when a TyranoScript project has no patches", async () => {
  mocks.catalog = tyranoCatalog();
  mocks.post.mockResolvedValue({ data: { selectedId: "", items: [] }, response: new Response() });
  render(
    <RuntimeConfigEditor
      coreId="tyranoscript" onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
      value={{ content: { kind: "TYRANOSCRIPT_PROJECT", entryFile: "index.html" } }}
      gameId="single-tyrano" coreIds={["tyranoscript"]} files={[]} onChange={vi.fn()}
    />,
  );
  await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  expect(screen.queryByRole("combobox", { name: "启动方案" })).not.toBeInTheDocument();
});

function rpgMakerCatalog(): Schema<"RuntimeCatalog"> {
  return {
    platforms: [{ id: "rpgmaker", name: "RPG Maker" }],
    cores: [{ id: "rpgmaker", name: "RPG Maker" }],
    bindings: [{
      coreId: "rpgmaker",
      providerId: "retrom-runtime",
      targetId: "rpgmaker-mz",
      platformIds: ["rpgmaker"],
      contentKinds: ["RPG_MAKER_PROJECT"],
      engine: "RPGMZ",
    }],
    providers: [{
      providerId: "retrom-runtime",
      targets: [{
        id: "rpgmaker-mz",
        displayName: "RPG Maker MZ",
        targetOptionsSchema: {
          type: "object",
          required: [],
          properties: {
            overlayRoot: { type: "string", format: "safe-path", maxLength: 240 },
          },
        },
      }],
    }],
  } as unknown as Schema<"RuntimeCatalog">;
}

it("shows LaunchSchemeSelector for RPG Maker MV/MZ projects with translation patches and hides managed overlayRoot", async () => {
  mocks.catalog = rpgMakerCatalog();
  const original: Schema<"RuntimeConfig"> = {
    content: { kind: "RPG_MAKER_PROJECT", entryFile: "index.html", engine: "RPGMZ" },
  };
  const patched: Schema<"RuntimeConfig"> = {
    content: { kind: "RPG_MAKER_PROJECT", entryFile: "index.html", engine: "RPGMZ" },
    cores: { rpgmaker: { options: { overlayRoot: ".retrom/patches/mtool" } } },
  };
  mocks.post.mockResolvedValue({
    data: {
      selectedId: ".retrom/patches/mtool",
      items: [
        { id: "original", label: "原版资源", configuration: original },
        { id: ".retrom/patches/mtool", label: "中文翻译补丁（MTool）", configuration: patched },
      ],
    },
    response: new Response(),
  });
  const onChange = vi.fn();
  render(
    <RuntimeConfigEditor
      coreId="rpgmaker" onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
      value={patched} gameId="rpg-mtool" coreIds={["rpgmaker"]} files={[]} onChange={onChange}
    />,
  );
  const selector = await screen.findByRole("combobox", { name: "启动方案" });
  expect(selector).toHaveValue(".retrom/patches/mtool");
  await waitFor(() => {
    expect(screen.queryByRole("textbox", { name: "资源覆盖目录" })).not.toBeInTheDocument();
  });
  fireEvent.change(selector, { target: { value: "original" } });
  expect(onChange).toHaveBeenCalledWith(original);
});

it("omits LaunchSchemeSelector when an RPG Maker MV/MZ project has no patches", async () => {
  mocks.catalog = rpgMakerCatalog();
  mocks.post.mockResolvedValue({ data: { selectedId: "", items: [] }, response: new Response() });
  render(
    <RuntimeConfigEditor
      coreId="rpgmaker" onCoreChange={vi.fn()} version={1} onUploaded={vi.fn()}
      value={{ content: { kind: "RPG_MAKER_PROJECT", entryFile: "index.html", engine: "RPGMZ" } }}
      gameId="plain-rpg" coreIds={["rpgmaker"]} files={[]} onChange={vi.fn()}
    />,
  );
  await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  expect(screen.queryByRole("combobox", { name: "启动方案" })).not.toBeInTheDocument();
});
