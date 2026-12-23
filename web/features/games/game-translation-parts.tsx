"use client";

import { useState, type FormEvent } from "react";
import { BrowserTime } from "@/components/browser-time";
import type { Schema } from "@/lib/api/types";
import { formatBytes } from "@/lib/format-bytes";
import { FormField } from "./form-field";

export function TranslationSourceSection({
  gameId,
  coreId,
  source,
  busy,
  onExtract,
}: {
  gameId: string;
  coreId: string;
  source: Schema<"TranslationSource"> | null;
  busy: boolean;
  onExtract: (force: boolean) => void;
}) {
  const downloadHref = `/api/v1/admin/games/${gameId}/translations/source?coreId=${encodeURIComponent(coreId)}`;
  return (
    <div className="translation-source-bar">
      <div className="translation-source-copy">
        <h3>1. 提取并导出原文模板</h3>
        {source ? (
          <p>
            已提取 {source.fileCount} 个文本文件 · {source.entryCount} 条对话/选项 · {source.speakerCount} 位角色 ·{" "}
            {formatBytes(source.sizeBytes)} · 更新于 <BrowserTime value={source.updatedAtMs} />
          </p>
        ) : (
          <p>尚未提取原文对话。点击提取后将生成开放的 retrom-vn-translation-v1 JSON 模板，可交给任意 AI 或翻译工具处理。</p>
        )}
      </div>
      <div className="translation-inline-actions">
        <button
          type="button"
          className={source ? "button secondary" : "button"}
          disabled={busy}
          onClick={() => onExtract(Boolean(source))}
        >
          {busy ? "提取中…" : source ? "重新提取" : "提取对话"}
        </button>
        {source ? (
          <a className="button secondary" href={downloadHref} download>
            导出原文 JSON
          </a>
        ) : null}
      </div>
    </div>
  );
}

export function TranslationUploadForm({
  busy,
  onUpload,
}: {
  busy: boolean;
  onUpload: (input: { name: string; language: string; activate: boolean; file: File }) => Promise<boolean>;
}) {
  const [name, setName] = useState("");
  const [language, setLanguage] = useState("zh-Hans");
  const [activate, setActivate] = useState(true);
  const [file, setFile] = useState<File | null>(null);
  const [fileInputKey, setFileInputKey] = useState(0);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || !name.trim()) {
      return;
    }
    const ok = await onUpload({ name: name.trim(), language: language.trim() || "zh-Hans", activate, file });
    if (ok) {
      setName("");
      setFile(null);
      setFileInputKey((prev) => prev + 1);
    }
  }

  return (
    <form className="translation-upload-form" onSubmit={(event) => void handleSubmit(event)}>
      <div className="translation-section-head">
        <h3>2. 导入译文包</h3>
        <p>支持导出的 retrom-vn-translation-v1 JSON、.json.gz 压缩包，或扁平原文-译文键值 JSON 词典（最大 64 MiB）。</p>
      </div>
      <div className="translation-upload-fields">
        <FormField label="译本名称">
          {(labelId) => (
            <input
              aria-labelledby={labelId}
              maxLength={80}
              placeholder="例如：简中 AI 译本 v1"
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={busy}
              required
            />
          )}
        </FormField>
        <FormField label="语言标签">
          {(labelId) => (
            <input
              aria-labelledby={labelId}
              maxLength={32}
              placeholder="zh-Hans"
              value={language}
              onChange={(event) => setLanguage(event.target.value)}
              disabled={busy}
            />
          )}
        </FormField>
        <FormField label="翻译 JSON 文件">
          {(labelId) => (
            <label className="button secondary translation-file-trigger">
              <span className="translation-file-name">
                {file ? `${file.name} (${formatBytes(file.size)})` : "选择 JSON / .json.gz 文件"}
              </span>
              <input
                key={fileInputKey}
                aria-labelledby={labelId}
                type="file"
                accept=".json,.gz,.json.gz,application/json,application/gzip"
                hidden
                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                disabled={busy}
              />
            </label>
          )}
        </FormField>
      </div>
      <div className="translation-upload-footer">
        <label className="translation-checkbox">
          <input
            type="checkbox"
            checked={activate}
            onChange={(event) => setActivate(event.target.checked)}
            disabled={busy}
          />
          <span>上传后立即全站生效</span>
        </label>
        <button type="submit" className="button" disabled={busy || !file || !name.trim()}>
          {busy ? "正在校验上传…" : "上传并校验译文"}
        </button>
      </div>
    </form>
  );
}

export function TranslationValidationBox({ report }: { report: Schema<"TranslationValidationReport"> }) {
  const modeLabel = report.inputMode === "flat-kv" ? "扁平键值词典" : "标准结构化 JSON";
  return (
    <div className="translation-validation-report" role="status" aria-live="polite">
      <div className="translation-validation-summary">
        <strong>最近上传校验结果（{modeLabel}）</strong>
        <span>
          对话已译 {report.translatedEntries} / {report.totalEntries}
          {" · "}角色已译 {report.translatedSpeakers} / {report.totalSpeakers}
          {report.unmatchedEntries > 0 ? ` · 未匹配 ${report.unmatchedEntries}` : ""}
          {report.hashMismatches > 0 ? ` · 原文变更 ${report.hashMismatches}` : ""}
          {report.warningCount > 0 ? ` · 提示 ${report.warningCount} 条` : " · 无格式告警"}
        </span>
      </div>
      {report.warnings.length > 0 ? (
        <details>
          <summary>查看 {report.warnings.length} 条校验提示</summary>
          <ul>
            {report.warnings.map((warning, index) => (
              <li key={`${warning.code}-${warning.file}-${warning.id}-${index}`}>
                <strong>{warning.file}{warning.id ? `#${warning.id}` : ""}</strong>
                <span>{warning.message}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

export function TranslationItemsList({
  gameId,
  items,
  busy,
  onToggleActive,
  onRequestDelete,
}: {
  gameId: string;
  items: Schema<"GameTranslation">[];
  busy: boolean;
  onToggleActive: (translationId: string | null) => void;
  onRequestDelete: (item: Schema<"GameTranslation">) => void;
}) {
  if (items.length === 0) {
    return <p className="translation-empty">暂无已上传译本。完成外部或 AI 翻译后，可在此上传并一键全站启用。</p>;
  }
  return (
    <ul className="translation-items">
      {items.map((item) => (
        <li key={item.id} className={item.enabled ? "is-active" : undefined}>
          <div className="translation-item-meta">
            <div className="translation-item-title">
              <strong>{item.name}</strong>
              <span className="status neutral">{item.language}</span>
              {item.enabled ? <span className="status good">当前全站生效</span> : null}
              {item.stale ? <span className="status warn">游戏内容已变更</span> : null}
            </div>
            <p>
              对话 {item.translatedEntries} / {item.totalEntries}
              {" · "}角色 {item.translatedSpeakers} / {item.totalSpeakers}
              {" · "}{formatBytes(item.sizeBytes)}
              {item.warningCount > 0 ? ` · ${item.warningCount} 条提示` : ""}
              {" · "}更新于 <BrowserTime value={item.updatedAtMs} />
            </p>
          </div>
          <div className="translation-inline-actions">
            {item.enabled ? (
              <button type="button" className="button secondary" disabled={busy} onClick={() => onToggleActive(null)}>
                停用
              </button>
            ) : (
              <button
                type="button"
                className="button secondary"
                disabled={busy || item.stale}
                title={item.stale ? "当前游戏内容已变更，请重新提取原文并上传匹配译本。" : undefined}
                onClick={() => onToggleActive(item.id)}
              >
                设为全站生效
              </button>
            )}
            <a
              className="button secondary"
              href={`/api/v1/admin/games/${gameId}/translations/${item.id}/download`}
              download
            >
              下载
            </a>
            <button
              type="button"
              className="button danger"
              disabled={busy}
              onClick={() => onRequestDelete(item)}
            >
              删除
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}
