"use client";
import { useToast } from "@/components/toast-provider";
import Link from "next/link";
import { useCallback, useMemo, useState } from "react";
import { AppIcon } from "@/components/app-icon";
import { api, result, ApiError } from "@/lib/api/client";
import { tagSaveError } from "./tag-save-error";
import type { Tag } from "@/lib/api/types";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { useResource } from "@/lib/use-resource";
import { PageHeader, EmptyState } from "@/components/ui";
import { ResourceState } from "@/components/resource-state";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import { RecommendedTagsButton } from "./recommended-tags-button";

type UsageFilter = "all" | "used" | "unused";
type TagSort = "name" | "popular";

export function TagManager() {
  const [draft, setDraft] = useState("");
  const query = useDebouncedValue(draft.trim(), 220);
  const [usage, setUsage] = useState<UsageFilter>("all");
  const [sort, setSort] = useState<TagSort>("name");
  const [offset, setOffset] = useState(0);
  const load = useCallback(async () => result(await api.GET("/api/v1/admin/tags", {
    params: { query: { offset, limit: 100, q: query } },
  })), [offset, query]);
  const tags = useResource(load);
  const [editing, setEditing] = useState<Tag | "new" | null>(null);
  const [deleting, setDeleting] = useState<Tag | null>(null);
  const [name, setName] = useState("");
  const [nsfw, setNsfw] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const { notify } = useToast();
  const [busy, setBusy] = useState(false);

  const rawItems = tags.data?.items;
  const counts = useMemo(() => {
    const items = rawItems ?? [];
    const used = items.filter((item) => item.gameCount > 0).length;
    return { all: items.length, used, unused: items.length - used };
  }, [rawItems]);

  const visibleItems = useMemo(() => {
    const items = rawItems ?? [];
    const filtered = usage === "used"
      ? items.filter((item) => item.gameCount > 0)
      : usage === "unused"
        ? items.filter((item) => item.gameCount === 0)
        : items;
    if (sort === "popular") {
      return [...filtered].sort((a, b) => b.gameCount - a.gameCount);
    }
    return filtered;
  }, [rawItems, usage, sort]);

  const maxGameCount = useMemo(
    () => (rawItems ?? []).reduce((max, item) => Math.max(max, item.gameCount), 0),
    [rawItems],
  );

  function edit(tag: Tag | "new") {
    setName(tag === "new" ? "" : tag.name);
    setNsfw(tag === "new" ? false : tag.nsfw);
    setEditing(tag);
  }
  async function save() {
    setBusy(true);
    try {
      if (editing === "new") {
        result(await api.POST("/api/v1/admin/tags", { body: { name: name.trim(), nsfw } }));
        setName("");
        setNsfw(false);
        notify({ tone: "good", message: "标签已创建，可以继续添加。" });
      } else if (editing) {
        result(await api.PATCH("/api/v1/admin/tags/{tagId}", {
          params: { path: { tagId: editing.id } }, body: { name: name.trim(), nsfw, version: editing.version },
        }));
        notify({ tone: "good", message: "标签已更新" });
        setEditing(null);
      }
      tags.reload();
    } catch (failure) { notify({ tone: "bad", message: tagSaveError(failure) }); }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!deleting) { return; }
    setBusy(true);
    try {
      const response = await api.DELETE("/api/v1/admin/tags/{tagId}", {
        params: { path: { tagId: deleting.id } }, body: { version: deleting.version },
      });
      if (response.error) { throw new ApiError(response.error.code, response.error.message, response.response.status); }
      notify({ tone: "good", message: "标签已删除" });
      setDeleting(null); tags.reload();
    } catch (failure) { notify({ tone: "bad", message: failure instanceof Error ? failure.message : "删除失败，请重试。" }); }
    finally { setBusy(false); }
  }
  return <>
    <PageHeader
      title="标签管理"
      description="建立标签用于游戏分类与筛选，标签由整个资料库共享。"
      actions={<><RecommendedTagsButton onCreated={tags.reload} /><button className="button" onClick={() => edit("new")}>新建标签</button></>}
    />
    <div className="tag-manager">
      <TagToolbar
        draft={draft}
        usage={usage}
        sort={sort}
        counts={counts}
        total={tags.data?.total}
        shown={visibleItems.length}
        onDraft={(value) => { setDraft(value); setOffset(0); }}
        onUsage={setUsage}
        onSort={setSort}
      />
      <ResourceState resource={tags}>{(data) => <>
        {visibleItems.length ? (
          <TagCardGrid
            items={visibleItems}
            maxGameCount={maxGameCount}
            onEdit={edit}
            onDelete={(tag) => { setConfirmName(""); setDeleting(tag); }}
          />
        ) : (
          <EmptyState
            title={query || usage !== "all" ? "没有匹配的标签" : "还没有标签"}
            description={usage !== "all" ? "当前筛选条件下没有标签，可切换到其他使用状态查看。" : "标签建立后可以用于游戏分类与筛选。"}
            action={usage !== "all"
              ? <button type="button" className="button secondary" onClick={() => setUsage("all")}>查看全部标签</button>
              : <button type="button" className="button" onClick={() => edit("new")}>新建第一个标签</button>}
          />
        )}
        {data.total > 100 ? <div className="list-pagination"><span>当前展示 {data.items.length} / {data.total} 个标签</span><div><button className="button secondary" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 100))}>上一页</button><button className="button secondary" disabled={offset + 100 >= data.total} onClick={() => setOffset(offset + 100)}>下一页</button></div></div> : null}
      </>}</ResourceState>
    </div>
    <TagEditor editing={editing} busy={busy} name={name} nsfw={nsfw} onName={setName} onNsfw={setNsfw} onClose={() => setEditing(null)} onSave={() => void save()} />
    <ConfirmDialog open={!!deleting} title="删除标签" description="删除后不再显示此标签。同名重新创建的标签需要重新关联游戏。" tone="danger" busy={busy} confirmLabel="删除标签" confirmDisabled={confirmName !== deleting?.name} onCancel={() => setDeleting(null)} onConfirm={() => void remove()}>
      {deleting ? <div className="tag-delete-impact"><p>关联 {deleting.gameCount} 款已发布游戏。</p><label><span>输入完整名称“{deleting.name}”确认</span><input value={confirmName} onChange={(event) => setConfirmName(event.target.value)} /></label></div> : null}
    </ConfirmDialog>
  </>;
}

function TagToolbar({
  draft,
  usage,
  sort,
  counts,
  total,
  shown,
  onDraft,
  onUsage,
  onSort,
}: {
  draft: string;
  usage: UsageFilter;
  sort: TagSort;
  counts: { all: number; used: number; unused: number };
  total: number | undefined;
  shown: number;
  onDraft: (value: string) => void;
  onUsage: (value: UsageFilter) => void;
  onSort: (value: TagSort) => void;
}) {
  const tabs: { id: UsageFilter; label: string; count: number }[] = [
    { id: "all", label: "全部", count: counts.all },
    { id: "used", label: "已使用", count: counts.used },
    { id: "unused", label: "未使用", count: counts.unused },
  ];
  return (
    <div className="tag-manager-toolbar">
      <label className="tag-manager-search">
        <span className="sr-only">名称搜索</span>
        <span className="search">
          <AppIcon name="search" />
          <input
            type="search"
            value={draft}
            placeholder="搜索标签名称"
            onChange={(event) => onDraft(event.target.value)}
          />
        </span>
      </label>
      <div className="tag-manager-controls">
        <div className="tag-filter-tabs" role="tablist" aria-label="标签使用状态筛选">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={usage === tab.id}
              className="button secondary option-tab"
              onClick={() => onUsage(tab.id)}
            >
              {`${tab.label} ${tab.count}`}
            </button>
          ))}
        </div>
        <select
          className="tag-sort-select"
          aria-label="排序方式"
          value={sort}
          onChange={(event) => onSort(event.target.value === "popular" ? "popular" : "name")}
        >
          <option value="name">按名称排序</option>
          <option value="popular">按关联游戏数优先</option>
        </select>
        <p className="tag-manager-count">
          {usage === "all"
            ? <>当前共 <strong>{total ?? "—"}</strong> 个标签</>
            : <>显示 <strong>{shown}</strong> / {total ?? "—"} 个</>}
        </p>
      </div>
    </div>
  );
}

function TagCardGrid({
  items,
  maxGameCount,
  onEdit,
  onDelete,
}: {
  items: Tag[];
  maxGameCount: number;
  onEdit: (tag: Tag) => void;
  onDelete: (tag: Tag) => void;
}) {
  return (
    <div className="tag-card-grid">
      {items.map((tag) => {
        const ratio = maxGameCount > 0 && tag.gameCount > 0
          ? Math.max(8, Math.round((tag.gameCount / maxGameCount) * 100))
          : 0;
        const unused = tag.gameCount === 0;
        return (
          <article key={tag.id} className={`tag-card${unused ? " is-unused" : ""}`}>
            <div className="tag-card-head">
              <div className="tag-card-title">
                <span className="tag-chip" title={tag.name}>
                  <span className="tag-chip-label">{tag.name}</span>
                </span>
                {tag.nsfw ? <span className="tag-nsfw-badge">NSFW</span> : null}
              </div>
              <Link
                className={`tag-card-count${unused ? " is-unused" : ""}`}
                href={`/admin/games?tagId=${tag.id}`}
                title={`查看“${tag.name}”关联的已发布游戏`}
              >
                {unused ? <span>未使用</span> : <><strong>{tag.gameCount}</strong><span>款游戏</span></>}
              </Link>
            </div>
            <div className="tag-card-meter" title={`关联 ${tag.gameCount} 款已发布游戏`}>
              <span style={{ width: `${ratio}%` }} />
            </div>
            <div className="tag-card-actions">
              <button type="button" className="button secondary" onClick={() => onEdit(tag)}>编辑</button>
              <button type="button" className="button secondary tag-delete-button" onClick={() => onDelete(tag)}>删除</button>
            </div>
          </article>
        );
      })}
    </div>
  );
}

function TagEditor({ editing, busy, name, nsfw, onName, onNsfw, onClose, onSave }: {
  editing: Tag | "new" | null; busy: boolean; name: string; nsfw: boolean;
  onName: (value: string) => void; onNsfw: (value: boolean) => void; onClose: () => void; onSave: () => void;
}) {
  return <ResponsiveSheet open={editing !== null} busy={busy} title={editing === "new" ? "新建标签" : "编辑标签"} description="使用简短、清晰的名称整理游戏。" placement="right" className="tag-editor-sheet" onClose={onClose} footer={<div className="tag-editor-footer-content"><div className="tag-editor-actions"><button className="button secondary" disabled={busy} onClick={onClose}>取消</button><button className="button" disabled={busy || !name.trim() || [...name].length > 40} onClick={onSave}>{busy ? "正在保存…" : "保存标签"}</button></div></div>}>
    <label className="tag-name-field"><span>标签名称</span><input aria-label="标签名称" maxLength={160} value={name} onChange={(event) => onName(event.target.value)} /><small>{[...name].length}/40 个字符</small></label>
    <label className="tag-nsfw-field">
      <input type="checkbox" checked={nsfw} disabled={busy} onChange={(event) => onNsfw(event.target.checked)} />
      <span>
        <strong>NSFW / 成人内容标签</strong>
        <small>用户关闭 NSFW 内容显示时，将默认隐藏带有该标签的游戏、最近游玩与存档。</small>
      </span>
    </label>
    <div className="tag-normalized-preview"><span>保存名称</span><strong>{name.trim() || "—"}</strong></div>
    <p className="tag-editor-help">同名标签删除后可以重新创建，但不会恢复原来的游戏关联。</p>
  </ResponsiveSheet>;
}
