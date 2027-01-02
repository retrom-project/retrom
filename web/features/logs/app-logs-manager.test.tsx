import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

const secondBackupLog = {
  id: 41,
  catalog: "backup" as const,
  level: "error" as const,
  eventCode: "upload_failed",
  summary: "文件备份上传失败（demo.gba）：S3 远端请求超时",
  detail: "upload chunk 0 of games/g1/f1: context deadline exceeded",
  targetKey: "games/g1/f1",
  repeatCount: 1,
  firstSeenAtMs: 1798462000000,
  lastSeenAtMs: 1798462000000,
};

afterEach(() => {
  cleanup();
  navMocks.search = new URLSearchParams("catalog=backup");
  navMocks.replace.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AppLogsManager & CatalogLogAlert", () => {
  it("opens right-side detail drawer without expanding table cells, supports prev/next navigation, and filters cleanly", async () => {
    const seenUrls: string[] = [];
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
        seenUrls.push(url);
        if (url.includes("/api/v1/admin/logs/summary")) {
          return Response.json({
            windowMinutes: 60,
            items: [
              { catalog: "backup", errorCount: 2, warnCount: 0, latestAtMs: 1798464000000 },
              { catalog: "scan", errorCount: 0, warnCount: 1, latestAtMs: 1798463500000 },
            ],
          });
        }
        if (url.includes("/api/v1/admin/logs")) {
          if (url.includes("level=warn")) {
            return Response.json({ total: 0, limit: 30, offset: 0, truncated: false, items: [] });
          }
          return Response.json({
            total: 2,
            limit: 30,
            offset: 0,
            truncated: false,
            items: [sampleBackupLog, secondBackupLog],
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
    const catalogSelect = screen.getByLabelText("模块分类");
    expect(catalogSelect).toHaveValue("backup");
    expect(within(catalogSelect).getByRole("option", { name: "语义检索" })).toHaveValue("search");
    expect(seenUrls.some((u) => u.includes("/api/v1/admin/logs?") && u.includes("catalog=backup"))).toBe(true);

    // Raw detail is NOT rendered inline in the table before opening the drawer.
    expect(screen.queryByText(sampleBackupLog.detail)).not.toBeInTheDocument();

    // Clicking "详情" opens the right-side detail sheet.
    const detailButtons = screen.getAllByRole("button", { name: "详情" });
    fireEvent.click(detailButtons[0]);

    const dialog = await screen.findByRole("dialog", { name: "日志详情" });
    expect(within(dialog).getByText(sampleBackupLog.detail)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "上一条" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "下一条" })).toBeEnabled();

    // Copy detail button copies structured payload.
    fireEvent.click(within(dialog).getByRole("button", { name: "复制详情" }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    expect(writeText.mock.calls[0][0]).toContain("connection refused");

    // Stepping to next entry updates drawer content cleanly.
    fireEvent.click(within(dialog).getByRole("button", { name: "下一条" }));
    expect(within(dialog).getByText(secondBackupLog.detail)).toBeInTheDocument();
    expect(within(dialog).getByText(secondBackupLog.targetKey)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "上一条" })).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: "下一条" })).toBeDisabled();

    // Closing drawer hides the dialog.
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }));
    expect(screen.queryByRole("dialog", { name: "日志详情" })).not.toBeInTheDocument();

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
          items: [
            { catalog: "backup", errorCount: 2, warnCount: 1, latestAtMs: 1798464000000 },
            { catalog: "search", errorCount: 1, warnCount: 0, latestAtMs: 1798464000000 },
          ],
        }),
      ),
    );

    const { rerender } = render(<CatalogLogAlert catalog="backup" />);
    const link = await screen.findByRole("link", { name: /近 1 小时有 3 条异常日志/ });
    expect(link).toHaveAttribute("href", "/admin/logs?catalog=backup");

    rerender(<CatalogLogAlert catalog="search" />);
    const searchLink = await screen.findByRole("link", { name: /近 1 小时有 1 条异常日志/ });
    expect(searchLink).toHaveAttribute("href", "/admin/logs?catalog=search");

    rerender(<CatalogLogAlert catalog="scan" />);
    await waitFor(() => {
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
    });
  });
});
