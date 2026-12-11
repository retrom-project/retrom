"use client";
import type { Schema } from "@/lib/api/types";
import { resolveCoreDisplayName, resolvePlatformDisplayName } from "@/lib/runtime-catalog";
import { sortByName } from "@/lib/sort-by-name";
import { BiosValidationRequirements } from "./bios-validation-requirements";

export function needsAttention(item: Schema<"BiosRequirement">) {
  return (item.required && !item.installed) || (item.verification !== undefined && item.verification.status !== "valid");
}

export function installationLabel(item: Schema<"BiosRequirement">) {
  if (item.verification?.status === "invalid") { return "已安装 · 无法校验"; }
  if (item.verification?.status === "incomplete") { return "已安装 · 成员不完整"; }
  return item.installed ? "已安装" : "缺少文件";
}

export type BiosPlatformGroup = {
  id: string;
  platformId: string;
  label: string;
  items: Schema<"BiosRequirement">[];
  attentionCount: number;
  installedCount: number;
};

export function groupBiosByPlatform(
  items: Schema<"BiosRequirement">[],
  catalog: Schema<"RuntimeCatalog"> | null,
): BiosPlatformGroup[] {
  const map = new Map<string, BiosPlatformGroup>();
  for (const item of items) {
    const platformId = item.platformIds[0] ?? "shared";
    const label = item.platformIds.length
      ? resolvePlatformDisplayName(catalog, platformId)
      : "共享运行文件";
    let group = map.get(platformId);
    if (!group) {
      group = { id: platformId, platformId, label, items: [], attentionCount: 0, installedCount: 0 };
      map.set(platformId, group);
    }
    group.items.push(item);
    if (needsAttention(item)) { group.attentionCount += 1; }
    if (item.installed) { group.installedCount += 1; }
  }
  return sortByName([...map.values()].map((group) => ({ ...group, name: group.label })));
}

export function BiosRow({
  item,
  catalog,
  onInstall,
  onRemove,
}: {
  item: Schema<"BiosRequirement">;
  catalog: Schema<"RuntimeCatalog"> | null;
  onInstall: (key: string, file: File) => void;
  onRemove: (key: string) => void;
}) {
  const attention = needsAttention(item);
  const markTone = attention ? "is-missing" : item.installed ? "is-installed" : "is-optional";
  const coreNames = item.coreIds.map((id) => resolveCoreDisplayName(catalog, id)).join("、");
  const platformNames = item.platformIds.map((id) => resolvePlatformDisplayName(catalog, id)).join("、");
  return (
    <article className="runtime-bios-row">
      <div className="runtime-bios-file">
        <span className={`runtime-file-mark ${markTone}`}>
          {item.name.toLowerCase().endsWith(".zip") ? "ZIP" : "BIOS"}
        </span>
        <div className="runtime-bios-file-copy">
          <h3 title={item.name}>{item.name}</h3>
          <p>
            {item.required ? "必需" : "可选"}
            {item.filename ? ` · ${item.filename}` : ""}
          </p>
          {item.installed ? (
            <div className="runtime-installed-file">
              <p>已安装文件</p>
              <dl className="runtime-technical">
                <dt>实际大小</dt>
                <dd>{item.sizeBytes.toLocaleString("zh-CN")} 字节</dd>
                {item.sha256 ? <><dt>SHA-256</dt><dd>{item.sha256}</dd></> : null}
              </dl>
            </div>
          ) : null}
        </div>
      </div>
      <div className="runtime-core">
        <strong title={coreNames}>{coreNames}</strong>
        <small title={platformNames}>{platformNames || "共享要求"}</small>
      </div>
      <span className={`status ${attention ? "bad" : item.installed ? "good" : "neutral"}`}>
        {installationLabel(item)}
      </span>
      <div className="runtime-row-actions">
        <label className="button secondary">
          {item.installed ? "替换文件" : "选择依赖文件"}
          <input
            type="file"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) {
                onInstall(item.key, file);
              }
            }}
          />
        </label>
        {item.installed ? (
          <button
            type="button"
            className="button secondary runtime-remove-button"
            onClick={() => onRemove(item.key)}
          >
            移除
          </button>
        ) : null}
      </div>
      <BiosValidationRequirements items={item.requirements} catalog={catalog} verification={item.verification} />
    </article>
  );
}
