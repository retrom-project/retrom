import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/toast-provider";
import { AppLogsManager } from "./app-logs-manager";
import { CatalogLogAlert } from "./catalog-log-alert";

const navMocks = {
  search: new URLSearchParams("catalog=backup"),
  replace: vi.fn(),
};

vi.mock("next/navigation", () => ({
  useSearchParams: () => navMocks.search,
  useRouter: () => ({ replace: navMocks.replace }),
}));

const sampleBackupLog = {
  id: 42,
  catalog: "backup" as const,
  level: "error" as const,
  eventCode: "auto_snapshot_failed",
  summary: "自动快照巡检失败：无法连接 S3 远端存储（连接被拒绝）",
  detail: "list S3 snapshots: dial tcp 172.29.240.1:19455: connect: connection refused",
  targetKey: "",
  repeatCount: 3,
  firstSeenAtMs: 1798463400000,
  lastSeenAtMs: 1798464000000,
};

afterEach(() => {
  cleanup();
  navMocks.search = new URLSearchParams("catalog=backup");
  navMocks.replace.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AppLogsManager & CatalogLogAlert", () => {
  it("reads initial catalog from URL query, renders persisted entries, and supports chip & detail interactions", async () => {
    const seenUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
        seenUrls.push(url);
        if (url.includes("/api/v1/admin/logs/summary")) {
          return Response.json({
            windowMinutes: 60,
            items: [
              { catalog: "backup", errorCount: 1, warnCount: 0, latestAtMs: 1798464000000 },
              { catalog: "scan", errorCount: 0, warnCount: 2, latestAtMs: 1798463500000 },
            ],
          });
        }
        if (url.includes("/api/v1/admin/logs")) {
          if (url.includes("level=warn")) {
            return Response.json({ total: 0, limit: 30, offset: 0, truncated: false, items: [] });
          }
          return Response.json({
            total: 1,
            limit: 30,
            offset: 0,
            truncated: false,
            items: [sampleBackupLog],
          });
        }
        return Response.json({}, { status: 404 });
      }),
    );

    render(
      <ToastProvider>
        <AppLogsManager />
      </ToastProvider>,
    );

    expect(await screen.findByText(sampleBackupLog.summary)).toBeInTheDocument();
    expect(screen.getByText("×3")).toBeInTheDocument();
    expect(screen.getByLabelText("模块分类")).toHaveValue("backup");
    expect(seenUrls.some((u) => u.includes("/api/v1/admin/logs?") && u.includes("catalog=backup"))).toBe(true);

    // Expanding native <details> shows the raw error string.
    fireEvent.click(screen.getByText("查看原始详情"));
    expect(screen.getByText(sampleBackupLog.detail)).toBeInTheDocument();

    // Switching level filter to warn updates query and renders filtered empty state.
    fireEvent.change(screen.getByLabelText("日志级别"), { target: { value: "warn" } });
    expect(await screen.findByText("当前筛选条件下没有日志")).toBeInTheDocument();
    expect(navMocks.replace).toHaveBeenCalledWith("/admin/logs?catalog=backup&level=warn", { scroll: false });

    // Clicking reset clears filters cleanly.
    fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
    await waitFor(() => {
      expect(navMocks.replace).toHaveBeenCalledWith("/admin/logs", { scroll: false });
    });
  });

  it("renders a subtle clickable 1-hour alert link when recent catalog anomalies exist and stays hidden when empty", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          windowMinutes: 60,
          items: [{ catalog: "backup", errorCount: 2, warnCount: 1, latestAtMs: 1798464000000 }],
        }),
      ),
    );

    const { rerender } = render(<CatalogLogAlert catalog="backup" />);
    const link = await screen.findByRole("link", { name: /近 1 小时有 3 条异常日志/ });
    expect(link).toHaveAttribute("href", "/admin/logs?catalog=backup");

    // Different catalog with no recent errors renders nothing.
    rerender(<CatalogLogAlert catalog="scan" />);
    await waitFor(() => {
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
    });
  });
});
