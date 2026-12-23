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
  const baseHref = `/api/v1/admin/games/${gameId}/translations/source?coreId=${encodeURIComponent(coreId)}`;
  const tokenizedHref = `${baseHref}&mode=tokenized`;
  return (
    <div className="translation-source-bar">
      <div className="translation-source-copy">
        <h3>1. 提取并导出原文模板</h3>
        {source ? (
          <p>
            已提取 {source.fileCount} 个文本文件 · {source.entryCount} 条有效对话/选项（已过滤纯符号噪音） ·{" "}
            {source.speakerCount} 位角色 · {formatBytes(source.sizeBytes)} · 更新于 <BrowserTime value={source.updatedAtMs} />
          </p>
        ) : (
          <p>尚未提取原文对话。点击提取后将自动过滤纯符号/省略号噪音，生成开放 JSON 模板；推荐使用 AI 保护模板（⟦T1⟧）降低排版标签损坏率。</p>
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
          <>
            <a className="button" href={tokenizedHref} download>
              导出 AI 保护模板（⟦T1⟧）
            </a>
            <a className="button secondary" href={baseHref} download>
              导出原文 JSON
            </a>
          </>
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
        <p>支持标准模板、⟦T1⟧ 保护模板、.json.gz 压缩包或扁平键值 JSON（最大 64 MiB）。平台会自动还原 ⟦T1⟧ 并修复全角占位符等常见笔误，仅对严重损坏条目安全回退原文。</p>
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
        <strong>最近校验结果（{modeLabel}）</strong>
        <span>
          对话已译 {report.translatedEntries} / {report.totalEntries}
          {report.untranslatedEntries > 0 ? ` · 未译 ${report.untranslatedEntries}` : ""}
          {report.autoFixedEntries > 0 ? ` · 自动修复 ${report.autoFixedEntries}` : ""}
          {" · "}角色已译 {report.translatedSpeakers} / {report.totalSpeakers}
          {report.unmatchedEntries > 0 ? ` · 未匹配 ${report.unmatchedEntries}` : ""}
          {report.hashMismatches > 0 ? ` · 原文变更 ${report.hashMismatches}` : ""}
          {report.warningCount > 0 ? ` · 异常拦截 ${report.warningCount} 条` : " · 无异常拦截"}
        </span>
      </div>
      {report.warnings.length > 0 ? (
        <details>
          <summary>查看前 {report.warnings.length} 条拦截详情（可在下方译本卡片一键导出差量包或在线修复）</summary>
          <ul>
            {report.warnings.map((warning, index) => (
              <li key={`${warning.code}-${warning.file}-${warning.id}-${index}`}>
                <strong>{warning.file}{warning.id ? `#${warning.id}` : ""}</strong>
                <span>{warning.message}</span>
                {warning.original ? <code>原文：{warning.original}</code> : null}
                {warning.rejectedTranslation ? <code>原译文：{warning.rejectedTranslation}</code> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function TranslationItemWorkflow({
  gameId,
  item,
  busy,
  issuesOpen,
  onPatchUpload,
  onToggleIssues,
}: {
  gameId: string;
  item: Schema<"GameTranslation">;
  busy: boolean;
  issuesOpen: boolean;
  onPatchUpload: (item: Schema<"GameTranslation">, file: File) => void;
  onToggleIssues: (translationId: string) => void;
}) {
  const [patchInputKey, setPatchInputKey] = useState(0);
  if (item.stale) {
    return null;
  }
  const hasPending = item.untranslatedEntries > 0 || item.issueCount > 0;
  const deltaPendingHref = `/api/v1/admin/games/${gameId}/translations/${item.id}/delta?scope=pending&mode=tokenized`;
  const deltaIssuesHref = `/api/v1/admin/games/${gameId}/translations/${item.id}/delta?scope=issues&mode=tokenized`;

  return (
    <div className="translation-item-workflow">
      {hasPending ? (
        <a className="button secondary" href={deltaPendingHref} download>
          导出待修补包（⟦T1⟧）
        </a>
      ) : null}
      {item.issueCount > 0 && item.untranslatedEntries > 0 ? (
        <a className="button secondary" href={deltaIssuesHref} download>
          仅导出异常条目
        </a>
      ) : null}
      <label className="button secondary translation-patch-trigger">
        <span>增量合入补丁</span>
        <input
          key={patchInputKey}
          type="file"
          aria-label={`为 ${item.name} 增量合入补丁`}
          accept=".json,.gz,.json.gz,application/json,application/gzip"
          hidden
          disabled={busy}
          onChange={(event) => {
            const chosen = event.target.files?.[0];
            if (chosen) {
              onPatchUpload(item, chosen);
              setPatchInputKey((prev) => prev + 1);
            }
          }}
        />
      </label>
      {item.issueCount > 0 ? (
        <button
          type="button"
          className={issuesOpen ? "button" : "button secondary"}
          disabled={busy}
          onClick={() => onToggleIssues(item.id)}
        >
          {issuesOpen ? "收起异常修复" : `在线修复异常 (${item.issueCount})`}
        </button>
      ) : null}
    </div>
  );
}

function TranslationItemRow({
  gameId,
  item,
  busy,
  issuesOpen,
  onToggleActive,
  onRequestDelete,
  onPatchUpload,
  onToggleIssues,
}: {
  gameId: string;
  item: Schema<"GameTranslation">;
  busy: boolean;
  issuesOpen: boolean;
  onToggleActive: (translationId: string | null) => void;
  onRequestDelete: (item: Schema<"GameTranslation">) => void;
  onPatchUpload: (item: Schema<"GameTranslation">, file: File) => void;
  onToggleIssues: (translationId: string) => void;
}) {
  const coverage = item.totalEntries > 0 ? Math.floor((item.translatedEntries * 100) / item.totalEntries) : 0;

  return (
    <li className={item.enabled ? "is-active" : undefined}>
      <div className="translation-item-main">
        <div className="translation-item-meta">
          <div className="translation-item-title">
            <strong>{item.name}</strong>
            <span className="status neutral">{item.language}</span>
            {item.enabled ? <span className="status good">当前全站生效</span> : null}
            {item.stale ? <span className="status warn">游戏内容已变更</span> : null}
            {item.autoFixedEntries > 0 ? <span className="status neutral">自动修复 {item.autoFixedEntries}</span> : null}
            {item.issueCount > 0 ? <span className="status warn">异常拦截 {item.issueCount}</span> : null}
          </div>
          <p>
            对话 {item.translatedEntries} / {item.totalEntries}（{coverage}%）
            {item.untranslatedEntries > 0 ? ` · 未译 ${item.untranslatedEntries}` : ""}
            {" · "}角色 {item.translatedSpeakers} / {item.totalSpeakers}
            {" · "}{formatBytes(item.sizeBytes)}
            {" · "}v{item.version}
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
            下载完整包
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
      </div>
      <TranslationItemWorkflow
        gameId={gameId}
        item={item}
        busy={busy}
        issuesOpen={issuesOpen}
        onPatchUpload={onPatchUpload}
        onToggleIssues={onToggleIssues}
      />
    </li>
  );
}

export function TranslationItemsList({
  gameId,
  items,
  busy,
  openIssuesId,
  onToggleActive,
  onRequestDelete,
  onPatchUpload,
  onToggleIssues,
}: {
  gameId: string;
  items: Schema<"GameTranslation">[];
  busy: boolean;
  openIssuesId: string | null;
  onToggleActive: (translationId: string | null) => void;
  onRequestDelete: (item: Schema<"GameTranslation">) => void;
  onPatchUpload: (item: Schema<"GameTranslation">, file: File) => void;
  onToggleIssues: (translationId: string) => void;
}) {
  if (items.length === 0) {
    return <p className="translation-empty">暂无已上传译本。完成外部或 AI 翻译后，可在此上传并一键全站启用。</p>;
  }
  return (
    <ul className="translation-items">
      {items.map((item) => (
        <TranslationItemRow
          key={item.id}
          gameId={gameId}
          item={item}
          busy={busy}
          issuesOpen={openIssuesId === item.id}
          onToggleActive={onToggleActive}
          onRequestDelete={onRequestDelete}
          onPatchUpload={onPatchUpload}
          onToggleIssues={onToggleIssues}
        />
      ))}
    </ul>
  );
}
