import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "@/components/toast-test-utils";
import type * as ApiClient from "@/lib/api/client";
import type { Schema } from "@/lib/api/types";
import { coreSupportsTranslation, GameTranslationPanel } from "./game-translation-panel";

const calls = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), del: vi.fn(), upload: vi.fn() }));
vi.mock("@/lib/api/client", async (original) => ({
  ...(await original<typeof ApiClient>()),
  api: { GET: calls.get, POST: calls.post, DELETE: calls.del },
  upload: calls.upload,
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const catalog: Schema<"RuntimeCatalog"> = {
  platforms: [
    { id: "tyranoscript", name: "TyranoScript" },
    { id: "rpgmaker", name: "RPG Maker" },
    { id: "wolf", name: "WOLF RPG Editor" },
    { id: "nexas", name: "NeXAS" },
    { id: "nes", name: "NES" },
  ],
  cores: [
    { id: "tyranoscript", name: "TyranoScript", platformIds: ["tyranoscript"], fingerprint: null },
    { id: "rpgmaker", name: "RPG Maker", platformIds: ["rpgmaker"], fingerprint: null },
    { id: "wolf_web", name: "WOLF", platformIds: ["wolf"], fingerprint: null },
    { id: "opennexas", name: "OpenNeXAS", platformIds: ["nexas"], fingerprint: null },
    { id: "fceumm", name: "FCEUmm", platformIds: ["nes"], fingerprint: null },
  ],
  bindings: [
    {
      coreId: "tyranoscript",
      providerId: "retrom-runtime",
      targetId: "tyranoscript",
      platformIds: ["tyranoscript"],
      contentKinds: ["TYRANOSCRIPT_PROJECT"],
    },
    {
      coreId: "rpgmaker",
      providerId: "retrom-runtime",
      targetId: "rpgmaker-xp",
      platformIds: ["rpgmaker"],
      contentKinds: ["RPG_MAKER_PROJECT"],
      engine: "RPGXP",
    },
    {
      coreId: "rpgmaker",
      providerId: "retrom-runtime",
      targetId: "rpgmaker-mv",
      platformIds: ["rpgmaker"],
      contentKinds: ["RPG_MAKER_PROJECT"],
      engine: "RPGMV",
    },
    {
      coreId: "rpgmaker",
      providerId: "retrom-runtime",
      targetId: "rpgmaker-mz",
      platformIds: ["rpgmaker"],
      contentKinds: ["RPG_MAKER_PROJECT"],
      engine: "RPGMZ",
    },
    {
      coreId: "wolf_web",
      providerId: "retrom-runtime",
      targetId: "wolf",
      platformIds: ["wolf"],
      contentKinds: ["WOLF_PROJECT"],
    },
    {
      coreId: "opennexas",
      providerId: "retrom-runtime",
      targetId: "nexas",
      platformIds: ["nexas"],
      contentKinds: ["NEXAS_PROJECT"],
    },
    {
      coreId: "fceumm",
      providerId: "emulatorjs",
      targetId: "fceumm",
      platformIds: ["nes"],
      contentKinds: ["SINGLE_FILE"],
    },
  ],
  providers: [
    {
      providerId: "retrom-runtime",
      providerVersion: "1.0.0",
      targets: [
        {
          id: "tyranoscript",
          targetOptionsSchema: {},
          inputs: [
            { role: "game", kind: "ISOLATED_WEB", cardinality: "ONE", optional: false },
            { role: "translation", kind: "ROM_BLOB", cardinality: "ONE", optional: true },
          ],
        },
        {
          id: "rpgmaker-xp",
          targetOptionsSchema: {},
          inputs: [{ role: "game", kind: "FILE_TREE", cardinality: "ONE", optional: false }],
        },
        {
          id: "rpgmaker-mv",
          targetOptionsSchema: {},
          inputs: [
            { role: "game", kind: "ISOLATED_WEB", cardinality: "ONE", optional: false },
            { role: "translation", kind: "ROM_BLOB", cardinality: "ONE", optional: true },
          ],
        },
        {
          id: "rpgmaker-mz",
          targetOptionsSchema: {},
          inputs: [
            { role: "game", kind: "ISOLATED_WEB", cardinality: "ONE", optional: false },
            { role: "translation", kind: "ROM_BLOB", cardinality: "ONE", optional: true },
          ],
        },
        {
          id: "wolf",
          targetOptionsSchema: {},
          inputs: [
            { role: "game", kind: "FILE_TREE", cardinality: "ONE", optional: false },
            { role: "translation", kind: "ROM_BLOB", cardinality: "ONE", optional: true },
          ],
        },
        {
          id: "nexas",
          targetOptionsSchema: {},
          inputs: [
            { role: "game", kind: "FILE_TREE", cardinality: "ONE", optional: false },
            { role: "translation", kind: "ROM_BLOB", cardinality: "ONE", optional: true },
          ],
        },
      ],
    },
    {
      providerId: "emulatorjs",
      providerVersion: "1.0.0",
      targets: [{ id: "fceumm", targetOptionsSchema: {}, inputs: [{ role: "game", kind: "ROM_BLOB" }] }],
    },
  ],
};

function makeDetail(
  platformId: string,
  coreId: string,
  contentKind: Schema<"RuntimeContent">["kind"],
  contentEngine?: Schema<"RuntimeContent">["engine"],
): Schema<"GameDetail"> {
  return {
    game: {
      id: "6dd5d52a-2702-4fa9-a56d-0573f16a68ea",
      version: 1,
      title: "Sample VN",
      platformId,
      platformInstanceId: "dir-1",
      directoryName: "VN",
      titleLetter: "S",
      sortName: "",
      description: "",
      developer: "",
      publisher: "",
      genre: "",
      players: null,
      releaseYear: null,
      status: "published",
      source: "server_import",
      contentHash: "hash-v1",
      favorite: false,
      lastPlayedAtMs: null,
      tags: [],
      media: [],
      createdAtMs: 1,
      updatedAtMs: 1,
    },
    files: [{ id: "f1", logicalKey: "archive.zip", role: "project_package", sizeBytes: 100, sha256: "hash-v1" }],
    coreIds: [coreId],
    defaultCoreId: coreId,
    runtimeConfig: { content: contentEngine ? { kind: contentKind, engine: contentEngine } : { kind: contentKind } },
    saves: [],
    favoriteFolderIds: [],
  };
}

const sampleItem: Schema<"GameTranslation"> = {
  id: "22222222-2222-4222-8222-222222222222",
  gameId: "6dd5d52a-2702-4fa9-a56d-0573f16a68ea",
  coreId: "tyranoscript",
  engine: "tyranoscript",
  name: "简中 AI 译本",
  language: "zh-Hans",
  sizeBytes: 3072,
  sha256: "def",
  totalEntries: 42,
  translatedEntries: 40,
  totalSpeakers: 5,
  translatedSpeakers: 5,
  warningCount: 1,
  enabled: true,
  version: 1,
  createdAtMs: 2000,
  updatedAtMs: 2000,
};

it("hides completely and makes zero requests for unsupported cores", () => {
  expect(coreSupportsTranslation(catalog, "nes", "fceumm", "SINGLE_FILE")).toBe(false);
  expect(coreSupportsTranslation(catalog, "tyranoscript", "tyranoscript", "TYRANOSCRIPT_PROJECT")).toBe(true);
  expect(coreSupportsTranslation(catalog, "nexas", "opennexas", "NEXAS_PROJECT")).toBe(true);
  const { container } = render(
    <GameTranslationPanel detail={makeDetail("nes", "fceumm", "SINGLE_FILE")} coreId="fceumm" catalog={catalog} />,
  );
  expect(container).toBeEmptyDOMElement();
  expect(calls.get).not.toHaveBeenCalled();
});

it("uploads translation json, shows validation report, toggles active, and deletes", async () => {
  const stateRef: { current: Schema<"GameTranslationsState"> } = {
    current: {
      supported: true,
      coreId: "tyranoscript",
      engine: "tyranoscript",
      hasStaticOverlay: false,
      activeTranslationId: null,
      items: [],
    },
  };
  calls.get.mockImplementation(async () => ({ data: stateRef.current, response: new Response() }));
  calls.post.mockImplementation(async (_path: string, init?: { body?: { translationId?: string | null } }) => {
    const nextId = init?.body?.translationId ?? null;
    stateRef.current = {
      ...stateRef.current,
      activeTranslationId: nextId,
      items: stateRef.current.items.map((item) => ({ ...item, enabled: item.id === nextId })),
    };
    return { data: stateRef.current, response: new Response() };
  });
  calls.upload.mockImplementation(async () => {
    stateRef.current = {
      ...stateRef.current,
      activeTranslationId: sampleItem.id,
      items: [sampleItem],
    };
    return {
      translation: sampleItem,
      report: {
        inputMode: "structured",
        totalEntries: 42,
        translatedEntries: 40,
        autoFixedEntries: 2,
        totalSpeakers: 5,
        translatedSpeakers: 5,
        warningCount: 1,
        warnings: [{ code: "TAG_MISMATCH_FALLBACK", file: "data/scenario/scene1.ks", id: "1", message: "缺少占位标签 [r]" }],
      },
    };
  });
  calls.del.mockImplementation(async () => {
    stateRef.current = { ...stateRef.current, activeTranslationId: null, items: [] };
    return { response: new Response(null, { status: 204 }) };
  });

  render(
    <GameTranslationPanel
      detail={makeDetail("tyranoscript", "tyranoscript", "TYRANOSCRIPT_PROJECT")}
      coreId="tyranoscript"
      catalog={catalog}
    />,
  );

  fireEvent.change(await screen.findByLabelText("译本名称"), { target: { value: "简中 AI 译本" } });
  fireEvent.change(screen.getByLabelText("翻译 JSON 文件"), {
    target: { files: [new File(["{}"], "zh.json", { type: "application/json" })] },
  });
  fireEvent.click(screen.getByRole("button", { name: "上传并挂载译文" }));

  expect(await screen.findByText(/最近上传校验结果（标准译文包）/)).toBeVisible();
  expect(await screen.findByText("当前全站生效")).toBeVisible();
  expect(screen.getByText("缺少占位标签 [r]")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "停用" }));
  expect(await screen.findByRole("button", { name: "设为全站生效" })).toBeEnabled();

  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  fireEvent.click(await screen.findByRole("button", { name: "确认" }));
  await waitFor(() => expect(calls.del).toHaveBeenCalledTimes(1));
  expect(await screen.findByText(/暂无已挂载译本/)).toBeVisible();
});

it("warns about static overlay precedence when overlayRoot is configured", async () => {
  calls.get.mockResolvedValue({
    data: {
      supported: true,
      coreId: "tyranoscript",
      engine: "tyranoscript",
      hasStaticOverlay: true,
      activeTranslationId: null,
      items: [{ ...sampleItem, enabled: false }],
    },
    response: new Response(),
  });
  render(
    <GameTranslationPanel
      detail={makeDetail("tyranoscript", "tyranoscript", "TYRANOSCRIPT_PROJECT")}
      coreId="tyranoscript"
      catalog={catalog}
    />,
  );
  expect(await screen.findByText(/静态资源补丁覆盖/)).toBeVisible();
  expect(screen.getByRole("button", { name: "设为全站生效" })).toBeEnabled();
});

it("matches binding.engine for RPG Maker targets and remounts when content.engine changes", async () => {
  expect(coreSupportsTranslation(catalog, "rpgmaker", "rpgmaker", "RPG_MAKER_PROJECT", "RPGMV")).toBe(true);
  expect(coreSupportsTranslation(catalog, "rpgmaker", "rpgmaker", "RPG_MAKER_PROJECT", "RPGMZ")).toBe(true);
  expect(coreSupportsTranslation(catalog, "rpgmaker", "rpgmaker", "RPG_MAKER_PROJECT", "RPGXP")).toBe(false);
  expect(coreSupportsTranslation(catalog, "rpgmaker", "rpgmaker", "RPG_MAKER_PROJECT")).toBe(false);
  expect(coreSupportsTranslation(catalog, "rpgmaker", "rpgmaker", undefined, "RPGMV")).toBe(false);
  expect(coreSupportsTranslation(catalog, "wolf", "wolf_web", "WOLF_PROJECT")).toBe(true);

  const unsupported = render(
    <GameTranslationPanel
      detail={makeDetail("rpgmaker", "rpgmaker", "RPG_MAKER_PROJECT", "RPGXP")}
      coreId="rpgmaker"
      catalog={catalog}
    />,
  );
  expect(unsupported.container).toBeEmptyDOMElement();
  expect(calls.get).not.toHaveBeenCalled();
  unsupported.unmount();

  const mvItem: Schema<"GameTranslation"> = {
    ...sampleItem,
    id: "33333333-3333-4333-8333-333333333333",
    coreId: "rpgmaker",
    engine: "rpgmaker-mv",
    name: "MV 简中译本",
  };
  const mzItem: Schema<"GameTranslation"> = {
    ...sampleItem,
    id: "44444444-4444-4444-8444-444444444444",
    coreId: "rpgmaker",
    engine: "rpgmaker-mz",
    name: "MZ 简中译本",
  };

  calls.get
    .mockResolvedValueOnce({
      data: {
        supported: true,
        coreId: "rpgmaker",
        engine: "rpgmaker-mv",
        hasStaticOverlay: false,
        activeTranslationId: mvItem.id,
        items: [mvItem],
      },
      response: new Response(),
    })
    .mockResolvedValueOnce({
      data: {
        supported: true,
        coreId: "rpgmaker",
        engine: "rpgmaker-mz",
        hasStaticOverlay: false,
        activeTranslationId: mzItem.id,
        items: [mzItem],
      },
      response: new Response(),
    });

  const view = render(
    <GameTranslationPanel
      detail={makeDetail("rpgmaker", "rpgmaker", "RPG_MAKER_PROJECT", "RPGMV")}
      coreId="rpgmaker"
      catalog={catalog}
    />,
  );
  expect(await screen.findByText("MV 简中译本")).toBeVisible();
  expect(calls.get).toHaveBeenCalledTimes(1);

  view.rerender(
    <GameTranslationPanel
      detail={makeDetail("rpgmaker", "rpgmaker", "RPG_MAKER_PROJECT", "RPGMZ")}
      coreId="rpgmaker"
      catalog={catalog}
    />,
  );
  expect(await screen.findByText("MZ 简中译本")).toBeVisible();
  expect(screen.queryByText("MV 简中译本")).not.toBeInTheDocument();
  expect(calls.get).toHaveBeenCalledTimes(2);
});
