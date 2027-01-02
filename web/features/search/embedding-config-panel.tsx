"use client";
import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FeedbackBanner, StatusBadge } from "@/components/ui";
import type {
  AdminSearchStatus,
  EmbeddingProviderConfigInput,
  EmbeddingTestRequest,
  EmbeddingTestResponse,
} from "./api";
import { EmbeddingConfigModal } from "./embedding-config-modal";

function configStatusBadge(status: AdminSearchStatus) {
  if (!status.configured) {
    return <StatusBadge tone="warn">待配置</StatusBadge>;
  }
  if (status.semanticAvailable) {
    return <StatusBadge tone="good">已启用 · 语义可用</StatusBadge>;
  }
  if (status.config.enabled) {
    return <StatusBadge tone="warn">已启用 · 等待向量就绪</StatusBadge>;
  }
  return <StatusBadge tone="warn">已配置 · 已停用</StatusBadge>;
}

function dimensionsSummary(status: AdminSearchStatus): { value: string; note: string } {
  const configuredDims = status.config.dimensions;
  const detectedDims = status.stats.detectedDimensions;
  if (configuredDims > 0) {
    return {
      value: `${configuredDims} 维`,
      note:
        detectedDims > 0
          ? `已探测 ${detectedDims} 维 · 已锁定`
          : "指定维度 · 已锁定",
    };
  }
  return {
    value: detectedDims > 0 ? `自动探测（${detectedDims} 维）` : "自动探测",
    note: "由服务端返回自动确定 · 已锁定",
  };
}

function ConfiguredSummaryGrid({ status }: { status: AdminSearchStatus }) {
  const { config } = status;
  const dims = dimensionsSummary(status);

  return (
    <div className="search-meta-grid">
      <div className="search-meta-item">
        <span>语义检索状态</span>
        <strong>{config.enabled ? "已启用" : "已停用"}</strong>
        <small className="search-mono">
          {status.semanticAvailable ? "混合检索与相似推荐已生效" : "当前仅使用本地词法检索"}
        </small>
      </div>
      <div className="search-meta-item">
        <span>Base URL</span>
        <strong>{config.baseUrl}</strong>
        <small className="search-mono">OpenAI 兼容 POST /embeddings</small>
      </div>
      <div className="search-meta-item">
        <span>API Key</span>
        <strong>
          {config.hasApiKey ? config.apiKeyMasked || "已安全保存" : "未设置（无鉴权）"}
        </strong>
        <small className="search-mono">
          {config.hasApiKey ? "修改配置留空可保持不变" : "适用于 Ollama 等本地端点"}
        </small>
      </div>
      <div className="search-meta-item">
        <span>Model</span>
        <strong>{config.model}</strong>
        <small className="search-mono">已锁定 · 更换需删除后重配</small>
      </div>
      <div className="search-meta-item">
        <span>向量维度（Dimensions）</span>
        <strong>{dims.value}</strong>
        <small className="search-mono">{dims.note}</small>
      </div>
      <div className="search-meta-item">
        <span>输入长度上限（Max Input Runes）</span>
        <strong>{config.maxInputRunes} 字符</strong>
        <small className="search-mono">已锁定 · 更换需删除后重配</small>
      </div>
      <div className="search-meta-item">
        <span>批大小（Batch Size）</span>
        <strong>{config.batchSize}</strong>
        <small className="search-mono">单次批量编码最大游戏数</small>
      </div>
      <div className="search-meta-item">
        <span>并发数（Concurrency）</span>
        <strong>{config.concurrency} 并发</strong>
        <small className="search-mono">后台同步最大并发请求</small>
      </div>
      <div className="search-meta-item">
        <span>在线查询超时（Query Timeout）</span>
        <strong>{config.queryTimeoutMs} ms</strong>
        <small className="search-mono">超时自动降级为词法检索</small>
      </div>
      <div className="search-meta-item">
        <span>最低相似度阈值（Min Similarity）</span>
        <strong>{config.minSimilarity}</strong>
        <small className="search-mono">低于阈值的语义候选将被过滤</small>
      </div>
    </div>
  );
}

function UnconfiguredOverviewGrid({ status }: { status: AdminSearchStatus }) {
  return (
    <div className="search-meta-grid">
      <div className="search-meta-item">
        <span>兼容协议</span>
        <strong>OpenAI POST /embeddings</strong>
        <small className="search-mono">支持 Cloudflare Workers AI / Ollama / OpenAI</small>
      </div>
      <div className="search-meta-item">
        <span>默认降级策略</span>
        <strong>本地多字段词法检索</strong>
        <small className="search-mono">未配置或故障时自动生效，无需外部依赖</small>
      </div>
      <div className="search-meta-item">
        <span>默认同步与召回参数</span>
        <strong>
          批大小 {status.config.batchSize || 32} · 并发 {status.config.concurrency || 2}
        </strong>
        <small className="search-mono">
          输入上限 {status.config.maxInputRunes || 1400} 字 · 最低相似度{" "}
          {status.config.minSimilarity || 0.38}
        </small>
      </div>
    </div>
  );
}

export function EmbeddingConfigPanel({
  status,
  testResult,
  saveError,
  busyAction,
  onClearTestResult,
  onTest,
  onSave,
  onDelete,
}: {
  status: AdminSearchStatus;
  testResult: EmbeddingTestResponse | null;
  saveError: string;
  busyAction: string;
  onClearTestResult: () => void;
  onTest: (body: EmbeddingTestRequest) => Promise<boolean>;
  onSave: (body: EmbeddingProviderConfigInput) => Promise<boolean>;
  onDelete: () => Promise<boolean>;
}) {
  const [modalOpen, setModalOpen] = useState(false);
  const [modalKey, setModalKey] = useState(0);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const disabled = busyAction !== "";
  const deleting = busyAction === "delete";

  function openModal() {
    onClearTestResult();
    setModalKey((value) => value + 1);
    setModalOpen(true);
  }

  function closeModal() {
    onClearTestResult();
    setModalOpen(false);
  }

  async function handleConfirmDelete() {
    const ok = await onDelete();
    if (ok) {
      setConfirmDeleteOpen(false);
    }
  }

  return (
    <section className="panel" aria-label="Embedding 接口配置">
      <div className="panel-head">
        <div>
          <div className="search-admin-head-row">
            <h2>Embedding 接口配置</h2>
            {configStatusBadge(status)}
          </div>
          <p>
            {status.configured
              ? "模型、向量维度与输入长度已锁定；修改配置仅调整连接、鉴权与推理参数，如需更换模型请先删除配置后重新配置。"
              : "使用统一 OpenAI 兼容协议（POST /embeddings），支持 Cloudflare Workers AI、Ollama 本地与 OpenAI 等服务端。"}
          </p>
        </div>

        <div className="search-actions-row">
          {status.configured ? (
            <>
              <button
                type="button"
                className="button secondary"
                disabled={disabled}
                onClick={openModal}
              >
                修改配置
              </button>
              <button
                type="button"
                className="button danger"
                disabled={disabled}
                onClick={() => setConfirmDeleteOpen(true)}
              >
                {deleting ? "删除中…" : "删除配置"}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="button"
              disabled={disabled}
              onClick={openModal}
            >
              配置接口
            </button>
          )}
        </div>
      </div>

      <div className="panel-body search-admin-stack">
        {status.configured ? (
          <ConfiguredSummaryGrid status={status} />
        ) : (
          <>
            <FeedbackBanner tone="info">
              尚未配置 Embedding 接口。点击右上角「配置接口」填写参数并测试连通，保存后即可在「数据管理」中同步游戏向量并验证召回效果。
            </FeedbackBanner>
            <UnconfiguredOverviewGrid status={status} />
          </>
        )}
      </div>

      <EmbeddingConfigModal
        key={modalKey}
        open={modalOpen}
        configured={status.configured}
        config={status.config}
        testResult={testResult}
        saveError={saveError}
        busyAction={busyAction}
        onClose={closeModal}
        onTest={onTest}
        onSave={onSave}
      />

      <ConfirmDialog
        open={confirmDeleteOpen}
        tone="danger"
        busy={deleting}
        title="删除 Embedding 接口配置"
        description="删除后将立即停用语义检索与后台向量同步；如需更换模型、向量维度或输入长度，删除后可重新配置接口。"
        confirmLabel="确认删除配置"
        onCancel={() => setConfirmDeleteOpen(false)}
        onConfirm={() => void handleConfirmDelete()}
      >
        <ul>
          <li>删除当前接口配置后，游戏库检索与相似推荐将自动回退为本地词法与元数据模式。</li>
          <li>重新配置不同模型、维度或输入长度后，后台同步会根据新参数重新计算向量索引。</li>
        </ul>
      </ConfirmDialog>
    </section>
  );
}
