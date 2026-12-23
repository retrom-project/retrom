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
    { id: "nes", name: "NES" },
  ],
  cores: [
    { id: "tyranoscript", name: "TyranoScript", platformIds: ["tyranoscript"], fingerprint: null },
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
    runtimeConfig: { content: { kind: contentKind } },
    saves: [],
    favoriteFolderIds: [],
  };
}

const sampleSource: Schema<"TranslationSource"> = {
  id: "11111111-1111-4111-8111-111111111111",
  gameId: "6dd5d52a-2702-4fa9-a56d-0573f16a68ea",
  contentHash: "hash-v1",
  coreId: "tyranoscript",
  engine: "tyranoscript",
  extractorVersion: 1,
  sizeBytes: 2048,
  sha256: "abc",
  fileCount: 3,
  entryCount: 42,
  speakerCount: 5,
  createdAtMs: 1000,
  updatedAtMs: 1000,
};

const sampleItem: Schema<"GameTranslation"> = {
  id: "22222222-2222-4222-8222-222222222222",
  gameId: "6dd5d52a-2702-4fa9-a56d-0573f16a68ea",
  coreId: "tyranoscript",
  engine: "tyranoscript",
  sourceDigest: "hash-v1",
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
  stale: false,
  version: 1,
  createdAtMs: 2000,
  updatedAtMs: 2000,
};

it("hides completely and makes zero requests for unsupported cores", () => {
  expect(coreSupportsTranslation(catalog, "nes", "fceumm", "SINGLE_FILE")).toBe(false);
  expect(coreSupportsTranslation(catalog, "tyranoscript", "tyranoscript", "TYRANOSCRIPT_PROJECT")).toBe(true);
  const { container } = render(
    <GameTranslationPanel detail={makeDetail("nes", "fceumm", "SINGLE_FILE")} coreId="fceumm" catalog={catalog} />,
  );
  expect(container).toBeEmptyDOMElement();
  expect(calls.get).not.toHaveBeenCalled();
});

it("extracts dialogue, uploads translated json, shows report, toggles active, and deletes", async () => {
  const stateRef: { current: Schema<"GameTranslationsState"> } = {
    current: {
      supported: true,
      coreId: "tyranoscript",
      engine: "tyranoscript",
      hasStaticOverlay: false,
      source: null,
      activeTranslationId: null,
      items: [],
    },
  };
  calls.get.mockImplementation(async () => ({ data: stateRef.current, response: new Response() }));
  calls.post.mockImplementation(async (path: string, init?: { body?: { translationId?: string | null } }) => {
    if (path.endsWith("/extract")) {
      stateRef.current = { ...stateRef.current, source: sampleSource };
      return { data: sampleSource, response: new Response() };
    }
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
        totalSpeakers: 5,
        translatedSpeakers: 5,
        unmatchedEntries: 0,
        hashMismatches: 0,
        warningCount: 1,
        warnings: [{ code: "TAG_MISMATCH", file: "data/scenario/scene1.ks", id: "1", message: "缺少占位标签 [r]" }],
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

  fireEvent.click(await screen.findByRole("button", { name: "提取对话" }));
  expect(await screen.findByRole("link", { name: "导出原文 JSON" })).toHaveAttribute(
    "href",
    "/api/v1/admin/games/6dd5d52a-2702-4fa9-a56d-0573f16a68ea/translations/source?coreId=tyranoscript",
  );

  fireEvent.change(screen.getByLabelText("译本名称"), { target: { value: "简中 AI 译本" } });
  fireEvent.change(screen.getByLabelText("翻译 JSON 文件"), {
    target: { files: [new File(["{}"], "zh.json", { type: "application/json" })] },
  });
  fireEvent.click(screen.getByRole("button", { name: "上传并校验译文" }));

  expect(await screen.findByText(/最近上传校验结果（标准结构化 JSON）/)).toBeVisible();
  expect(await screen.findByText("当前全站生效")).toBeVisible();
  expect(screen.getByText("缺少占位标签 [r]")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "停用" }));
  expect(await screen.findByRole("button", { name: "设为全站生效" })).toBeEnabled();

  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  fireEvent.click(await screen.findByRole("button", { name: "确认" }));
  await waitFor(() => expect(calls.del).toHaveBeenCalledTimes(1));
  expect(await screen.findByText(/暂无已上传译本/)).toBeVisible();
});

it("warns about static overlay precedence and disables activation for stale translations", async () => {
  calls.get.mockResolvedValue({
    data: {
      supported: true,
      coreId: "tyranoscript",
      engine: "tyranoscript",
      hasStaticOverlay: true,
      source: null,
      activeTranslationId: null,
      items: [{ ...sampleItem, enabled: false, stale: true }],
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
  expect(screen.getByText("游戏内容已变更")).toBeVisible();
  expect(screen.getByRole("button", { name: "设为全站生效" })).toBeDisabled();
});
