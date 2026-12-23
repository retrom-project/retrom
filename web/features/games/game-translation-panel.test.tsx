import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "@/components/toast-test-utils";
import type * as ApiClient from "@/lib/api/client";
import type { Schema } from "@/lib/api/types";
import { coreSupportsTranslation, GameTranslationPanel } from "./game-translation-panel";

const calls = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn(), upload: vi.fn() }));
vi.mock("@/lib/api/client", async (original) => ({
  ...(await original<typeof ApiClient>()),
  api: { GET: calls.get, POST: calls.post, PATCH: calls.patch, DELETE: calls.del },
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
  untranslatedEntries: 2,
  autoFixedEntries: 3,
  totalSpeakers: 5,
  translatedSpeakers: 5,
  warningCount: 1,
  issueCount: 1,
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
        untranslatedEntries: 2,
        autoFixedEntries: 3,
        totalSpeakers: 5,
        translatedSpeakers: 5,
        unmatchedEntries: 0,
        hashMismatches: 0,
        warningCount: 1,
        warnings: [{
          code: "TAG_MISMATCH",
          file: "data/scenario/scene1.ks",
          id: "1",
          original: "おはよう[r]世界",
          rejectedTranslation: "早安世界",
          tags: ["[r]"],
          message: "缺少占位标签 [r]",
        }],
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
  expect(await screen.findByRole("link", { name: "导出 AI 保护模板（⟦T1⟧）" })).toHaveAttribute(
    "href",
    "/api/v1/admin/games/6dd5d52a-2702-4fa9-a56d-0573f16a68ea/translations/source?coreId=tyranoscript&mode=tokenized",
  );
  expect(screen.getByRole("link", { name: "导出原文 JSON" })).toHaveAttribute(
    "href",
    "/api/v1/admin/games/6dd5d52a-2702-4fa9-a56d-0573f16a68ea/translations/source?coreId=tyranoscript",
  );

  fireEvent.change(screen.getByLabelText("译本名称"), { target: { value: "简中 AI 译本" } });
  fireEvent.change(screen.getByLabelText("翻译 JSON 文件"), {
    target: { files: [new File(["{}"], "zh.json", { type: "application/json" })] },
  });
  fireEvent.click(screen.getByRole("button", { name: "上传并校验译文" }));

  expect(await screen.findByText(/最近校验结果（标准结构化 JSON）/)).toBeVisible();
  expect(await screen.findByText("当前全站生效")).toBeVisible();
  expect(screen.getByText("自动修复 3")).toBeVisible();
  expect(screen.getByText("异常拦截 1")).toBeVisible();
  expect(screen.getByText("缺少占位标签 [r]")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "导出待修补包（⟦T1⟧）" })).toHaveAttribute(
    "href",
    "/api/v1/admin/games/6dd5d52a-2702-4fa9-a56d-0573f16a68ea/translations/22222222-2222-4222-8222-222222222222/delta?scope=pending&mode=tokenized",
  );

  fireEvent.click(screen.getByRole("button", { name: "停用" }));
  expect(await screen.findByRole("button", { name: "设为全站生效" })).toBeEnabled();

  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  fireEvent.click(await screen.findByRole("button", { name: "确认" }));
  await waitFor(() => expect(calls.del).toHaveBeenCalledTimes(1));
  expect(await screen.findByText(/暂无已上传译本/)).toBeVisible();
});

it("merges incremental patch files and repairs rejected entries inline with tag insertion chips", async () => {
  const issueItem: Schema<"TranslationIssue"> = {
    code: "TAG_MISMATCH",
    file: "data/scenario/scene1.ks",
    id: "1",
    speaker: "Hero",
    original: "おはよう[r]世界",
    rejectedTranslation: "早安世界",
    tags: ["[r]"],
    message: "缺少排版标签 [r]",
  };
  const stateRef: { current: Schema<"GameTranslationsState"> } = {
    current: {
      supported: true,
      coreId: "tyranoscript",
      engine: "tyranoscript",
      hasStaticOverlay: false,
      source: sampleSource,
      activeTranslationId: sampleItem.id,
      items: [sampleItem],
    },
  };
  let issuesList: Schema<"TranslationIssue">[] = [issueItem];

  calls.get.mockImplementation(async (path: string) => {
    if (path.endsWith("/issues")) {
      return {
        data: { total: issuesList.length, page: 1, pageSize: 10, items: issuesList },
        response: new Response(),
      };
    }
    return { data: stateRef.current, response: new Response() };
  });
  calls.upload.mockImplementation(async () => {
    const nextItem: Schema<"GameTranslation"> = {
      ...sampleItem,
      translatedEntries: 41,
      untranslatedEntries: 1,
      version: 2,
    };
    stateRef.current = { ...stateRef.current, items: [nextItem] };
    return {
      translation: nextItem,
      report: {
        inputMode: "structured",
        totalEntries: 42,
        translatedEntries: 41,
        untranslatedEntries: 1,
        autoFixedEntries: 1,
        totalSpeakers: 5,
        translatedSpeakers: 5,
        unmatchedEntries: 0,
        hashMismatches: 0,
        warningCount: 1,
        warnings: [issueItem],
      },
    };
  });
  calls.patch.mockImplementation(async () => {
    issuesList = [];
    const fixedItem: Schema<"GameTranslation"> = {
      ...sampleItem,
      translatedEntries: 42,
      untranslatedEntries: 0,
      issueCount: 0,
      warningCount: 0,
      version: 3,
    };
    stateRef.current = { ...stateRef.current, items: [fixedItem] };
    return {
      data: {
        translation: fixedItem,
        report: {
          inputMode: "structured",
          totalEntries: 42,
          translatedEntries: 42,
          untranslatedEntries: 0,
          autoFixedEntries: 0,
          totalSpeakers: 5,
          translatedSpeakers: 5,
          unmatchedEntries: 0,
          hashMismatches: 0,
          warningCount: 0,
          warnings: [],
        },
      },
      response: new Response(),
    };
  });

  render(
    <GameTranslationPanel
      detail={makeDetail("tyranoscript", "tyranoscript", "TYRANOSCRIPT_PROJECT")}
      coreId="tyranoscript"
      catalog={catalog}
    />,
  );

  const patchInput = await screen.findByLabelText("为 简中 AI 译本 增量合入补丁");
  fireEvent.change(patchInput, {
    target: { files: [new File(['{"a":"b"}'], "delta.json", { type: "application/json" })] },
  });
  await waitFor(() =>
    expect(calls.upload).toHaveBeenCalledWith(
      "/api/v1/admin/games/6dd5d52a-2702-4fa9-a56d-0573f16a68ea/translations/22222222-2222-4222-8222-222222222222/patch",
      expect.any(FormData),
    ),
  );

  fireEvent.click(await screen.findByRole("button", { name: "在线修复异常 (1)" }));
  expect(await screen.findByText("おはよう[r]世界")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "+ [r]" }));
  expect(screen.getByLabelText("修复译文 data/scenario/scene1.ks#1")).toHaveValue("早安世界[r]");
  fireEvent.click(screen.getByRole("button", { name: "保存修复" }));
  await waitFor(() => expect(calls.patch).toHaveBeenCalledTimes(1));
  expect(await screen.findByText(/对话 42 \/ 42（100%）/)).toBeVisible();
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
