"use client";
import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FeedbackBanner } from "@/components/ui";
import type {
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
  maxInputRunes: number;
  batchSize: number;
  minSimilarity: number;
};

const PRESETS: Preset[] = [
  {
    label: "Cloudflare Workers AI (@cf/baai/bge-m3)",
    baseUrl: "https://api.cloudflare.com/client/v4/accounts/<account_id>/ai/v1",
    model: "@cf/baai/bge-m3",
    dimensions: 0,
    maxInputRunes: 2400,
    batchSize: 32,
    minSimilarity: 0.38,
  },
  {
    label: "Ollama 本地 (bge-m3)",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "bge-m3",
    dimensions: 0,
    maxInputRunes: 2400,
    batchSize: 32,
    minSimilarity: 0.38,
  },
  {
    label: "OpenAI (text-embedding-3-small)",
    baseUrl: "https://api.openai.com/v1",
    model: "text-embedding-3-small",
    dimensions: 1536,
    maxInputRunes: 1400,
    batchSize: 32,
    minSimilarity: 0.38,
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

function initialForm(config: EmbeddingConfigView, isEditMode: boolean): FormState {
  return {
    enabled: isEditMode ? config.enabled : true,
    baseUrl: config.baseUrl,
    apiKey: "",
    model: config.model,
    dimensions: String(config.dimensions ?? 0),
    maxInputRunes: String(config.maxInputRunes || 1400),
    batchSize: String(config.batchSize || 32),
    concurrency: String(config.concurrency || 2),
    queryTimeoutMs: String(config.queryTimeoutMs || 3000),
    minSimilarity: String(config.minSimilarity || 0.38),
  };
}

function parseIntStrict(value: string): number {
  const trimmed = value.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    return Number.NaN;
  }
  return Number.parseInt(trimmed, 10);
}

function parseFloatStrict(value: string): number {
  const trimmed = value.trim();
  if (trimmed === "") {
    return Number.NaN;
  }
  return Number(trimmed);
}

function isValidDimensions(value: number): boolean {
  return Number.isInteger(value) && (value === 0 || (value >= 128 && value <= 3072));
}

function inIntRange(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

function validateForm(form: FormState, config: EmbeddingConfigView, isEditMode: boolean) {
  const baseUrl = form.baseUrl.trim();
  const model = isEditMode ? config.model.trim() : form.model.trim();
  const dimensions = isEditMode ? config.dimensions : parseIntStrict(form.dimensions);
  const maxInputRunes = isEditMode ? config.maxInputRunes : parseIntStrict(form.maxInputRunes);
  const batchSize = parseIntStrict(form.batchSize);
  const concurrency = parseIntStrict(form.concurrency);
  const queryTimeoutMs = parseIntStrict(form.queryTimeoutMs);
  const minSimilarity = parseFloatStrict(form.minSimilarity);

  const canTest =
    baseUrl !== "" &&
    model !== "" &&
    isValidDimensions(dimensions) &&
    inIntRange(queryTimeoutMs, 500, 15000);

  const canSave =
    canTest &&
    inIntRange(maxInputRunes, 200, 6000) &&
    inIntRange(batchSize, 1, 100) &&
    inIntRange(concurrency, 1, 4) &&
    Number.isFinite(minSimilarity) &&
    minSimilarity >= 0.1 &&
    minSimilarity <= 0.9;

  return {
    canTest,
    canSave,
    values: {
      baseUrl,
      model,
      dimensions,
      maxInputRunes,
      batchSize,
      concurrency,
      queryTimeoutMs,
      minSimilarity,
    },
  };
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

export function EmbeddingConfigModal({
  open,
  configured,
  config,
  testResult,
  saveError,
  busyAction,
  onClose,
  onTest,
  onSave,
}: {
  open: boolean;
  configured: boolean;
  config: EmbeddingConfigView;
  testResult: EmbeddingTestResponse | null;
  saveError: string;
  busyAction: string;
  onClose: () => void;
  onTest: (body: EmbeddingTestRequest) => Promise<boolean>;
  onSave: (body: EmbeddingProviderConfigInput) => Promise<boolean>;
}) {
  const [form, setForm] = useState<FormState>(() => initialForm(config, configured));
  const isEditMode = configured;
  const testing = busyAction === "test";
  const saving = busyAction === "save";
  const locked = testing || saving;

  const { canTest, canSave, values } = validateForm(form, config, isEditMode);

  function patchForm(patch: Partial<FormState>) {
    setForm((current) => ({ ...current, ...patch }));
  }

  function applyPreset(preset: Preset) {
    patchForm({
      baseUrl: preset.baseUrl,
      model: preset.model,
      dimensions: String(preset.dimensions),
      maxInputRunes: String(preset.maxInputRunes),
      batchSize: String(preset.batchSize),
      minSimilarity: String(preset.minSimilarity),
    });
  }

  function buildTestPayload(): EmbeddingTestRequest {
    const payload: EmbeddingTestRequest = {
      baseUrl: values.baseUrl,
      model: values.model,
      dimensions: values.dimensions,
      queryTimeoutMs: values.queryTimeoutMs,
    };
    const apiKeyTrimmed = form.apiKey.trim();
    if (apiKeyTrimmed) {
      payload.apiKey = apiKeyTrimmed;
    }
    return payload;
  }

  function buildSavePayload(): EmbeddingProviderConfigInput {
    const payload: EmbeddingProviderConfigInput = {
      enabled: form.enabled,
      baseUrl: values.baseUrl,
      model: values.model,
      dimensions: values.dimensions,
      maxInputRunes: values.maxInputRunes,
      batchSize: values.batchSize,
      concurrency: values.concurrency,
      queryTimeoutMs: values.queryTimeoutMs,
      minSimilarity: values.minSimilarity,
    };
    const apiKeyTrimmed = form.apiKey.trim();
    if (apiKeyTrimmed) {
      payload.apiKey = apiKeyTrimmed;
    }
    return payload;
  }

  async function handleSave() {
    if (!canSave) {
      return;
    }
    const ok = await onSave(buildSavePayload());
    if (ok) {
      onClose();
    }
  }

  return (
    <ConfirmDialog
      open={open}
      role="dialog"
      dialogClassName="search-config-dialog"
      title={isEditMode ? "修改 Embedding 接口配置" : "配置 Embedding 接口"}
      description={
        isEditMode
          ? "仅可调整启用状态、连接地址、API Key 与运行参数，保存后立即热生效。"
          : "填写 OpenAI 兼容 Embedding 接口参数（支持 Cloudflare Workers AI、Ollama、OpenAI 等），可先测试连接再保存。"
      }
      leadingLabel="测试连接"
      leadingBusyLabel="测试中…"
      leadingBusy={testing}
      leadingDisabled={!canTest}
      busy={saving}
      confirmLabel="保存配置"
      confirmDisabled={!canSave}
      onLeading={() => void onTest(buildTestPayload())}
      onCancel={onClose}
      onConfirm={() => void handleSave()}
    >
      <div className="search-admin-stack">
        {isEditMode ? (
          <FeedbackBanner tone="info">
            模型、向量维度与输入长度变更会影响全量向量，如需调整请先删除配置后重新配置。
          </FeedbackBanner>
        ) : (
          <div className="search-admin-presets">
            <span className="search-admin-presets-label">快速预设：</span>
            {PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className="search-preset-chip"
                disabled={locked}
                onClick={() => applyPreset(preset)}
              >
                {preset.label}
              </button>
            ))}
          </div>
        )}

        <EmbeddingModalFields
          form={form}
          config={config}
          isEditMode={isEditMode}
          locked={locked}
          onChange={patchForm}
        />

        <label className="search-checkbox-row">
          <input
            type="checkbox"
            checked={form.enabled}
            disabled={locked}
            onChange={(event) => patchForm({ enabled: event.target.checked })}
          />
          <span>启用 AI 语义检索（允许游戏库与收藏页使用混合检索与详情页语义相似推荐）</span>
        </label>

        {saveError ? <FeedbackBanner tone="bad">{saveError}</FeedbackBanner> : null}
        <TestResultBanner result={testResult} />
      </div>
    </ConfirmDialog>
  );
}

function ImmutableEmbeddingFields({
  form,
  config,
  isEditMode,
  locked,
  onChange,
}: {
  form: FormState;
  config: EmbeddingConfigView;
  isEditMode: boolean;
  locked: boolean;
  onChange: (patch: Partial<FormState>) => void;
}) {
  const immutable = locked || isEditMode;
  const lockedClass = isEditMode ? "search-field is-locked" : "search-field";
  const modelValue = isEditMode ? config.model : form.model;
  const dimsValue = isEditMode ? String(config.dimensions ?? 0) : form.dimensions;
  const runesValue = isEditMode ? String(config.maxInputRunes || 1400) : form.maxInputRunes;

  return (
    <>
      <label className={lockedClass}>
        <span>Model（必填）</span>
        <input
          type="text"
          required
          disabled={immutable}
          readOnly={isEditMode}
          placeholder="@cf/baai/bge-m3 / bge-m3 / text-embedding-3-small"
          value={modelValue}
          onChange={(event) => onChange({ model: event.target.value })}
        />
        {isEditMode ? <small>已锁定，不可直接修改。</small> : null}
      </label>

      <label className={lockedClass}>
        <span>向量维度（Dimensions）</span>
        <input
          type="number"
          min={0}
          max={3072}
          step={1}
          disabled={immutable}
          readOnly={isEditMode}
          value={dimsValue}
          onChange={(event) => onChange({ dimensions: event.target.value })}
        />
        <small>
          {isEditMode
            ? "已锁定，不可直接修改。"
            : "填 0 表示自动探测（推荐用于 bge-m3 原生 1024 维），或指定 128–3072。"}
        </small>
      </label>

      <label className={lockedClass}>
        <span>单条文本字符上限（Max Input Runes）</span>
        <input
          type="number"
          min={200}
          max={6000}
          step={50}
          disabled={immutable}
          readOnly={isEditMode}
          value={runesValue}
          onChange={(event) => onChange({ maxInputRunes: event.target.value })}
        />
        <small>{isEditMode ? "已锁定，不可直接修改。" : "范围 200–6000，默认 1400。"}</small>
      </label>
    </>
  );
}

function EmbeddingModalFields({
  form,
  config,
  isEditMode,
  locked,
  onChange,
}: {
  form: FormState;
  config: EmbeddingConfigView;
  isEditMode: boolean;
  locked: boolean;
  onChange: (patch: Partial<FormState>) => void;
}) {
  const apiKeyPlaceholder = config.hasApiKey
    ? `已保存（${config.apiKeyMasked || "***"}），留空保持不变`
    : "留空适用于 Ollama 等无鉴权服务";

  return (
    <div className="search-form-grid">
      <label className="search-field is-wide">
        <span>Base URL（必填）</span>
        <input
          type="text"
          required
          disabled={locked}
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
          disabled={locked}
          placeholder={apiKeyPlaceholder}
          value={form.apiKey}
          onChange={(event) => onChange({ apiKey: event.target.value })}
        />
        {config.hasApiKey ? <small>当前已保存：{config.apiKeyMasked}</small> : null}
      </label>

      <ImmutableEmbeddingFields
        form={form}
        config={config}
        isEditMode={isEditMode}
        locked={locked}
        onChange={onChange}
      />

      <label className="search-field">
        <span>批大小（Batch Size）</span>
        <input
          type="number"
          min={1}
          max={100}
          step={1}
          disabled={locked}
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
          disabled={locked}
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
          disabled={locked}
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
          disabled={locked}
          value={form.minSimilarity}
          onChange={(event) => onChange({ minSimilarity: event.target.value })}
        />
        <small>范围 0.1–0.9，bge-m3 中文推荐 0.38。</small>
      </label>
    </div>
  );
}
