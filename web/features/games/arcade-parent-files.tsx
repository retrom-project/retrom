"use client";
import { useCallback, useState } from "react";
import { api, result, upload } from "@/lib/api/client";
import type { Schema } from "@/lib/api/types";
import { useResource } from "@/lib/use-resource";
import { useToast } from "@/components/toast-provider";
import { FormField } from "./form-field";

export function ArcadeParentFiles({ gameId, version, coreId, entryFile, files, selected, extensions = ["zip"], configurationChanged = false, onChange, onUploaded }: {
  gameId: string; version: number; coreId: string; entryFile: string | undefined;
  files: Schema<"GameFile">[]; selected: string[];
  configurationChanged?: boolean;
  extensions?: string[];
  onChange: (files: string[]) => void; onUploaded: () => void;
}) {
  const load = useCallback(async () => result(await api.GET("/api/v1/admin/games/{gameId}/runtime-options/arcade", {
    params: { path: { gameId }, query: { coreId } },
  })), [gameId, coreId]);
  const parents = useResource(load);
  const [busy, setBusy] = useState(false);
  const { notify } = useToast();
  const includesMedia = extensions.includes("chd");
  const labels = parentLabels(includesMedia);
  const candidateFiles = files.filter((file) => file.logicalKey !== entryFile && /\.zip$/i.test(file.logicalKey));
  const missingParents = parents.data?.missingParents ?? [];
  const badge = parentBadge(configurationChanged, parents.loading, parents.error, missingParents.length);
  const showMissingList = shouldShowMissingParents(configurationChanged, parents.loading, parents.error, missingParents.length);
  async function send(file: File) {
    setBusy(true);
    const body = new FormData();
    body.set("version", String(version)); body.set("coreId", coreId); body.set("file", file);
    try {
      await upload<Schema<"GameDetail">>(`/api/v1/admin/games/${gameId}/parents`, body);
      notify({ tone: "good", message: `${labels.resourceName}已上传并更新运行配置。` });
      onUploaded();
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : `${labels.resourceName}上传失败，请重试。` });
    } finally { setBusy(false); }
  }
  return <section className="arcade-parent-files" aria-label={labels.ariaLabel}>
    <div className="arcade-parent-header">
      <div className="arcade-parent-heading">
        <div className="arcade-parent-title">
          <h3>{labels.heading}</h3>
          <span className={`status ${badge.tone}`}>{badge.label}</span>
        </div>
        <ParentStatusMessage
          changed={configurationChanged}
          loading={parents.loading}
          error={parents.error}
          missingCount={missingParents.length}
          onReload={parents.reload}
        />
        {showMissingList ? (
          <ul className="arcade-parent-missing">{missingParents.map((name) => <li key={name}>{name}</li>)}</ul>
        ) : null}
      </div>
      <ParentUploadButton
        resourceName={labels.resourceName}
        extensions={extensions}
        busy={busy}
        disabled={busy || configurationChanged}
        onSelect={send}
      />
    </div>
    {includesMedia ? <DiscFiles options={parents.data} changed={configurationChanged} /> : null}
    {candidateFiles.length > 0 || selected.length > 0 ? (
      <ParentFileSelect files={candidateFiles} selected={selected} disabled={busy} onChange={onChange} />
    ) : null}
    <p className="workspace-note">缺失名称来自运行核心对已保存配置的检查。上传会补齐当前核心的{labels.resourceName}并刷新资料；请先保存其他修改。文件是否可运行仍以实际启动结果为准。</p>
  </section>;
}

function parentLabels(includesMedia: boolean) {
  return includesMedia
    ? { resourceName: "配套文件", heading: "运行配套文件", ariaLabel: "运行配套文件" }
    : { resourceName: "父包", heading: "Parent 父包", ariaLabel: "街机父包" };
}

function shouldShowMissingParents(changed: boolean, loading: boolean, error: string, missingCount: number) {
  return !changed && !loading && !error && missingCount > 0;
}

function ParentUploadButton({ resourceName, extensions, busy, disabled, onSelect }: {
  resourceName: string; extensions: string[]; busy: boolean; disabled: boolean; onSelect: (file: File) => Promise<void>;
}) {
  return (
    <label className="button secondary">
      {busy ? `正在上传${resourceName}…` : `上传${resourceName}`}
      <input
        aria-label={`上传${resourceName}`}
        type="file"
        accept={extensions.map((extension) => `.${extension}`).join(",")}
        disabled={disabled}
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) { void onSelect(file); }
        }}
      />
    </label>
  );
}

function ParentFileSelect({ files, selected, disabled, onChange }: {
  files: Schema<"GameFile">[]; selected: string[]; disabled: boolean; onChange: (files: string[]) => void;
}) {
  return (
    <FormField label="Parent 文件">
      {(labelId) => (
        <select aria-labelledby={labelId} multiple value={selected} disabled={disabled} onChange={(event) => onChange(Array.from(event.target.selectedOptions, (item) => item.value))}>
          {files.map((file) => <option key={file.logicalKey} value={file.logicalKey}>{file.logicalKey}</option>)}
        </select>
      )}
    </FormField>
  );
}

function parentBadge(changed: boolean, loading: boolean, error: string, missingCount: number) {
  if (changed) { return { tone: "warn", label: "需先保存配置" }; }
  if (loading) { return { tone: "neutral", label: "检查中" }; }
  if (error) { return { tone: "bad", label: "检查失败" }; }
  return missingCount > 0 ? { tone: "bad", label: `缺少 ${missingCount} 项` } : { tone: "good", label: "无缺失父包" };
}

function ParentStatusMessage({ changed, loading, error, missingCount, onReload }: {
  changed: boolean; loading: boolean; error: string; missingCount: number; onReload: () => void;
}) {
  if (changed) { return <p role="status">ROM 集或入口文件已更改，请先保存运行配置，再检查或上传 Parent。</p>; }
  if (loading) { return <p role="status">正在检查已保存配置的父包…</p>; }
  if (error) { return <p role="alert">无法检查父包：{error} <button type="button" className="button secondary" onClick={onReload}>重新检查父包</button></p>; }
  return missingCount > 0
    ? <p role="status">缺少以下父包，请上传对应 ZIP：</p>
    : <p role="status">已保存配置未发现缺失父包。</p>;
}

function DiscFiles({ options, changed }: { options: Schema<"ArcadeParentOptions"> | null; changed: boolean }) {
  if (!options || changed) { return null; }
  if (options.missingMedia.length) { return <div role="status"><p>缺少以下光盘文件，请上传对应 CHD：</p>
    <ul>{options.missingMedia.map(name => <li key={name}>{name}</li>)}</ul></div>; }
  if (options.mediaFiles.length) { return <div role="status"><p>已关联光盘文件：</p>
    <ul>{options.mediaFiles.map(name => <li key={name}>{name}</li>)}</ul></div>; }
  return null;
}
