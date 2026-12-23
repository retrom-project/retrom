"use client";

import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useToast } from "@/components/toast-provider";
import { api, ApiError, result, upload } from "@/lib/api/client";
import type { Schema } from "@/lib/api/types";
import {
  TranslationItemsList,
  TranslationSourceSection,
  TranslationUploadForm,
  TranslationValidationBox,
} from "./game-translation-parts";
import { TranslationIssuesEditor } from "./game-translation-issues";

function targetHasTranslationInput(target: Schema<"RuntimeTarget"> | undefined): boolean {
  if (!target || !Array.isArray(target.inputs)) {
    return false;
  }
  return target.inputs.some((entry) => {
    if (!entry || typeof entry !== "object") {
      return false;
    }
    const input = entry as Record<string, unknown>;
    return input.role === "translation" && input.kind === "ROM_BLOB";
  });
}

export function coreSupportsTranslation(
  catalog: Schema<"RuntimeCatalog"> | null | undefined,
  platformId: string,
  coreId: string,
  contentKind?: string,
): boolean {
  if (!catalog || !coreId) {
    return false;
  }
  for (const binding of catalog.bindings) {
    if (binding.coreId !== coreId || !binding.platformIds.includes(platformId)) {
      continue;
    }
    if (contentKind && !binding.contentKinds.includes(contentKind)) {
      continue;
    }
    const provider = catalog.providers.find((item) => item.providerId === binding.providerId);
    const target = provider?.targets.find((item) => item.id === binding.targetId);
    if (targetHasTranslationInput(target)) {
      return true;
    }
  }
  return false;
}

function panelStatusBadge(state: Schema<"GameTranslationsState"> | null): { tone: string; label: string } {
  if (!state) {
    return { tone: "neutral", label: "读取中…" };
  }
  if (state.hasStaticOverlay) {
    return { tone: "warn", label: "静态补丁优先" };
  }
  if (state.activeTranslationId) {
    return { tone: "good", label: "已全站启用" };
  }
  return { tone: "neutral", label: "未启用翻译" };
}

export function GameTranslationPanel({
  detail,
  coreId,
  catalog,
}: {
  detail: Schema<"GameDetail">;
  coreId: string;
  catalog: Schema<"RuntimeCatalog"> | null;
}) {
  const contentKind = detail.runtimeConfig?.content?.kind;
  if (!coreSupportsTranslation(catalog, detail.game.platformId, coreId, contentKind)) {
    return null;
  }
  return (
    <SupportedGameTranslationPanel
      key={`${detail.game.id}:${detail.game.contentHash}:${coreId}`}
      detail={detail}
      coreId={coreId}
    />
  );
}

function SupportedGameTranslationPanel({
  detail,
  coreId,
}: {
  detail: Schema<"GameDetail">;
  coreId: string;
}) {
  const { notify } = useToast();
  const [state, setState] = useState<Schema<"GameTranslationsState"> | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [busyAction, setBusyAction] = useState<"extract" | "upload" | "mutate" | null>(null);
  const [lastReport, setLastReport] = useState<Schema<"TranslationValidationReport"> | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Schema<"GameTranslation"> | null>(null);
  const [openIssuesId, setOpenIssuesId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    void api
      .GET("/api/v1/admin/games/{gameId}/translations", {
        params: { path: { gameId: detail.game.id }, query: { coreId } },
        signal: controller.signal,
      })
      .then((response) => {
        if (!active) {
          return;
        }
        setState(result(response));
        setLoadError(null);
      })
      .catch((failure: unknown) => {
        if (!active || controller.signal.aborted) {
          return;
        }
        setLoadError(failure instanceof Error ? failure.message : "读取翻译状态失败，请重试。");
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [coreId, detail.game.id, reloadTick]);

  const reload = () => setReloadTick((value) => value + 1);

  if (state && !state.supported) {
    return null;
  }

  async function handleExtract(force: boolean) {
    setBusyAction("extract");
    try {
      const extracted = result(await api.POST("/api/v1/admin/games/{gameId}/translations/extract", {
        params: { path: { gameId: detail.game.id } },
        body: { coreId, force },
      }));
      setState((prev) => (prev ? { ...prev, source: extracted } : prev));
      notify({
        tone: "good",
        message: `原文提取完成：共 ${extracted.entryCount} 条对话与选项、${extracted.speakerCount} 位角色。`,
      });
      reload();
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : "提取对话失败，请重试。" });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleUpload(input: { name: string; language: string; activate: boolean; file: File }) {
    setBusyAction("upload");
    try {
      const form = new FormData();
      form.set("coreId", coreId);
      form.set("name", input.name);
      form.set("language", input.language);
      form.set("activate", String(input.activate));
      form.set("file", input.file);
      const uploaded = await upload<Schema<"TranslationUploadResult">>(
        `/api/v1/admin/games/${detail.game.id}/translations`,
        form,
      );
      setLastReport(uploaded.report);
      notify({
        tone: "good",
        message: uploaded.translation.enabled
          ? `译本「${uploaded.translation.name}」已上传并全站生效。`
          : `译本「${uploaded.translation.name}」已上传。`,
      });
      reload();
      return true;
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : "上传译文失败，请检查文件格式。" });
      return false;
    } finally {
      setBusyAction(null);
    }
  }

  async function handleToggleActive(translationId: string | null) {
    setBusyAction("mutate");
    try {
      const next = result(await api.POST("/api/v1/admin/games/{gameId}/translations/active", {
        params: { path: { gameId: detail.game.id } },
        body: { translationId },
      }));
      setState(next);
      notify({ tone: "good", message: translationId ? "已设为全站生效译本。" : "已停用该游戏的文本翻译挂载。" });
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : "切换翻译状态失败，请重试。" });
    } finally {
      setBusyAction(null);
    }
  }

  function applyUpdatedTranslation(updated: Schema<"TranslationUploadResult">) {
    setLastReport(updated.report);
    setState((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((item) => (item.id === updated.translation.id ? updated.translation : item)),
          }
        : prev,
    );
    if (updated.translation.issueCount === 0 && openIssuesId === updated.translation.id) {
      setOpenIssuesId(null);
    }
    reload();
  }

  async function handlePatchUpload(item: Schema<"GameTranslation">, file: File) {
    setBusyAction("upload");
    try {
      const form = new FormData();
      form.set("file", file);
      const patched = await upload<Schema<"TranslationUploadResult">>(
        `/api/v1/admin/games/${detail.game.id}/translations/${item.id}/patch`,
        form,
      );
      applyUpdatedTranslation(patched);
      notify({
        tone: "good",
        message: `补丁已增量合入「${patched.translation.name}」：已译 ${patched.translation.translatedEntries} / ${patched.translation.totalEntries}，剩余异常 ${patched.translation.issueCount} 条。`,
      });
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : "增量合入补丁失败，请检查文件格式。" });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDeleteConfirmed() {
    if (!pendingDelete) {
      return;
    }
    setBusyAction("mutate");
    try {
      const response = await api.DELETE("/api/v1/admin/games/{gameId}/translations/{translationId}", {
        params: { path: { gameId: detail.game.id, translationId: pendingDelete.id } },
      });
      if (response.error) {
        throw new ApiError(response.error.code, response.error.message, response.response.status);
      }
      if (openIssuesId === pendingDelete.id) {
        setOpenIssuesId(null);
      }
      notify({ tone: "good", message: `译本「${pendingDelete.name}」已删除。` });
      setPendingDelete(null);
      reload();
    } catch (failure) {
      notify({ tone: "bad", message: failure instanceof Error ? failure.message : "删除译本失败，请重试。" });
    } finally {
      setBusyAction(null);
    }
  }

  const badge = panelStatusBadge(state);
  const busy = busyAction !== null;
  const openIssuesTranslation = state?.items.find((item) => item.id === openIssuesId && !item.stale) ?? null;

  return (
    <section className="panel admin-game-translation-panel" id="game-translations" aria-label="文本翻译挂载">
      <div className="panel-head">
        <div>
          <h2>文本翻译挂载</h2>
          <p>按需提取原文对话为开放 JSON 模板供外部或 AI 翻译；上传启用后全站自动挂载，不改动原包与存档身份。</p>
        </div>
        <span className={`status ${badge.tone}`}>{badge.label}</span>
      </div>
      <div className="panel-body stack">
        {loadError ? (
          <div className="translation-notice is-error" role="alert">
            <p>{loadError}</p>
            <button type="button" className="button secondary" disabled={busy} onClick={reload}>
              重试读取
            </button>
          </div>
        ) : null}
        {state?.hasStaticOverlay ? (
          <div className="translation-notice is-warn" role="status">
            <p>当前运行配置已启用静态资源补丁覆盖（overlayRoot）。为避免补丁冲突，运行期会优先使用静态补丁并暂停文本翻译挂载。</p>
          </div>
        ) : null}
        <TranslationSourceSection
          gameId={detail.game.id}
          coreId={coreId}
          source={state?.source ?? null}
          busy={busy}
          onExtract={(force) => void handleExtract(force)}
        />
        <TranslationUploadForm busy={busy} onUpload={handleUpload} />
        {lastReport ? <TranslationValidationBox report={lastReport} /> : null}
        <div className="translation-list-section">
          <h3>已上传译本</h3>
          <TranslationItemsList
            gameId={detail.game.id}
            items={state?.items ?? []}
            busy={busy}
            openIssuesId={openIssuesId}
            onToggleActive={(id) => void handleToggleActive(id)}
            onRequestDelete={setPendingDelete}
            onPatchUpload={(item, file) => void handlePatchUpload(item, file)}
            onToggleIssues={(id) => setOpenIssuesId((current) => (current === id ? null : id))}
          />
          {openIssuesTranslation ? (
            <TranslationIssuesEditor
              gameId={detail.game.id}
              translation={openIssuesTranslation}
              busy={busy}
              onApplied={applyUpdatedTranslation}
              onClose={() => setOpenIssuesId(null)}
            />
          ) : null}
        </div>
      </div>
      <ConfirmDialog
        open={pendingDelete !== null}
        title="删除译本"
        description={pendingDelete ? `将移除译本「${pendingDelete.name}」，如正在生效会自动恢复原文运行。` : undefined}
        tone="danger"
        busy={busyAction === "mutate"}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => void handleDeleteConfirmed()}
      />
    </section>
  );
}
