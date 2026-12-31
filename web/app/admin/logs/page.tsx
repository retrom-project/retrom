import { Suspense } from "react";
import { AppLogsManager } from "@/features/logs/app-logs-manager";

export default function Page() {
  return (
    <Suspense
      fallback={
        <div className="page-layout">
          <section className="panel">
            <div className="panel-body">正在加载系统日志…</div>
          </section>
        </div>
      }
    >
      <AppLogsManager />
    </Suspense>
  );
}
