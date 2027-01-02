"use client";
import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FeedbackBanner, StatusBadge } from "@/components/ui";
import type {
  AdminSearchStatus,
  EmbeddingConfigView,
  EmbeddingProviderConfigInput,
  EmbeddingTestRequest,
  EmbeddingTestResponse,
} from "./api";

type Preset = {
  label: string;
  baseUrl: string;
  model: string;
  dimensions: number;
  batchSize: number;
  minSimilarity: number;
};

const PRESETS: Preset[] = [
  {
    label: "Cloudflare Workers AI (@cf/baai/bge-m3)",
    baseUrl: "https://api.cloudflare.com/client/v4/accounts/<account_id>/ai/v1",
    model: "@cf/baai/bge-m3",
    dimensions: 0,
    batchSize: 32,
    minSimilarity: 0.35,
  },
  {
    label: "Ollama 本地 (bge-m3)",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "bge-m3",
    dimensions: 0,
    batchSize: 32,
    minSimilarity: 0.35,
  },
  {
    label: "OpenAI (text-embedding-3-small)",
    baseUrl: "https://api.openai.com/v1",
    model: "text-embedding-3-small",
    dimensions: 1536,
    batchSize: 32,
    minSimilarity: 0.35,
  },
];

type FormState = {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  model: string;
  dimensions: string;
  maxInputRunes: string;
  batchSize: string;
  concurrency: string;
  queryTimeoutMs: string;
  minSimilarity: string;
};

function initialForm(config: EmbeddingConfigView): FormState {
  return {
    enabled: config.enabled,
    baseUrl: config.baseUrl,
    apiKey: "",
    model: config.model,
    dimensions: String(config.dimensions ?? 0),
    maxInputRunes: String(config.maxInputRunes || 1400),
    batchSize: String(config.batchSize || 32),
    concurrency: String(config.concurrency || 2),
    queryTimeoutMs: String(config.queryTimeoutMs || 3000),
    minSimilarity: String(config.minSimilarity || 0.35),
  };
}

function configStatusBadge(status: AdminSearchStatus) {
  if (!status.configured) {
    return <StatusBadge tone="neutral">未配置</StatusBadge>;
  }
  if (status.semanticAvailable) {
    return <StatusBadge tone="good">已启用 · 语义可用</StatusBadge>;
  }
  if (status.config.enabled) {
    return <StatusBadge tone="warn">已启用 · 等待向量就绪</StatusBadge>;
  }
  return <StatusBadge tone="warn">已配置 · 已停用</StatusBadge>;
}

function parseIntField(value: string, fallback: number): number {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseFloatField(value: string, fallback: number): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function TestResultBanner({ result }: { result: EmbeddingTestResponse | null }) {
  if (!result) {
    return null;
  }
  return (
    <FeedbackBanner tone={result.ok ? "good" : "bad"}>
      {result.ok
        ? `连接成功：探测到 ${result.dimensions} 维向量，响应延迟 ${result.latencyMs} ms。`
        : `连接失败${result.latencyMs ? `（${result.latencyMs} ms）` : ""}：${result.error || "未知错误"}`}
    </FeedbackBanner>
  );
}

export function EmbeddingConfigPanel({
  status,
  testResult,
  busyAction,
  onTest,
  onSave,
  onDelete,
}: {
  status: AdminSearchStatus;
  testResult: EmbeddingTestResponse | null;
  busyAction: string;
  onTest: (body: EmbeddingTestRequest) => Promise<boolean>;
  onSave: (body: EmbeddingProviderConfigInput) => Promise<boolean>;
  onDelete: () => Promise<boolean>;
}) {
  const [form, setForm] = useState<FormState>(() => initialForm(status.config));
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const disabled = busyAction !== "";
  const canTestOrSave = form.baseUrl.trim() !== "" && form.model.trim() !== "";
  const apiKeyTrimmed = form.apiKey.trim();

  function patchForm(patch: Partial<FormState>) {
    setForm((current) => ({ ...current, ...patch }));
  }

  function applyPreset(preset: Preset) {
    patchForm({
      baseUrl: preset.baseUrl,
      model: preset.model,
      dimensions: String(preset.dimensions),
      batchSize: String(preset.batchSize),
      minSimilarity: String(preset.minSimilarity),
    });
  }

  function buildTestPayload(): EmbeddingTestRequest {
    const payload: EmbeddingTestRequest = {
      baseUrl: form.baseUrl.trim(),
      model: form.model.trim(),
      dimensions: parseIntField(form.dimensions, 0),
      queryTimeoutMs: parseIntField(form.queryTimeoutMs, 3000),
    };
    if (apiKeyTrimmed) {
      payload.apiKey = apiKeyTrimmed;
    }
    return payload;
  }

  function buildSavePayload(): EmbeddingProviderConfigInput {
    const payload: EmbeddingProviderConfigInput = {
      enabled: form.enabled,
      baseUrl: form.baseUrl.trim(),
      model: form.model.trim(),
      dimensions: parseIntField(form.dimensions, 0),
      maxInputRunes: parseIntField(form.maxInputRunes, 1400),
      batchSize: parseIntField(form.batchSize, 32),
      concurrency: parseIntField(form.concurrency, 2),
      queryTimeoutMs: parseIntField(form.queryTimeoutMs, 3000),
      minSimilarity: parseFloatField(form.minSimilarity, 0.35),
    };
    if (apiKeyTrimmed) {
      payload.apiKey = apiKeyTrimmed;
    }
    return payload;
  }

  async function handleConfirmDelete() {
    const ok = await onDelete();
    if (ok) {
      setConfirmClearOpen(false);
    }
  }

  return (
    <section className="panel" aria-label="Embedding 接口配置与测活">
      <div className="panel-head">
        <div>
          <div className="search-admin-head-row">
            <h2>1. Embedding 接口配置与测活</h2>
            {configStatusBadge(status)}
          </div>
          <p>
            使用统一 OpenAI 兼容协议（POST /embeddings），支持 Cloudflare Workers AI、Ollama 本地与 OpenAI 等服务端。未配置或故障时自动降级为本地多字段词法检索。
          </p>
        </div>
      </div>

      <form
        className="panel-body search-admin-stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (canTestOrSave) {
            void onSave(buildSavePayload());
          }
        }}
      >
        <div className="search-admin-presets">
          <span className="search-admin-presets-label">快速填充指引：</span>
          {PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className="search-preset-chip"
              disabled={disabled}
              onClick={() => applyPreset(preset)}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <EmbeddingConfigFields
          form={form}
          hasApiKey={status.config.hasApiKey}
          apiKeyMasked={status.config.apiKeyMasked}
          disabled={disabled}
          onChange={patchForm}
        />

        <label className="search-checkbox-row">
          <input
            type="checkbox"
            checked={form.enabled}
            disabled={disabled}
            onChange={(event) => patchForm({ enabled: event.target.checked })}
          />
          <span>启用 AI 语义检索（允许游戏库与收藏页使用混合检索与详情页语义相似推荐）</span>
        </label>

        <TestResultBanner result={testResult} />

        <div className="search-actions-row">
          <button
            type="button"
            className="button secondary"
            disabled={disabled || !canTestOrSave}
            onClick={() => void onTest(buildTestPayload())}
          >
            {busyAction === "test" ? "测试中…" : "测试连接"}
          </button>
          <button
            type="submit"
            className="button"
            disabled={disabled || !canTestOrSave}
          >
            {busyAction === "save" ? "保存中…" : "保存配置"}
          </button>
          <button
            type="button"
            className="button danger"
            disabled={disabled || !status.configured}
            onClick={() => setConfirmClearOpen(true)}
          >
            {busyAction === "delete" ? "清空中…" : "清空配置"}
          </button>
        </div>
      </form>

      <ConfirmDialog
        open={confirmClearOpen}
        tone="danger"
        busy={busyAction === "delete"}
        title="清空 Embedding 配置"
        description="清空后将立即停用 AI 语义检索与后台向量同步，已生成的向量记录会被保留以免误删。"
        confirmLabel="确认清空配置"
        onCancel={() => setConfirmClearOpen(false)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </section>
  );
}

function EmbeddingConfigFields({
  form,
  hasApiKey,
  apiKeyMasked,
  disabled,
  onChange,
}: {
  form: FormState;
  hasApiKey: boolean;
  apiKeyMasked: string;
  disabled: boolean;
  onChange: (patch: Partial<FormState>) => void;
}) {
  return (
    <div className="search-form-grid">
      <label className="search-field is-wide">
        <span>Base URL（必填）</span>
        <input
          type="text"
          required
          disabled={disabled}
          placeholder="https://api.cloudflare.com/client/v4/accounts/<id>/ai/v1 或 http://127.0.0.1:11434/v1"
          value={form.baseUrl}
          onChange={(event) => onChange({ baseUrl: event.target.value })}
        />
        <small>兼容 Cloudflare Workers AI、Ollama、vLLM 与 OpenAI /v1 端点。</small>
      </label>

      <label className="search-field">
        <span>API Key</span>
        <input
          type="password"
          autoComplete="new-password"
          disabled={disabled}
          placeholder={
            hasApiKey
              ? `已保存（${apiKeyMasked || "***"}），留空不修改`
              : "留空适用于 Ollama 等无鉴权服务"
          }
          value={form.apiKey}
          onChange={(event) => onChange({ apiKey: event.target.value })}
        />
        {hasApiKey ? <small>当前已保存：{apiKeyMasked}</small> : null}
      </label>

      <label className="search-field">
        <span>Model（必填）</span>
        <input
          type="text"
          required
          disabled={disabled}
          placeholder="@cf/baai/bge-m3 / bge-m3 / text-embedding-3-small"
          value={form.model}
          onChange={(event) => onChange({ model: event.target.value })}
        />
      </label>

      <label className="search-field">
        <span>向量维度（Dimensions）</span>
        <input
          type="number"
          min={0}
          max={3072}
          step={1}
          disabled={disabled}
          value={form.dimensions}
          onChange={(event) => onChange({ dimensions: event.target.value })}
        />
        <small>填 0 表示自动探测（推荐用于 bge-m3 原生 1024 维）。</small>
      </label>

      <label className="search-field">
        <span>单条文本字符上限（Max Input Runes）</span>
        <input
          type="number"
          min={200}
          max={6000}
          step={50}
          disabled={disabled}
          value={form.maxInputRunes}
          onChange={(event) => onChange({ maxInputRunes: event.target.value })}
        />
        <small>范围 200–6000，默认 1400。</small>
      </label>

      <label className="search-field">
        <span>批大小（Batch Size）</span>
        <input
          type="number"
          min={1}
          max={100}
          step={1}
          disabled={disabled}
          value={form.batchSize}
          onChange={(event) => onChange({ batchSize: event.target.value })}
        />
        <small>范围 1–100，默认 32。</small>
      </label>

      <label className="search-field">
        <span>并发数（Concurrency）</span>
        <input
          type="number"
          min={1}
          max={4}
          step={1}
          disabled={disabled}
          value={form.concurrency}
          onChange={(event) => onChange({ concurrency: event.target.value })}
        />
        <small>范围 1–4，默认 2。</small>
      </label>

      <label className="search-field">
        <span>在线查询超时（Query Timeout ms）</span>
        <input
          type="number"
          min={500}
          max={15000}
          step={100}
          disabled={disabled}
          value={form.queryTimeoutMs}
          onChange={(event) => onChange({ queryTimeoutMs: event.target.value })}
        />
        <small>范围 500–15000 ms，默认 3000 ms。</small>
      </label>

      <label className="search-field">
        <span>语义最低相似度阈值（Min Similarity）</span>
        <input
          type="number"
          min={0.1}
          max={0.9}
          step={0.05}
          disabled={disabled}
          value={form.minSimilarity}
          onChange={(event) => onChange({ minSimilarity: event.target.value })}
        />
        <small>范围 0.1–0.9，bge-m3 中文推荐 0.35。</small>
      </label>
    </div>
  );
}
