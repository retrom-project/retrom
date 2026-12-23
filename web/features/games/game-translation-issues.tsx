"use client";

import { useEffect, useState } from "react";
import { useToast } from "@/components/toast-provider";
import { api, result } from "@/lib/api/client";
import type { Schema } from "@/lib/api/types";

const ISSUES_PAGE_SIZE = 10;

function issueKey(issue: Pick<Schema<"TranslationIssue">, "file" | "id">): string {
  return `${issue.file}\0${issue.id}`;
}

function issueCodeLabel(code: string): string {
  switch (code) {
    case "FORMAT_MISMATCH_FALLBACK":
    case "PLACEHOLDER_MISMATCH":
      return "占位符异常";
    case "TAG_MISMATCH_FALLBACK":
    case "TAG_MISMATCH":
      return "排版标签缺失";
    case "HASH_MISMATCH":
      return "原文已变更";
    default:
      return code;
  }
}

function protectedChips(issue: Schema<"TranslationIssue">): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const tag of issue.tags ?? []) {
    if (!seen.has(tag)) {
      seen.add(tag);
      list.push(tag);
    }
  }
  const printfMatches = issue.original.match(/%(?:[0-9]+\$)?[-+# 0']*(?:\d+|\*)?(?:\.(?:\d+|\*))?(?:hh|h|ll|l|z|t|j|I64|I32)?[diuoxXfFeEgGaAcspn%]/g) ?? [];
  for (const token of printfMatches) {
    if (token !== "%%" && !seen.has(token)) {
      seen.add(token);
      list.push(token);
    }
  }
  return list;
}

function TranslationIssueCard({
  issue,
  value,
  disabled,
  onChange,
  onAppendTag,
  onSave,
  onDismiss,
}: {
  issue: Schema<"TranslationIssue">;
  value: string;
  disabled: boolean;
  onChange: (next: string) => void;
  onAppendTag: (tag: string) => void;
  onSave: () => void;
  onDismiss: () => void;
}) {
  const key = issueKey(issue);
  const chips = protectedChips(issue);
  return (
    <li className="translation-issue-card">
      <div className="translation-issue-meta">
        <strong>{issue.file}#{issue.id}</strong>
        {issue.speaker ? <span className="status neutral">{issue.speaker}</span> : null}
        <span className="status warn">{issueCodeLabel(issue.code)}</span>
        <span className="translation-issue-reason">{issue.message}</span>
      </div>
      <div className="translation-issue-original">
        <span>原文</span>
        <code>{issue.original}</code>
      </div>
      {chips.length > 0 ? (
        <div className="translation-issue-tags">
          <span>点击插入保护标签：</span>
          {chips.map((tag, index) => (
            <button
              key={`${key}-tag-${index}`}
              type="button"
              className="translation-tag-chip"
              disabled={disabled}
              onClick={() => onAppendTag(tag)}
            >
              + {tag}
            </button>
          ))}
        </div>
      ) : null}
      <textarea
        className="translation-issue-input"
        rows={2}
        aria-label={`修复译文 ${issue.file}#${issue.id}`}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
      <div className="translation-issue-actions">
        <button type="button" className="button" disabled={disabled || !value.trim()} onClick={onSave}>
          保存修复
        </button>
        <button type="button" className="button secondary" disabled={disabled} onClick={onDismiss}>
          忽略保留原文
        </button>
      </div>
    </li>
  );
}

function buildDraftMap(items: Schema<"TranslationIssue">[]): Record<string, string> {
  const next: Record<string, string> = {};
  for (const item of items) {
    next[issueKey(item)] = item.rejectedTranslation;
  }
  return next;
}

function collectModifiedEdits(
  items: Schema<"TranslationIssue">[],
  drafts: Record<string, string>,
  dirtyKeys: Record<string, boolean>,
): Schema<"TranslationInlineEdit">[] {
  return items
    .filter((item) => dirtyKeys[issueKey(item)] && (drafts[issueKey(item)] ?? "").trim().length > 0)
    .map((item) => ({ file: item.file, id: item.id, translation: drafts[issueKey(item)] ?? "" }));
}

function TranslationIssuesPagination({
  page,
  totalPages,
  disabled,
  onChangePage,
}: {
  page: number;
  totalPages: number;
  disabled: boolean;
  onChangePage: (next: number) => void;
}) {
  if (totalPages <= 1) {
    return null;
  }
  return (
    <div className="translation-issues-pagination">
      <button
        type="button"
        className="button secondary"
        disabled={disabled || page <= 1}
        onClick={() => onChangePage(Math.max(1, page - 1))}
      >
        上一页
      </button>
      <span>第 {page} / {totalPages} 页</span>
      <button
        type="button"
        className="button secondary"
        disabled={disabled || page >= totalPages}
        onClick={() => onChangePage(Math.min(totalPages, page + 1))}
      >
        下一页
      </button>
    </div>
  );
}

function TranslationIssuesBody({
  loadError,
  loading,
  hasPageData,
  items,
  drafts,
  disabled,
  onRetry,
  onChange,
  onAppendTag,
  onSave,
  onDismiss,
}: {
  loadError: string | null;
  loading: boolean;
  hasPageData: boolean;
  items: Schema<"TranslationIssue">[];
  drafts: Record<string, string>;
  disabled: boolean;
  onRetry: () => void;
  onChange: (key: string, next: string) => void;
  onAppendTag: (key: string, tag: string) => void;
  onSave: (issue: Schema<"TranslationIssue">, value: string) => void;
  onDismiss: (issue: Schema<"TranslationIssue">) => void;
}) {
  if (loadError) {
    return (
      <div className="translation-notice is-error" role="alert">
        <p>{loadError}</p>
        <button type="button" className="button secondary" onClick={onRetry}>
          重试
        </button>
      </div>
    );
  }
  if (loading && !hasPageData) {
    return <p className="translation-empty">正在读取异常条目…</p>;
  }
  if (items.length === 0) {
    return <p className="translation-empty">当前译本所有异常条目均已处理完成。</p>;
  }
  return (
    <ul className="translation-issue-list">
      {items.map((issue) => {
        const key = issueKey(issue);
        const value = drafts[key] ?? "";
        return (
          <TranslationIssueCard
            key={key}
            issue={issue}
            value={value}
            disabled={disabled}
            onChange={(next) => onChange(key, next)}
            onAppendTag={(tag) => onAppendTag(key, tag)}
            onSave={() => onSave(issue, value)}
            onDismiss={() => onDismiss(issue)}
          />
        );
      })}
    </ul>
  );
}

export function TranslationIssuesEditor({
  gameId,
  translation,
  busy,
  onApplied,
  onClose,
}: {
  gameId: string;
  translation: Schema<"GameTranslation">;
  busy: boolean;
  onApplied: (updated: Schema<"TranslationUploadResult">) => void;
  onClose: () => void;
}) {
  const { notify } = useToast();
  const [page, setPage] = useState(1);
  const [pageData, setPageData] = useState<Schema<"TranslationIssuesPage"> | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [dirtyKeys, setDirtyKeys] = useState<Record<string, boolean>>({});
  const [reloadTick, setReloadTick] = useState(0);

  const requestKey = `${translation.id}:${translation.version}:${page}:${reloadTick}`;
  const loading = loadedKey !== requestKey;

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    void api
      .GET("/api/v1/admin/games/{gameId}/translations/{translationId}/issues", {
        params: {
          path: { gameId, translationId: translation.id },
          query: { page, pageSize: ISSUES_PAGE_SIZE },
        },
        signal: controller.signal,
      })
      .then((response) => {
        if (!active) {
          return;
        }
        const data = result(response);
        setPageData(data);
        setLoadError(null);
        setDrafts(buildDraftMap(data.items));
        setDirtyKeys({});
        setLoadedKey(requestKey);
      })
      .catch((failure: unknown) => {
        if (!active || controller.signal.aborted) {
          return;
        }
        setLoadError(failure instanceof Error ? failure.message : "读取异常条目失败，请重试。");
        setLoadedKey(requestKey);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [gameId, page, requestKey, translation.id]);

  const items = pageData?.items ?? [];
  const total = pageData?.total ?? translation.issueCount;
  const totalPages = Math.max(1, Math.ceil(total / ISSUES_PAGE_SIZE));
  const modifiedEdits = collectModifiedEdits(items, drafts, dirtyKeys);
  const disabled = busy || saving;

  function updateDraft(key: string, value: string) {
    setDrafts((prev) => ({ ...prev, [key]: value }));
    setDirtyKeys((prev) => ({ ...prev, [key]: true }));
  }

  function appendTag(key: string, tag: string) {
    setDrafts((prev) => ({ ...prev, [key]: `${prev[key] ?? ""}${tag}` }));
    setDirtyKeys((prev) => ({ ...prev, [key]: true }));
  }

  async function submitEdits(edits: Schema<"TranslationInlineEdit">[], successMessage: string) {
    if (edits.length === 0) {
      return;
    }
    setSaving(true);
    try {
      const updated = result(await api.PATCH("/api/v1/admin/games/{gameId}/translations/{translationId}/issues", {
        params: { path: { gameId, translationId: translation.id } },
        body: { edits },
      }));
      onApplied(updated);
      const nextTotalPages = Math.max(1, Math.ceil(updated.translation.issueCount / ISSUES_PAGE_SIZE));
      if (page > nextTotalPages) {
        setPage(nextTotalPages);
      } else {
        setReloadTick((tick) => tick + 1);
      }
      notify({ tone: "good", message: successMessage });
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : "保存异常修复失败，请重试。" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="translation-issues-editor" aria-label="在线异常修复">
      <div className="translation-issues-head">
        <div>
          <h4>在线异常修复 · {translation.name}</h4>
          <p>
            共 {total} 条被拦截条目（第 {page} / {totalPages} 页）。点击下方保护标签可快速插入，保存后自动重校验并立即更新译本。
          </p>
        </div>
        <div className="translation-inline-actions">
          <button
            type="button"
            className="button"
            disabled={disabled || modifiedEdits.length === 0}
            onClick={() => void submitEdits(modifiedEdits, `已保存 ${modifiedEdits.length} 条修复并更新译本。`)}
          >
            {saving ? "保存中…" : `批量保存修改 (${modifiedEdits.length})`}
          </button>
          <button type="button" className="button secondary" disabled={saving} onClick={onClose}>
            收起
          </button>
        </div>
      </div>
      <TranslationIssuesBody
        loadError={loadError}
        loading={loading}
        hasPageData={pageData !== null}
        items={items}
        drafts={drafts}
        disabled={disabled}
        onRetry={() => setReloadTick((tick) => tick + 1)}
        onChange={updateDraft}
        onAppendTag={appendTag}
        onSave={(issue, value) =>
          void submitEdits(
            [{ file: issue.file, id: issue.id, translation: value }],
            `已提交 ${issue.file}#${issue.id} 的修复。`,
          )}
        onDismiss={(issue) =>
          void submitEdits(
            [{ file: issue.file, id: issue.id, translation: "", dismiss: true }],
            `已忽略 ${issue.file}#${issue.id}，运行期保留原文。`,
          )}
      />
      <TranslationIssuesPagination
        page={page}
        totalPages={totalPages}
        disabled={loading || saving}
        onChangePage={setPage}
      />
    </div>
  );
}
