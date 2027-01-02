"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { FeedbackBanner } from "@/components/ui";
import type { Directory, Tag } from "@/lib/api/types";
import { sortByName } from "@/lib/sort-by-name";
import { findHackTag } from "@/features/library/library-filter-fields";
import type { SearchDebugHit, SearchDebugRequest, SearchDebugResponse } from "./api";

export function SearchDebugPanel({
  directories,
  tags,
  debugResult,
  debugError,
  busyAction,
  onRunDebug,
}: {
  directories: Directory[];
  tags: Tag[];
  debugResult: SearchDebugResponse | null;
  debugError: string;
  busyAction: string;
  onRunDebug: (body: SearchDebugRequest) => Promise<boolean>;
}) {
  const [query, setQuery] = useState("");
  const [directoryId, setDirectoryId] = useState("");
  const [includeNsfw, setIncludeNsfw] = useState(false);
  const [excludeHack, setExcludeHack] = useState(false);
  const [limit, setLimit] = useState(10);

  const directoryOptions = useMemo(
    () => sortByName(directories.filter((item) => item.enabled)),
    [directories],
  );
  const hackTag = useMemo(() => findHackTag(tags), [tags]);
  const running = busyAction === "debug";

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      return;
    }
    const payload: SearchDebugRequest = {
      q: trimmed,
      platformInstanceId: directoryId || null,
      excludeTagIds: excludeHack && hackTag ? [hackTag.id] : undefined,
      includeNsfw,
      limit,
    };
    void onRunDebug(payload);
  }

  return (
    <section className="panel" aria-label="召回测试">
      <div className="panel-head">
        <div>
          <h2>召回测试</h2>
          <p>
            输入中文、外文原名、拼音或模糊玩法描述，并排对比词法、语义与混合 RRF 召回结果与得分，辅助微调最低相似度阈值。
          </p>
        </div>
      </div>

      <div className="panel-body search-admin-stack">
        <form className="search-admin-stack" onSubmit={handleSubmit}>
          <div className="search-debug-controls">
            <label className="search-field">
              <span>测试查询词</span>
              <input
                type="search"
                aria-label="调试查询词"
                placeholder="例如：合金弹头、Metal Slug、hjdt、Capcom、催泪雪城短篇"
                value={query}
                disabled={running}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <label className="search-field">
              <span>限定目录（可选）</span>
              <select
                aria-label="限定目录"
                value={directoryId}
                disabled={running}
                onChange={(event) => setDirectoryId(event.target.value)}
              >
                <option value="">全部目录</option>
                {directoryOptions.map((dir) => (
                  <option key={dir.id} value={dir.id}>
                    {dir.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="search-field">
              <span>返回条数</span>
              <select
                aria-label="返回条数"
                value={String(limit)}
                disabled={running}
                onChange={(event) => setLimit(Number(event.target.value) || 10)}
              >
                <option value="5">Top 5</option>
                <option value="10">Top 10</option>
                <option value="20">Top 20</option>
              </select>
            </label>
            <button
              type="submit"
              className="button"
              disabled={running || query.trim() === ""}
            >
              {running ? "对比中…" : "运行对比"}
            </button>
          </div>

          <div className="search-debug-options">
            <label className="search-checkbox-row">
              <input
                type="checkbox"
                checked={includeNsfw}
                disabled={running}
                onChange={(event) => setIncludeNsfw(event.target.checked)}
              />
              <span>包含成人向（NSFW）</span>
            </label>
            {hackTag ? (
              <label className="search-checkbox-row">
                <input
                  type="checkbox"
                  checked={excludeHack}
                  disabled={running}
                  onChange={(event) => setExcludeHack(event.target.checked)}
                />
                <span>排除 Hack 改版</span>
              </label>
            ) : null}
          </div>
        </form>

        {debugError ? <FeedbackBanner tone="bad">{debugError}</FeedbackBanner> : null}
        {debugResult ? <DebugResultView result={debugResult} /> : null}
      </div>
    </section>
  );
}

function DebugResultView({ result }: { result: SearchDebugResponse }) {
  return (
    <div className="search-admin-stack">
      <div className="search-debug-summary">
        <span className="search-debug-meta-item">
          <span className="search-debug-meta-label">归一化查询：</span>
          <strong>{result.normalizedQuery || "—"}</strong>
        </span>
        <span className="search-debug-meta-item search-debug-tokens">
          <span className="search-debug-meta-label">Token：</span>
          {result.tokens.length > 0 ? (
            result.tokens.map((token) => (
              <span className="search-debug-token" key={token}>
                {token}
              </span>
            ))
          ) : (
            <strong>无</strong>
          )}
        </span>
        <span className="search-debug-meta-item search-debug-timings">
          <span className="search-debug-meta-label">耗时：</span>
          <span className="search-debug-timing">
            <span>词法</span>
            <strong>{result.lexicalTookMs} ms</strong>
          </span>
          <span className="search-debug-meta-sep" aria-hidden="true">
            ·
          </span>
          <span className="search-debug-timing">
            <span>语义</span>
            <strong>{result.semanticTookMs} ms</strong>
          </span>
          <span className="search-debug-meta-sep" aria-hidden="true">
            ·
          </span>
          <span className="search-debug-timing">
            <span>混合</span>
            <strong>{result.hybridTookMs} ms</strong>
          </span>
        </span>
      </div>

      {result.semanticDegraded ? (
        <FeedbackBanner tone="info">
          语义路已降级：{result.semanticError || "语义服务未启用或当前不可用，混合结果基于词法路生成。"}
        </FeedbackBanner>
      ) : null}

      <div className="search-debug-columns">
        <DebugColumn
          title="词法 Lexical"
          tookMs={result.lexicalTookMs}
          hits={result.lexical}
          scoreLabel="词法分"
        />
        <DebugColumn
          title="语义 Semantic"
          tookMs={result.semanticTookMs}
          hits={result.semantic}
          scoreLabel="余弦分"
        />
        <DebugColumn
          title="混合 Hybrid"
          tookMs={result.hybridTookMs}
          hits={result.hybrid}
          scoreLabel="RRF 分"
        />
      </div>
    </div>
  );
}

function visibleDebugTags(hit: SearchDebugHit): string[] {
  return hit.tags
    .filter((tag) => {
      const normalized = tag.trim().toLowerCase();
      if (hit.isHack && normalized === "hack") {
        return false;
      }
      if (hit.isNsfw && (normalized === "成人向" || normalized === "nsfw" || normalized === "r18")) {
        return false;
      }
      return true;
    })
    .slice(0, 3);
}

function DebugColumn({
  title,
  tookMs,
  hits,
  scoreLabel,
}: {
  title: string;
  tookMs: number;
  hits: SearchDebugHit[];
  scoreLabel: string;
}) {
  return (
    <div className="search-debug-column">
      <div className="search-debug-column-head">
        <h3>{title}</h3>
        <span>
          {hits.length} 条 · {tookMs} ms
        </span>
      </div>
      {hits.length === 0 ? (
        <div className="search-debug-empty">无命中结果</div>
      ) : (
        <ol className="search-debug-list">
          {hits.map((hit, index) => (
            <li className="search-debug-hit" key={hit.gameId}>
              <div className="search-debug-hit-top">
                <div className="search-debug-hit-title">
                  <span className="search-debug-rank">#{index + 1}</span>
                  <Link href={`/admin/games/${hit.gameId}`} prefetch={false}>
                    {hit.title}
                  </Link>
                </div>
                <span className="search-debug-score" title={scoreLabel}>
                  {hit.score.toFixed(4)}
                </span>
              </div>
              <div className="search-debug-hit-meta">
                <span>{hit.directoryName}</span>
                {hit.isHack ? <span className="search-debug-badge is-hack">Hack</span> : null}
                {hit.isNsfw ? <span className="search-debug-badge is-nsfw">成人向</span> : null}
                {visibleDebugTags(hit).map((tag) => (
                  <span className="search-debug-badge is-tag" key={tag}>
                    {tag}
                  </span>
                ))}
              </div>
              {hit.lexicalScore !== undefined || hit.semanticScore !== undefined ? (
                <div className="search-debug-subscores">
                  {hit.lexicalScore !== undefined ? (
                    <span>词法: {hit.lexicalScore.toFixed(2)}</span>
                  ) : null}
                  {hit.semanticScore !== undefined ? (
                    <span>余弦: {hit.semanticScore.toFixed(4)}</span>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
