"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import type { ReactNode } from "react";
import type { Schema } from "@/lib/api/types";
import { api, result } from "@/lib/api/client";
import { useResource } from "@/lib/use-resource";
import { MissingBiosList } from "./missing-bios-list";
import { ReviewCRCWarnings } from "./review-crc-warnings";
import { MissingRomMembers } from "./missing-rom-members";

export type ReviewCheck = { loading: boolean; approvable: boolean; warnings: Schema<"ReviewReadiness">["crcWarnings"] };
type ReviewActions = (check: ReviewCheck) => ReactNode;

export function ReviewBiosStatus({ detail, coreId = detail.defaultCoreId, children }: {
  detail: Schema<"GameDetail">; coreId?: string; children?: ReviewActions;
}) {
  const [revision, setRevision] = useState(0);
  const source = JSON.stringify([detail.game.id, detail.game.version, coreId, detail.coreIds,
    detail.runtimeConfig, detail.files.map(({ id, sha256 }) => [id, sha256]), revision]);
  return <ReviewBiosCheck key={source} gameId={detail.game.id} coreId={coreId} version={detail.game.version} onReload={() => setRevision((value) => value + 1)}>{children}</ReviewBiosCheck>;
}

function ReviewBiosCheck({ gameId, coreId, version, onReload, children }: {
  gameId: string; coreId: string; version: number; onReload: () => void; children?: ReviewActions;
}) {
  const load = useCallback(async (signal?: AbortSignal) => {
    if (!coreId) { return undefined; }
    return result(await api.POST("/api/v1/admin/reviews/readiness", {
      body: { gameIds: [gameId], coreId }, signal,
    })).items.find((item) => item.id === gameId);
  }, [gameId, coreId]);
  const check = useResource(load);
  const loading = !coreId || check.loading;
  const outcome = loading ? { message: "正在检查已保存配置的运行条件…", error: false, missing: [] }
    : biosOutcome(check.data, check.error, version);
  return <>{children?.(approvalCheck(check.data, loading, outcome.error))}
  <section className="review-bios-status" aria-label="运行条件检查">
    <div className="review-bios-status-head">
      <div><h2>运行条件检查</h2>
        <p role={outcome.error ? "alert" : "status"}>{outcome.message}</p>
      </div>
      <div className="review-bios-status-actions">
        <Link className="button secondary" href="/admin/bios">管理运行依赖</Link>
        <button className="button secondary" disabled={loading} onClick={onReload}>{loading ? "正在检查…" : "重新检查"}</button>
      </div>
    </div>
    {outcome.missing.length > 0 ? <MissingBiosList items={outcome.missing} /> : null}
    {!loading && !outcome.error && check.data ? <MissingRomMembers items={check.data.missingRomMembers} /> : null}
    {!loading && !outcome.error && check.data ? <ReviewCRCWarnings warnings={check.data.crcWarnings} /> : null}
    <p className="review-bios-note">按当前所选核心的已保存配置检查。补齐文件后可重新检查。</p>
  </section></>;
}

function approvalCheck(item: Schema<"ReviewReadiness"> | null | undefined, loading: boolean, error: boolean): ReviewCheck {
  return {
    loading,
    approvable: !loading && !error && !!item?.biosSatisfied && !item.missingRomMembers.length,
    warnings: item?.crcWarnings ?? [],
  };
}

function biosOutcome(item: Schema<"ReviewReadiness"> | null | undefined, failure: string, version: number) {
  const error = (message: string) => ({ message, error: true, missing: [] });
  if (failure) { return error(failure); }
  if (item?.error) { return error(item.error.message || "无法检查运行条件，请重试。"); }
  if (!item || item.biosSatisfied === null) { return error("无法检查运行条件，请重试。"); }
  if (item.version !== version) { return error("条目已变化，请刷新页面后重试。"); }
  if (item.missingRomMembers.length) {
    return {message: `DAT 必需文件有 ${item.missingRomMembers.length} 项缺失或大小不符，补齐后才能发布。${item.missingBios.length ? `另缺少 ${item.missingBios.length} 项必需 BIOS。` : ""}`, error: false, missing: item.missingBios};
  }
  if (item.biosSatisfied) {
    return { message: item.crcWarnings.length ? "必需文件已满足。CRC 不匹配项需手动审核。" : "必需文件已满足。可选择试玩，试玩不是发布的必需条件。", error: false, missing: [] };
  }
  return { message: `缺少 ${item.missingBios.length} 项必需 BIOS，补齐后才能发布。`, error: false, missing: item.missingBios };
}
