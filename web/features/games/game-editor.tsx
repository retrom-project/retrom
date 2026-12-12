"use client";
import { useToast } from "@/components/toast-provider";
import { GameTagPicker } from "./game-tag-picker";
import { GameMediaEditor } from "./game-media-editor";
import { BrowserTime } from "@/components/browser-time";
import { contentKindLabel } from "./content-kind";
import { FormField } from "./form-field";
import { RuntimeConfigEditor } from "./runtime-config-editor";
import { useState } from "react";
import type { FormEvent } from "react";
import { api, result } from "@/lib/api/client";
import type { Schema } from "@/lib/api/types";
import { loadDirectories, loadTags } from "@/features/library/api";
import { useResource } from "@/lib/use-resource";
export function GameEditor({
  detail,
  coreId,
  onCoreChange,
  mode,
  onSaved,
  showMedia,
}: {
  detail: Schema<"GameDetail">;
  coreId: string;
  onCoreChange: (coreId: string) => void;
  mode: "admin" | "review";
  onSaved: () => void;
  showMedia?: boolean;
}) {
  const directories = useResource(loadDirectories);
  const tags = useResource(loadTags);
  const [selectedTags, setSelectedTags] = useState(
    detail.game.tags.map((tag) => tag.id),
  );
  const [runtimeConfig, setRuntimeConfig] = useState(detail.runtimeConfig);
  const [directoryId, setDirectoryId] = useState(
    detail.game.platformInstanceId,
  );
  const [dirty, setDirty] = useState(false);
  const { notify } = useToast();
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const form = new FormData(event.currentTarget);
    const body: Schema<"GameWriteRequest"> = {
      version: detail.game.version,
      platformInstanceId: String(form.get("directory")),
      title: String(form.get("title")),
      sortName: String(form.get("sortName") ?? "").trim(),
      description: String(form.get("description")),
      developer: String(form.get("developer")),
      publisher: String(form.get("publisher")),
      genre: String(form.get("genre")),
      players: String(form.get("players") ?? "").trim() || null,
      releaseYear: optionalInteger(form.get("releaseYear")),
      tagIds: selectedTags,
      runtimeConfig,
    };
    try {
      const params = { path: { gameId: detail.game.id } };
      if (mode === "review") {
        result(
          await api.PATCH("/api/v1/admin/reviews/{gameId}", { params, body }),
        );
      } else {
        result(
          await api.PATCH("/api/v1/admin/games/{gameId}", { params, body }),
        );
      }
      notify({ tone: "good", message: "游戏资料与运行配置已保存" });
      setDirty(false);
      onSaved();
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : "保存失败，请重试。" });
      tags.reload();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="admin-game-editor">
      <form
        className="admin-game-editor-form"
        onInput={() => setDirty(true)}
        onSubmit={(event) => void submit(event)}
      >
        <section id="game-publish-info" className="panel admin-game-form-panel">
          <div className="panel-head"><h2>发布信息</h2></div>
          <div className="panel-body admin-game-publish-form">
            <Field label="标题" name="title" value={detail.game.title} full />
            <FormField label="排序名" full>
              {(labelId) => <>
                <input aria-labelledby={labelId} name="sortName" defaultValue={detail.game.sortName} placeholder="留空时按标题排序" />
                <small>列表按字母 A–Z 排序，中文取拼音首字母，当前归入“{detail.game.titleLetter}”。多音字分错时可填写拼音，例如“重装机兵”填 chong zhuang ji bing。</small>
              </>}
            </FormField>
            <FormField label="简介" full>
              {(labelId) => <textarea aria-labelledby={labelId} name="description" defaultValue={detail.game.description} />}
            </FormField>
            <Field label="开发商" name="developer" value={detail.game.developer} />
            <Field label="发行商" name="publisher" value={detail.game.publisher} />
            <Field label="类型" name="genre" value={detail.game.genre} />
            <Field label="玩家人数" name="players" value={detail.game.players ?? ""} />
            <Field label="发行年份" name="releaseYear" value={detail.game.releaseYear?.toString() ?? ""} type="number" />
            <FormField label="游戏目录">
              {(labelId) => (
                <select
                  aria-labelledby={labelId}
                  name="directory"
                  value={directoryId}
                  onChange={(event) => { setDirectoryId(event.target.value); setDirty(true); }}
                >
                  {!directories.data?.items.some((directory) => directory.id === directoryId) ? <option value={directoryId}>{detail.game.directoryName}</option> : null}
                  {directories.data?.items.map((directory) => <option key={directory.id} value={directory.id}>{directory.name}</option>)}
                </select>
              )}
            </FormField>
            {directories.error ? <p className="full" role="alert">{directories.error} <button type="button" className="button secondary" onClick={directories.reload}>重试读取目录</button></p> : null}
            <div className="admin-game-tags-inline full">
              {tags.error ? <p role="alert">{tags.error} <button type="button" className="button secondary" onClick={tags.reload}>重试读取标签</button></p> : null}
              <GameTagPicker
                tags={tags.data?.items ?? []}
                selected={selectedTags}
                onChange={(next) => { setSelectedTags(next); setDirty(true); }}
              />
            </div>
          </div>
        </section>
        <section id="game-runtime-config" className="panel admin-game-runtime-panel">
          <div className="panel-head">
            <div><h2>运行配置</h2><p>配置当前游戏的内容与核心选项，保存后生效。</p></div>
            <span className="status neutral">{contentKindLabel(runtimeConfig.content.kind)}</span>
          </div>
          <div className="panel-body">
            <RuntimeConfigEditor
              coreId={coreId}
              onCoreChange={onCoreChange}
              gameId={detail.game.id}
              version={detail.game.version}
              onUploaded={onSaved}
              value={runtimeConfig}
              savedValue={detail.runtimeConfig}
              coreIds={detail.coreIds}
              files={detail.files}
              showContentKind={false}
              onChange={(next) => { setRuntimeConfig(next); setDirty(true); }}
            />
          </div>
        </section>
        <div className={`admin-game-sticky-savebar${dirty ? " is-dirty" : ""}`}>
          <div className="admin-game-savebar-status">
            {dirty ? (
              <span className="admin-game-dirty-badge"><i aria-hidden="true" />有未保存的更改</span>
            ) : (
              <span>上次保存：<BrowserTime value={detail.game.updatedAtMs} /></span>
            )}
            <small>发布信息、标签与运行配置将一并保存</small>
          </div>
          <button className="button" type="submit" disabled={busy}>
            {busy ? "正在保存…" : "保存更改"}
          </button>
        </div>
      </form>
      <EditorMedia game={detail.game} onChange={onSaved} visible={showMedia} />
    </div>
  );
}
function EditorMedia({
  game,
  onChange,
  visible,
}: {
  game: Schema<"Game">;
  onChange: () => void;
  visible: boolean | undefined;
}) {
  return visible === false ? null : <GameMediaEditor game={game} onChange={onChange} />;
}
function Field({
  label,
  name,
  value,
  type = "text",
  full = false,
}: {
  label: string;
  name: string;
  value: string;
  type?: string;
  full?: boolean;
}) {
  return (
    <FormField label={label} full={full}>
      {(labelId) => (
        <input
          aria-labelledby={labelId}
          name={name}
          defaultValue={value}
          type={type}
          min={type === "number" ? 0 : undefined}
        />
      )}
    </FormField>
  );
}

function optionalInteger(value: FormDataEntryValue | null) {
  if (!value || typeof value !== "string" || !value.trim()) {
    return null;
  }
  return Number(value);
}
