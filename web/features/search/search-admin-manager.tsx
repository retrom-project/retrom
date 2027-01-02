"use client";
import { EmptyState, PageHeader } from "@/components/ui";
import { CatalogLogAlert } from "@/features/logs/catalog-log-alert";
import { EmbeddingConfigPanel } from "./embedding-config-panel";
import { EmbeddingIndexPanel } from "./embedding-index-panel";
import { SearchDebugPanel } from "./search-debug-panel";
import { type SearchAdminTabKey, useSearchAdmin } from "./use-search-admin";

const TABS: Array<[SearchAdminTabKey, string]> = [
  ["config", "接口配置"],
  ["data", "数据管理"],
];

export function SearchAdminManager() {
  const vm = useSearchAdmin();

  return (
    <div className="page-layout">
      <PageHeader
        title="语义检索"
        description="配置 OpenAI 兼容 Embedding 接口，管理游戏库向量同步进度，并在召回测试台对比词法、语义与混合检索效果。"
        actions={<CatalogLogAlert catalog="search" refreshKey={vm.logAlertKey} />}
      />

      {vm.statusError ? (
        <section className="panel">
          <div className="panel-body search-admin-stack">
            <p className="search-error-text" role="alert">
              {vm.statusError}
            </p>
            <div>
              <button
                type="button"
                className="button secondary"
                onClick={vm.triggerReload}
              >
                重试加载
              </button>
            </div>
          </div>
        </section>
      ) : !vm.status ? (
        <section className="panel">
          <div className="panel-body">正在读取语义检索状态…</div>
        </section>
      ) : (
        <>
          <div className="search-admin-tabs" role="tablist" aria-label="语义检索视图">
            {TABS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={vm.activeTab === key}
                className="button secondary option-tab"
                onClick={() => vm.setActiveTab(key)}
              >
                {label}
              </button>
            ))}
          </div>

          {vm.activeTab === "config" ? (
            <EmbeddingConfigPanel
              status={vm.status}
              testResult={vm.testResult}
              saveError={vm.saveError}
              busyAction={vm.busyAction}
              onClearTestResult={vm.clearTestResult}
              onTest={vm.testConfig}
              onSave={vm.saveConfig}
              onDelete={vm.deleteConfig}
            />
          ) : !vm.status.configured ? (
            <EmptyState
              title="尚未配置 Embedding 接口"
              description="请先在「接口配置」中填写 OpenAI 兼容 Embedding 接口参数并保存，即可开启游戏库向量同步与召回对比测试。"
              action={
                <button
                  type="button"
                  className="button"
                  onClick={() => vm.setActiveTab("config")}
                >
                  前往接口配置
                </button>
              }
            />
          ) : (
            <div className="search-admin-stack">
              <EmbeddingIndexPanel
                status={vm.status}
                busyAction={vm.busyAction}
                onUpdateControl={vm.updateControl}
                onReindex={vm.reindex}
                onPurge={vm.purge}
              />
              <SearchDebugPanel
                directories={vm.directories}
                tags={vm.tags}
                debugResult={vm.debugResult}
                debugError={vm.debugError}
                busyAction={vm.busyAction}
                onRunDebug={vm.runDebug}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}
