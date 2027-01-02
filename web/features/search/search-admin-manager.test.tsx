import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/toast-provider";
import type { AdminSearchStatus, SearchDebugResponse } from "./api";
import { SearchAdminManager } from "./search-admin-manager";

function renderManager() {
  return render(
    <ToastProvider>
      <SearchAdminManager />
    </ToastProvider>,
  );
}

const baseStatus: AdminSearchStatus = {
  configured: true,
  semanticAvailable: true,
  config: {
    enabled: true,
    baseUrl: "http://192.168.50.162:11434/v1",
    hasApiKey: true,
    apiKeyMasked: "sk-****89ab",
    model: "bge-m3",
    dimensions: 0,
    maxInputRunes: 1400,
    batchSize: 32,
    concurrency: 2,
    queryTimeoutMs: 3000,
    minSimilarity: 0.35,
  },
  control: {
    indexingEnabled: true,
    pausedAtMs: null,
    generation: 2,
  },
  stats: {
    totalPublished: 480,
    readyCount: 420,
    pendingCount: 40,
    staleCount: 15,
    failedCount: 5,
    detectedDimensions: 1024,
    memoryBytes: 1720320,
    lastSyncedAtMs: 1798464000000,
    workerRunning: false,
  },
  recentFailures: [
    {
      gameId: "11111111-1111-1111-1111-111111111111",
      title: "异常测试游戏",
      attemptCount: 3,
      lastError: "context length exceeded",
      updatedAtMs: 1798464000000,
      nextRetryAtMs: 1798467600000,
    },
  ],
};

const sampleDebugResponse: SearchDebugResponse = {
  normalizedQuery: "metal slug",
  tokens: ["metal", "slug"],
  lexicalTookMs: 2,
  semanticTookMs: 11,
  hybridTookMs: 13,
  semanticDegraded: false,
  lexical: [
    {
      gameId: "22222222-2222-2222-2222-222222222222",
      title: "合金弹头 X",
      directoryName: "FBNeo 街机",
      isHack: false,
      isNsfw: false,
      score: 48,
      lexicalScore: 48,
      tags: ["横版射击"],
    },
  ],
  semantic: [
    {
      gameId: "33333333-3333-3333-3333-333333333333",
      title: "合金弹头 3 无敌改版",
      directoryName: "FBNeo 街机",
      isHack: true,
      isNsfw: false,
      score: 0.7421,
      semanticScore: 0.7421,
      tags: ["横版射击", "Hack"],
    },
  ],
  hybrid: [
    {
      gameId: "22222222-2222-2222-2222-222222222222",
      title: "合金弹头 X",
      directoryName: "FBNeo 街机",
      isHack: false,
      isNsfw: false,
      score: 0.0328,
      lexicalScore: 48,
      semanticScore: 0.71,
      tags: ["横版射击"],
    },
  ],
};

function requestMeta(input: RequestInfo | URL, init?: RequestInit) {
  const url =
    typeof input === "string"
      ? input
      : input instanceof Request
        ? input.url
        : input.toString();
  const method = input instanceof Request ? input.method : init?.method ?? "GET";
  return { url, method };
}

async function readJsonBody(input: RequestInfo | URL, init?: RequestInit): Promise<Record<string, unknown>> {
  if (typeof init?.body === "string") {
    return JSON.parse(init.body) as Record<string, unknown>;
  }
  if (input instanceof Request) {
    const text = await input.clone().text();
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  }
  return {};
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SearchAdminManager", () => {
  it("supports testing, saving (omitting empty API key to preserve saved secret), and deleting embedding config", async () => {
    let current = { ...baseStatus };
    const calls: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const { url, method } = requestMeta(input, init);
        const body = method !== "GET" ? await readJsonBody(input, init) : {};
        calls.push({ url, method, body });

        if (url.includes("/api/v1/admin/search/status")) {
          return Response.json(current);
        }
        if (url.includes("/api/v1/admin/search/embedding/test") && method === "POST") {
          return Response.json({ ok: true, dimensions: 1024, latencyMs: 18 });
        }
        if (url.includes("/api/v1/admin/search/embedding/config") && method === "PUT") {
          current = {
            ...current,
            config: {
              ...current.config,
              model: String(body.model ?? current.config.model),
              minSimilarity: Number(body.minSimilarity ?? current.config.minSimilarity),
            },
          };
          return Response.json(current);
        }
        if (url.includes("/api/v1/admin/search/embedding/config") && method === "DELETE") {
          current = {
            ...current,
            configured: false,
            semanticAvailable: false,
            config: { ...current.config, enabled: false, baseUrl: "", model: "", hasApiKey: false, apiKeyMasked: "" },
          };
          return Response.json(current);
        }
        if (url.includes("/api/v1/platform-instances")) {
          return Response.json({ items: [] });
        }
        if (url.includes("/api/v1/tags")) {
          return Response.json({ items: [] });
        }
        return Response.json({});
      }),
    );

    renderManager();
    expect(await screen.findByText("1. Embedding 接口配置与测活")).toBeVisible();
    expect(screen.getByText(/当前已保存：sk-\*\*\*\*89ab/)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    expect(await screen.findByText(/探测到 1024 维向量，响应延迟 18 ms/)).toBeVisible();

    // Update minSimilarity without re-entering API key -> apiKey omitted from PUT body.
    fireEvent.change(screen.getByLabelText(/语义最低相似度阈值/), { target: { value: "0.4" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() =>
      expect(calls.some((call) => call.url.includes("/embedding/config") && call.method === "PUT")).toBe(true),
    );
    const saveCall = calls.find((call) => call.url.includes("/embedding/config") && call.method === "PUT")!;
    expect(saveCall.body.minSimilarity).toBe(0.4);
    expect(saveCall.body).not.toHaveProperty("apiKey");

    // Clear config goes through confirm dialog.
    fireEvent.click(screen.getByRole("button", { name: "清空配置" }));
    expect(screen.getByRole("alertdialog", { name: "清空 Embedding 配置" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "确认清空配置" }));
    await waitFor(() => expect(screen.getByText("未配置")).toBeVisible());
  });

  it("controls indexing pause/resume, incremental reindex, confirmed force reindex, confirmed purge, and displays failures", async () => {
    let current = { ...baseStatus };
    const actions: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const { url, method } = requestMeta(input, init);
        const body = method !== "GET" ? await readJsonBody(input, init) : {};
        if (url.includes("/api/v1/admin/search/")) {
          actions.push({ url, method, body });
        }
        if (url.includes("/api/v1/admin/search/status")) {
          return Response.json(current);
        }
        if (url.includes("/api/v1/admin/search/embedding/control") && method === "PATCH") {
          current = {
            ...current,
            control: { ...current.control, indexingEnabled: Boolean(body.indexingEnabled) },
          };
          return Response.json(current);
        }
        if (url.includes("/api/v1/admin/search/embedding/reindex") && method === "POST") {
          current = {
            ...current,
            control: {
              ...current.control,
              generation: body.force ? current.control.generation + 1 : current.control.generation,
            },
          };
          return Response.json(current);
        }
        if (url.includes("/api/v1/admin/search/embedding/purge") && method === "POST") {
          current = {
            ...current,
            stats: { ...current.stats, readyCount: 0, memoryBytes: 0, failedCount: 0 },
            recentFailures: [],
          };
          return Response.json(current);
        }
        return Response.json({ items: [] });
      }),
    );

    renderManager();
    expect(await screen.findByText("420 / 480 (88%)")).toBeVisible();
    expect(screen.getByText("1.7MB")).toBeVisible();
    expect(screen.getByText("最近失败记录（1）")).toBeVisible();
    expect(screen.getByText("异常测试游戏")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "暂停后台同步" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "开启后台同步" })).toBeVisible());

    fireEvent.click(screen.getByRole("button", { name: "增量补齐" }));
    await waitFor(() =>
      expect(
        actions.some(
          (item) => item.url.includes("/reindex") && item.method === "POST" && item.body.force === false,
        ),
      ).toBe(true),
    );

    fireEvent.click(screen.getByRole("button", { name: "全量重建" }));
    expect(screen.getByRole("alertdialog", { name: "强制全量重建向量索引" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "确认全量重建" }));
    await waitFor(() =>
      expect(
        actions.some(
          (item) => item.url.includes("/reindex") && item.method === "POST" && item.body.force === true,
        ),
      ).toBe(true),
    );

    fireEvent.click(screen.getByRole("button", { name: "清空向量" }));
    expect(screen.getByRole("alertdialog", { name: "清空向量索引" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "确认清空向量" }));
    await waitFor(() => expect(screen.getByText("0 / 480 (0%)")).toBeVisible());
  });

  it("runs side-by-side debug comparison with dynamic Hack exclusion and renders 3 columns", async () => {
    let capturedDebugBody: Record<string, unknown> | null = null;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const { url, method } = requestMeta(input, init);
        if (url.includes("/api/v1/admin/search/status")) {
          return Response.json(baseStatus);
        }
        if (url.includes("/api/v1/platform-instances")) {
          return Response.json({
            items: [
              {
                id: "dir-fbneo",
                name: "FBNeo 街机",
                slug: "fbneo",
                description: "",
                platformId: "neogeo",
                defaultCoreId: "fbneo",
                coreIds: ["fbneo"],
                enabled: true,
                gameCount: 100,
                version: 1,
              },
            ],
          });
        }
        if (url.includes("/api/v1/tags")) {
          return Response.json({
            items: [{ id: "hack-uuid-999", name: "Hack", nsfw: false, version: 1, gameCount: 80 }],
          });
        }
        if (url.includes("/api/v1/admin/search/debug") && method === "POST") {
          capturedDebugBody = await readJsonBody(input, init);
          return Response.json(sampleDebugResponse);
        }
        return Response.json({ items: [] });
      }),
    );

    renderManager();
    expect(await screen.findByText("3. 召回对比调试台")).toBeVisible();

    fireEvent.change(screen.getByRole("searchbox", { name: "调试查询词" }), {
      target: { value: "Metal Slug" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "限定目录" }), {
      target: { value: "dir-fbneo" },
    });
    fireEvent.click(screen.getByLabelText("包含成人向（NSFW）"));
    fireEvent.click(await screen.findByLabelText("排除 Hack 改版"));
    fireEvent.click(screen.getByRole("button", { name: "运行对比" }));

    expect(await screen.findByText("词法 Lexical")).toBeVisible();
    expect(screen.getByText("语义 Semantic")).toBeVisible();
    expect(screen.getByText("混合 Hybrid")).toBeVisible();
    expect(screen.getAllByText("合金弹头 X")).toHaveLength(2);
    expect(screen.getByText("合金弹头 3 无敌改版")).toBeVisible();
    expect(screen.getAllByText("Hack")).toHaveLength(1);
    expect(screen.getByText("0.7421")).toBeVisible();
    expect(capturedDebugBody).toEqual({
      q: "Metal Slug",
      platformInstanceId: "dir-fbneo",
      excludeTagIds: ["hack-uuid-999"],
      includeNsfw: true,
      limit: 10,
    });
  });
});
