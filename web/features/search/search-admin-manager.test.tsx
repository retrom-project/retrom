import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

const unconfiguredStatus: AdminSearchStatus = {
  configured: false,
  semanticAvailable: false,
  config: {
    enabled: false,
    baseUrl: "",
    hasApiKey: false,
    apiKeyMasked: "",
    model: "",
    dimensions: 0,
    maxInputRunes: 1400,
    batchSize: 32,
    concurrency: 2,
    queryTimeoutMs: 3000,
    minSimilarity: 0.38,
  },
  control: {
    indexingEnabled: true,
    pausedAtMs: null,
    generation: 1,
  },
  stats: {
    totalPublished: 480,
    readyCount: 0,
    pendingCount: 0,
    staleCount: 0,
    failedCount: 0,
    detectedDimensions: 0,
    memoryBytes: 0,
    lastSyncedAtMs: null,
    workerRunning: false,
  },
};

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
    minSimilarity: 0.38,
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

type RecordedCall = {
  url: string;
  method: string;
  body: Record<string, unknown>;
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

function applySavedConfig(current: AdminSearchStatus, body: Record<string, unknown>): AdminSearchStatus {
  const hasNewKey = typeof body.apiKey === "string" && body.apiKey.trim() !== "";
  return {
    ...current,
    configured: true,
    config: {
      enabled: Boolean(body.enabled),
      baseUrl: String(body.baseUrl ?? current.config.baseUrl),
      hasApiKey: hasNewKey ? true : current.config.hasApiKey,
      apiKeyMasked: hasNewKey ? "sk-i****key" : current.config.apiKeyMasked,
      model: String(body.model ?? current.config.model),
      dimensions: Number(body.dimensions ?? current.config.dimensions),
      maxInputRunes: Number(body.maxInputRunes ?? current.config.maxInputRunes),
      batchSize: Number(body.batchSize ?? current.config.batchSize),
      concurrency: Number(body.concurrency ?? current.config.concurrency),
      queryTimeoutMs: Number(body.queryTimeoutMs ?? current.config.queryTimeoutMs),
      minSimilarity: Number(body.minSimilarity ?? current.config.minSimilarity),
    },
  };
}

function stubConfigFetch(initialStatus: AdminSearchStatus, testLatencyMs: number) {
  let current = structuredClone(initialStatus);
  const calls: RecordedCall[] = [];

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
        return Response.json({ ok: true, dimensions: 1024, latencyMs: testLatencyMs });
      }
      if (url.includes("/api/v1/admin/search/embedding/config") && method === "PUT") {
        current = applySavedConfig(current, body);
        return Response.json(current);
      }
      if (url.includes("/api/v1/admin/search/embedding/config") && method === "DELETE") {
        current = structuredClone(unconfiguredStatus);
        return Response.json(current);
      }
      return Response.json({ items: [] });
    }),
  );

  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SearchAdminManager — 接口配置", () => {
  it("guides unconfigured data tab back to config tab and allows initial full-field setup via modal", async () => {
    const calls = stubConfigFetch(unconfiguredStatus, 14);

    renderManager();
    expect(await screen.findByRole("heading", { name: "语义检索" })).toBeVisible();
    expect(screen.queryByText("检索与语义")).not.toBeInTheDocument();

    const configTab = screen.getByRole("tab", { name: "接口配置" });
    const dataTab = screen.getByRole("tab", { name: "数据管理" });
    expect(configTab).toHaveAttribute("aria-selected", "true");
    expect(dataTab).toHaveAttribute("aria-selected", "false");
    expect(screen.getByText("待配置")).toBeVisible();
    expect(screen.queryByLabelText(/Base URL/)).not.toBeInTheDocument();

    fireEvent.click(dataTab);
    expect(screen.getByText("尚未配置 Embedding 接口")).toBeVisible();
    expect(screen.queryByText("向量同步状态")).not.toBeInTheDocument();
    expect(screen.queryByText("召回测试")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "前往接口配置" }));
    expect(screen.getByRole("tab", { name: "接口配置" })).toHaveAttribute("aria-selected", "true");

    fireEvent.click(screen.getByRole("button", { name: "配置接口" }));
    const dialog = screen.getByRole("dialog", { name: "配置 Embedding 接口" });
    expect(within(dialog).getByLabelText(/Model（必填）/)).toBeEnabled();
    expect(within(dialog).getByLabelText(/向量维度/)).toBeEnabled();
    expect(within(dialog).getByLabelText(/单条文本字符上限/)).toBeEnabled();

    fireEvent.click(within(dialog).getByRole("button", { name: "OpenAI (text-embedding-3-small)" }));
    expect(within(dialog).getByLabelText(/单条文本字符上限/)).toHaveValue(1400);
    expect(within(dialog).getByLabelText(/语义最低相似度阈值/)).toHaveValue(0.38);

    fireEvent.click(within(dialog).getByRole("button", { name: "Ollama 本地 (bge-m3)" }));
    expect(within(dialog).getByLabelText(/Base URL/)).toHaveValue("http://127.0.0.1:11434/v1");
    expect(within(dialog).getByLabelText(/Model（必填）/)).toHaveValue("bge-m3");
    expect(within(dialog).getByLabelText(/单条文本字符上限/)).toHaveValue(2400);
    expect(within(dialog).getByLabelText(/语义最低相似度阈值/)).toHaveValue(0.38);

    fireEvent.change(within(dialog).getByLabelText("API Key"), { target: { value: "sk-initial-key" } });
    fireEvent.change(within(dialog).getByLabelText(/并发数/), { target: { value: "3" } });

    fireEvent.click(within(dialog).getByRole("button", { name: "测试连接" }));
    expect(await within(dialog).findByText(/探测到 1024 维向量，响应延迟 14 ms/)).toBeVisible();

    fireEvent.click(within(dialog).getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    const saveCall = calls.find((call) => call.url.includes("/embedding/config") && call.method === "PUT")!;
    expect(saveCall.body).toEqual({
      enabled: true,
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "sk-initial-key",
      model: "bge-m3",
      dimensions: 0,
      maxInputRunes: 2400,
      batchSize: 32,
      concurrency: 3,
      queryTimeoutMs: 3000,
      minSimilarity: 0.38,
    });
    expect(screen.getByText("2400 字符")).toBeVisible();
    expect(screen.getByText("3 并发")).toBeVisible();
    expect(screen.getByRole("button", { name: "修改配置" })).toBeVisible();
    expect(screen.getByRole("button", { name: "删除配置" })).toBeVisible();
  });

  it("renders configured summary card, locks reindex fields in edit modal, preserves blank apiKey, and deletes with confirmation", async () => {
    const calls = stubConfigFetch(baseStatus, 18);

    renderManager();
    expect(await screen.findByText("Embedding 接口配置")).toBeVisible();
    expect(screen.getByText("已启用 · 语义可用")).toBeVisible();
    expect(screen.getByText("http://192.168.50.162:11434/v1")).toBeVisible();
    expect(screen.getByText("sk-****89ab")).toBeVisible();
    expect(screen.getByText("bge-m3")).toBeVisible();
    expect(screen.getByText("自动探测（1024 维）")).toBeVisible();
    expect(screen.getByText("1400 字符")).toBeVisible();
    expect(screen.getByText("2 并发")).toBeVisible();
    expect(screen.getByText("3000 ms")).toBeVisible();
    expect(screen.getByText("0.38")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "修改配置" }));
    const dialog = screen.getByRole("dialog", { name: "修改 Embedding 接口配置" });
    expect(
      within(dialog).getByText(/模型、向量维度与输入长度变更会影响全量向量，如需调整请先删除配置后重新配置/),
    ).toBeVisible();
    expect(within(dialog).queryByRole("button", { name: /Ollama 本地/ })).not.toBeInTheDocument();

    expect(within(dialog).getByLabelText(/Model（必填）/)).toBeDisabled();
    expect(within(dialog).getByLabelText(/向量维度/)).toBeDisabled();
    expect(within(dialog).getByLabelText(/单条文本字符上限/)).toBeDisabled();

    const baseUrlInput = within(dialog).getByLabelText(/Base URL/);
    const apiKeyInput = within(dialog).getByLabelText(/^API Key/);
    const batchInput = within(dialog).getByLabelText(/批大小/);
    const concurrencyInput = within(dialog).getByLabelText(/并发数/);
    const timeoutInput = within(dialog).getByLabelText(/在线查询超时/);
    const minSimInput = within(dialog).getByLabelText(/语义最低相似度阈值/);

    expect(baseUrlInput).toBeEnabled();
    expect(apiKeyInput).toBeEnabled();
    expect(batchInput).toBeEnabled();
    expect(concurrencyInput).toBeEnabled();
    expect(timeoutInput).toBeEnabled();
    expect(minSimInput).toBeEnabled();

    fireEvent.change(baseUrlInput, { target: { value: "http://10.0.0.8:11434/v1" } });
    fireEvent.change(batchInput, { target: { value: "48" } });
    fireEvent.change(concurrencyInput, { target: { value: "4" } });
    fireEvent.change(timeoutInput, { target: { value: "4500" } });
    fireEvent.change(minSimInput, { target: { value: "0.42" } });

    fireEvent.click(within(dialog).getByRole("button", { name: "测试连接" }));
    expect(await within(dialog).findByText(/探测到 1024 维向量，响应延迟 18 ms/)).toBeVisible();

    fireEvent.click(within(dialog).getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    const saveCall = calls.find((call) => call.url.includes("/embedding/config") && call.method === "PUT")!;
    expect(saveCall.body).toEqual({
      enabled: true,
      baseUrl: "http://10.0.0.8:11434/v1",
      model: "bge-m3",
      dimensions: 0,
      maxInputRunes: 1400,
      batchSize: 48,
      concurrency: 4,
      queryTimeoutMs: 4500,
      minSimilarity: 0.42,
    });
    expect(saveCall.body).not.toHaveProperty("apiKey");
    expect(screen.getByText("http://10.0.0.8:11434/v1")).toBeVisible();
    expect(screen.getByText("4 并发")).toBeVisible();
    expect(screen.getByText("4500 ms")).toBeVisible();
    expect(screen.getByText("0.42")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "删除配置" }));
    expect(screen.getByRole("alertdialog", { name: "删除 Embedding 接口配置" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "确认删除配置" }));
    await waitFor(() => expect(screen.getByText("待配置")).toBeVisible());
    expect(screen.getByRole("button", { name: "配置接口" })).toBeVisible();
  });

  it("surfaces a clear Chinese error inside the modal when PUT returns 409 EMBEDDING_CONFIG_IMMUTABLE", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const { url, method } = requestMeta(input, init);
        if (url.includes("/api/v1/admin/search/status")) {
          return Response.json(baseStatus);
        }
        if (url.includes("/api/v1/admin/search/embedding/config") && method === "PUT") {
          return Response.json(
            {
              code: "EMBEDDING_CONFIG_IMMUTABLE",
              message:
                "Model, dimensions, and maxInputRunes cannot be changed once configured; delete the current configuration before reconfiguring",
            },
            { status: 409 },
          );
        }
        return Response.json({ items: [] });
      }),
    );

    renderManager();
    fireEvent.click(await screen.findByRole("button", { name: "修改配置" }));
    const dialog = screen.getByRole("dialog", { name: "修改 Embedding 接口配置" });

    fireEvent.click(within(dialog).getByRole("button", { name: "保存配置" }));
    expect(
      await within(dialog).findByText(
        "模型、向量维度与输入长度在已配置后不可修改，请先删除当前配置后再重新配置。",
      ),
    ).toBeVisible();
    expect(screen.getByRole("dialog", { name: "修改 Embedding 接口配置" })).toBeVisible();
  });
});

describe("SearchAdminManager — 数据管理", () => {
  it("controls sync via panel-head split button, dropdown menu items, confirm dialogs, Escape and outside click", async () => {
    let current = structuredClone(baseStatus);
    const actions: RecordedCall[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const { url, method } = requestMeta(input, init);
        const body = method !== "GET" ? await readJsonBody(input, init) : {};
        if (url.includes("/api/v1/admin/search/")) {
          actions.push({ url, method, body });
        }
        if (url.includes("/api/v1/admin/logs/summary")) {
          return Response.json({
            windowMinutes: 60,
            items: [{ catalog: "search", errorCount: 2, warnCount: 1, latestAtMs: 1798464000000 }],
          });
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
          };
          return Response.json(current);
        }
        return Response.json({ items: [] });
      }),
    );

    renderManager();
    const logAlert = await screen.findByRole("link", { name: /近 1 小时有 3 条异常日志/ });
    expect(logAlert).toHaveAttribute("href", "/admin/logs?catalog=search");

    fireEvent.click(await screen.findByRole("tab", { name: "数据管理" }));
    const indexHeading = await screen.findByRole("heading", { name: "向量同步状态" });
    expect(indexHeading).toBeVisible();
    expect(screen.getByText("420 / 480 (88%)")).toBeVisible();
    expect(screen.getByText("1.7MB")).toBeVisible();
    expect(screen.queryByText(/最近失败记录/)).not.toBeInTheDocument();

    const failBanner = screen.getByRole("alert");
    expect(failBanner).toHaveTextContent("当前有 5 款游戏向量构建失败");
    expect(within(failBanner).getByRole("link", { name: "查看系统日志" })).toHaveAttribute(
      "href",
      "/admin/logs?catalog=search",
    );

    // Split button lives in panel-head alongside the section heading; progress card sits directly in panel-body.
    const splitGroup = screen.getByRole("group", { name: "向量同步操作" });
    const panelHead = indexHeading.closest(".panel-head");
    expect(panelHead).not.toBeNull();
    expect(splitGroup.closest(".panel-head")).toBe(panelHead);
    const progressBar = screen.getByRole("progressbar", { name: "向量索引进度" });
    expect(progressBar.closest(".search-progress-row")).toBeNull();
    expect(progressBar.closest(".search-progress-card")?.parentElement).toHaveClass("panel-body");

    // Standalone bottom buttons are gone; menu items are hidden before opening dropdown.
    expect(screen.queryByRole("button", { name: "暂停后台同步" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "增量补齐" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "全量重建" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "清空向量" })).not.toBeInTheDocument();

    const trigger = screen.getByRole("button", { name: "更多向量操作" });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    // Primary split-button segment toggles 暂停同步 <-> 开启后台同步.
    fireEvent.click(screen.getByRole("button", { name: "暂停同步" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "开启后台同步" })).toBeVisible());
    fireEvent.click(screen.getByRole("button", { name: "开启后台同步" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "暂停同步" })).toBeVisible());

    // Opening dropdown reveals menu items and separator; Escape closes and returns focus.
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const openMenu = screen.getByRole("menu", { name: "更多向量操作" });
    expect(within(openMenu).getByRole("menuitem", { name: "增量补齐" })).toBeVisible();
    expect(within(openMenu).getByRole("menuitem", { name: "全量重建" })).toBeVisible();
    expect(within(openMenu).getByRole("separator")).toBeInTheDocument();
    expect(within(openMenu).getByRole("menuitem", { name: "清空向量" })).toBeVisible();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();

    // Outside click closes open dropdown.
    fireEvent.click(trigger);
    expect(screen.getByRole("menu")).toBeVisible();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    // 增量补齐 triggers incremental reindex and closes menu.
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitem", { name: "增量补齐" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(
        actions.some(
          (item) => item.url.includes("/reindex") && item.method === "POST" && item.body.force === false,
        ),
      ).toBe(true),
    );

    // 全量重建 closes menu and opens confirmation dialog.
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitem", { name: "全量重建" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByRole("alertdialog", { name: "强制全量重建向量索引" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "确认全量重建" }));
    await waitFor(() =>
      expect(
        actions.some(
          (item) => item.url.includes("/reindex") && item.method === "POST" && item.body.force === true,
        ),
      ).toBe(true),
    );

    // 清空向量 closes menu and opens danger confirmation dialog; failedCount=0 hides failure reminder banner.
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitem", { name: "清空向量" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByRole("alertdialog", { name: "清空向量索引" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "确认清空向量" }));
    await waitFor(() => expect(screen.getByText("0 / 480 (0%)")).toBeVisible());
    expect(screen.queryByText(/款游戏向量构建失败/)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "查看系统日志" })).not.toBeInTheDocument();
  });

  it("runs side-by-side recall test with dynamic Hack exclusion and renders 3 columns", async () => {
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
    fireEvent.click(await screen.findByRole("tab", { name: "数据管理" }));
    expect(await screen.findByText("召回测试")).toBeVisible();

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
    expect(screen.getByText("归一化查询：")).toBeVisible();
    expect(screen.getByText("metal slug")).toBeVisible();
    expect(screen.getByText("Token：")).toBeVisible();
    expect(screen.queryByText(/词元：/)).not.toBeInTheDocument();
    expect(screen.getByText("metal")).toBeVisible();
    expect(screen.getByText("slug")).toBeVisible();
    expect(screen.getByText("耗时：")).toBeVisible();
    expect(screen.getByText("2 ms")).toBeVisible();
    expect(screen.getByText("11 ms")).toBeVisible();
    expect(screen.getByText("13 ms")).toBeVisible();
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
