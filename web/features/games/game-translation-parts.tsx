"use client";

import { useState, type FormEvent } from "react";
import { BrowserTime } from "@/components/browser-time";
import type { Schema } from "@/lib/api/types";
import { formatBytes } from "@/lib/format-bytes";
import { FormField } from "./form-field";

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
        <h3>上传译文 JSON</h3>
        <p>支持 retrom-translate 构建的成品 JSON、ParaTranz JSON 数组、MTool 扁平词典（ManualTransFile.json）及 .json.gz（最大 64 MiB）。</p>
      </div>
      <div className="translation-upload-fields">
        <FormField label="译本名称">
          {(labelId) => (
            <input
              aria-labelledby={labelId}
              maxLength={80}
              placeholder="例如：简中译本 v1"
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
          {busy ? "正在校验上传…" : "上传并挂载译文"}
        </button>
      </div>
    </form>
  );
}

export function TranslationValidationBox({ report }: { report: Schema<"TranslationValidationReport"> }) {
  const modeLabel = report.inputMode === "flat-kv" ? "扁平键值词典" : "标准译文包";
  return (
    <div className="translation-validation-report" role="status" aria-live="polite">
      <div className="translation-validation-summary">
        <strong>最近上传校验结果（{modeLabel}）</strong>
        <span>
          已译 {report.translatedEntries} / {report.totalEntries}
          {report.autoFixedEntries > 0 ? ` · 自动修复 ${report.autoFixedEntries}` : ""}
          {report.totalSpeakers > 0 ? ` · 角色 ${report.translatedSpeakers} / ${report.totalSpeakers}` : ""}
          {report.warningCount > 0 ? ` · 安全回退 ${report.warningCount} 条` : " · 无异常"}
        </span>
      </div>
      {report.warnings.length > 0 ? (
        <details>
          <summary>查看 {report.warnings.length} 条回退提示</summary>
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
    return <p className="translation-empty">暂无已挂载译本。可使用 retrom-translate 导出给 GalTransl / ParaTranz / MTool 翻译并构建后上传。</p>;
  }
  return (
    <ul className="translation-items">
      {items.map((item) => {
        const coverage = item.totalEntries > 0 ? Math.floor((item.translatedEntries * 100) / item.totalEntries) : 0;
        return (
          <li key={item.id} className={item.enabled ? "is-active" : undefined}>
            <div className="translation-item-meta">
              <div className="translation-item-title">
                <strong>{item.name}</strong>
                <span className="status neutral">{item.language}</span>
                {item.enabled ? <span className="status good">当前全站生效</span> : null}
                {item.warningCount > 0 ? <span className="status warn">回退 {item.warningCount}</span> : null}
              </div>
              <p>
                对话 {item.translatedEntries} / {item.totalEntries}（{coverage}%）
                {item.totalSpeakers > 0 ? ` · 角色 ${item.translatedSpeakers} / ${item.totalSpeakers}` : ""}
                {" · "}{formatBytes(item.sizeBytes)}
                {" · "}更新于 <BrowserTime value={item.updatedAtMs} />
              </p>
            </div>
            <div className="translation-inline-actions">
              {item.enabled ? (
                <button type="button" className="button secondary" disabled={busy} onClick={() => onToggleActive(null)}>
                  停用
                </button>
              ) : (
                <button type="button" className="button secondary" disabled={busy} onClick={() => onToggleActive(item.id)}>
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
              <button type="button" className="button danger" disabled={busy} onClick={() => onRequestDelete(item)}>
                删除
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
