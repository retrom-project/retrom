import {cleanup, fireEvent, render, screen} from "@testing-library/react";
import {afterEach, expect, it, vi} from "vitest";
import {PlayerFeedback} from "./player-feedback";
import type {RuntimeStartupTaskV1} from "./runtime/contract";
import type {StartupTransferSnapshot} from "./startup-task-model";

afterEach(cleanup);

function renderFeedback(overrides: Partial<Parameters<typeof PlayerFeedback>[0]> = {}) {
  return render(
    <PlayerFeedback
      error=""
      state="MOUNTING"
      step="正在初始化运行核心…"
      tasks={[]}
      draft={null}
      status=""
      busy={false}
      preview={null}
      review={false}
      onRetry={() => undefined}
      onRestore={() => undefined}
      onReturn={() => undefined}
      {...overrides}
    />,
  );
}

it("keeps determinate percentage bars untouched without indeterminate transfer text", () => {
  const tasks: RuntimeStartupTaskV1[] = [{
    id: "provider:1",
    kind: "CORE_ASSETS",
    state: "RUNNING",
    progress: {loadedBytes: 5_000_000, totalBytes: 10_000_000},
  }];
  renderFeedback({step: "正在加载运行核心…", tasks});

  const bar = screen.getByRole("progressbar", {name: "核心资源进度"});
  expect(bar).toHaveAttribute("aria-valuenow", "50");
  expect(bar).not.toHaveClass("is-indeterminate");
  expect(bar.querySelectorAll(".player-startup-cell.is-filled")).toHaveLength(5);
  expect(screen.getByText("正在加载运行核心…")).toBeInTheDocument();
  expect(screen.queryByText(/已下载/u)).toBeNull();
});

it("avoids flashing 0 B on warm-cache indeterminate launches", () => {
  const zeroTasks: RuntimeStartupTaskV1[] = [{
    id: "provider:2",
    kind: "CORE_INITIALIZATION",
    state: "RUNNING",
    progress: {loadedBytes: 0, totalBytes: null},
  }];
  const {rerender} = renderFeedback({tasks: zeroTasks});
  const bar = screen.getByRole("progressbar", {name: "核心初始化进度"});
  expect(bar).toHaveClass("is-indeterminate");
  expect(bar).toHaveAttribute("aria-valuetext", "进度未知，正在处理");
  expect(screen.getByText("正在初始化运行核心…")).toBeInTheDocument();
  expect(screen.queryByText(/已下载/u)).toBeNull();

  rerender(
    <PlayerFeedback
      error=""
      state="MOUNTING"
      step="正在初始化运行核心…"
      tasks={[{id: "provider:2", kind: "CORE_INITIALIZATION", state: "RUNNING", progress: null}]}
      draft={null}
      status=""
      busy={false}
      preview={null}
      review={false}
      onRetry={() => undefined}
      onRestore={() => undefined}
      onReturn={() => undefined}
    />,
  );
  expect(screen.queryByText(/已下载/u)).toBeNull();
});

it("keeps indeterminate animation while displaying live downloaded bytes and smoothed speed", () => {
  const tasks: RuntimeStartupTaskV1[] = [
    {id: "provider:1", kind: "CONTENT_MOUNT", state: "COMPLETED", progress: null},
    {id: "provider:2", kind: "CORE_INITIALIZATION", state: "RUNNING", progress: {loadedBytes: 524_288, totalBytes: null}},
  ];
  const initialTransfer: StartupTransferSnapshot = {
    taskId: "provider:2",
    kind: "CORE_INITIALIZATION",
    loadedBytes: 524_288,
    rateBps: null,
  };
  const {rerender} = renderFeedback({tasks, startupTransfer: initialTransfer});

  const bar = screen.getByRole("progressbar", {name: "核心初始化进度"});
  expect(bar).toHaveClass("is-indeterminate");
  expect(bar).not.toHaveAttribute("aria-valuenow");
  expect(bar.querySelectorAll(".player-startup-cell.is-filled")).toHaveLength(0);
  expect(bar).toHaveAttribute("aria-valuetext", "进度未知，已下载 512 KB");
  expect(screen.getByText("核心初始化中")).toBeInTheDocument();
  expect(screen.getByText("已下载 512 KB")).toBeInTheDocument();

  const steadyTransfer: StartupTransferSnapshot = {
    taskId: "provider:2",
    kind: "CORE_INITIALIZATION",
    loadedBytes: 25_794_969,
    rateBps: 3_984_589,
  };
  rerender(
    <PlayerFeedback
      error=""
      state="MOUNTING"
      step="正在初始化运行核心…"
      tasks={[
        tasks[0],
        {...tasks[1], progress: {loadedBytes: 25_794_969, totalBytes: null}},
      ]}
      startupTransfer={steadyTransfer}
      draft={null}
      status=""
      busy={false}
      preview={null}
      review={false}
      onRetry={() => undefined}
      onRestore={() => undefined}
      onReturn={() => undefined}
    />,
  );

  expect(bar).toHaveClass("is-indeterminate");
  expect(bar).toHaveAttribute("aria-valuetext", "进度未知，已下载 24.6 MB (3.8 MB/s)");
  expect(screen.getByText("已下载 24.6 MB (3.8 MB/s)")).toBeInTheDocument();
});

it("pairs CONTENT_NETWORK waiting cleanly with downloaded bytes and hides speed until restored", () => {
  const tasks: RuntimeStartupTaskV1[] = [{
    id: "provider:2",
    kind: "CORE_INITIALIZATION",
    state: "RUNNING",
    progress: {loadedBytes: 25_794_969, totalBytes: null},
  }];
  const transfer: StartupTransferSnapshot = {
    taskId: "provider:2",
    kind: "CORE_INITIALIZATION",
    loadedBytes: 25_794_969,
    rateBps: 3_984_589,
  };
  const {rerender} = renderFeedback({tasks, startupTransfer: transfer, networkWaiting: true});

  expect(screen.getByText("已下载 24.6 MB")).toBeInTheDocument();
  expect(screen.queryByText(/MB\/s/u)).toBeNull();
  expect(screen.getByText("网络连接中断，正在重新连接…")).toBeInTheDocument();

  rerender(
    <PlayerFeedback
      error=""
      state="MOUNTING"
      step="正在初始化运行核心…"
      tasks={[{...tasks[0], state: "COMPLETED"}]}
      startupTransfer={null}
      networkWaiting={false}
      draft={null}
      status=""
      busy={false}
      preview={null}
      review={false}
      onRetry={() => undefined}
      onRestore={() => undefined}
      onReturn={() => undefined}
    />,
  );

  const bar = screen.getByRole("progressbar", {name: "核心初始化进度"});
  expect(bar).not.toHaveClass("is-indeterminate");
  expect(bar).toHaveAttribute("aria-valuenow", "100");
  expect(screen.queryByText("网络连接中断，正在重新连接…")).toBeNull();
  expect(screen.queryByText(/已下载/u)).toBeNull();
});

it("renders retry and optional on-demand switch actions on fatal startup errors", () => {
  const onRetryStartup = vi.fn();
  const onSwitchToOnDemand = vi.fn();
  const onReturn = vi.fn();
  renderFeedback({
    error: "下载超时",
    state: "FAILED",
    onRetryStartup,
    onSwitchToOnDemand,
    onReturn,
  });

  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  fireEvent.click(screen.getByRole("button", { name: "切回按需加载" }));
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  expect(onRetryStartup).toHaveBeenCalledOnce();
  expect(onSwitchToOnDemand).toHaveBeenCalledOnce();
  expect(onReturn).toHaveBeenCalledOnce();
});
