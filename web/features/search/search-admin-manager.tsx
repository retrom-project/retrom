"use client";
import { PageHeader } from "@/components/ui";
import { EmbeddingConfigPanel } from "./embedding-config-panel";
import { EmbeddingIndexPanel } from "./embedding-index-panel";
import { SearchDebugPanel } from "./search-debug-panel";
import { useSearchAdmin } from "./use-search-admin";

export function SearchAdminManager() {
  const vm = useSearchAdmin();

  return (
    <div className="page-layout">
      <PageHeader
        title="检索与语义"
        description="配置 OpenAI 兼容 Embedding 接口、监控并控制游戏库向量索引进度，并在召回对比调试台验证词法、语义与混合检索效果。"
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
          <div className="panel-body">正在读取检索与语义状态…</div>
        </section>
      ) : (
        <div className="search-admin-stack">
          <EmbeddingConfigPanel
            key={vm.formVersion}
            status={vm.status}
            testResult={vm.testResult}
            busyAction={vm.busyAction}
            onTest={vm.testConfig}
            onSave={vm.saveConfig}
            onDelete={vm.deleteConfig}
          />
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
    </div>
  );
}
