import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { StrictMode } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type {
  PlayerRuntimeV1,
  RuntimeEventV1,
  RuntimeStateV1,
} from "./runtime/contract";
import { api } from "@/lib/api/client";
import { loadProviderRuntime } from "./runtime/provider-dispatcher";
import { runFixture, runtimeFixture } from "./player-test-fixture";
import { formatStartupTransfer, STARTUP_RATE_STALL_MS } from "./startup-task-model";
import { PlayerNetworkNotice } from "./player-shell";
import { usePlayerSession } from "./use-player-session";

vi.mock("./runtime/provider-dispatcher", () => ({
  loadProviderRuntime: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({
  api: { POST: vi.fn(async () => ({ data: {} })) },
}));
beforeEach(() => vi.clearAllMocks());

function runningRuntime() {
  let state: RuntimeStateV1 = "CREATED";
  const instance = runtimeFixture();
  instance.getState = () => state;
  instance.mount = vi.fn(async () => {
    state = "RUNNING";
  });
  instance.exit = vi.fn(async () => {
    state = "EXITED";
  });
  return instance;
}

function sessionRun() {
  const run = runFixture();
  run.envelope = JSON.parse(
    readFileSync(
      resolve(
        process.cwd(),
        "../api/runtime-provider/v1/fixtures/valid/checkpoint-restore.json",
      ),
      "utf8",
    ),
  ) as typeof run.envelope;
  return run;
}

type SessionProps = {
  run: ReturnType<typeof runFixture>;
  userId: string;
  onSnapshot: Parameters<typeof usePlayerSession>[4];
  onNativeChange?: Parameters<typeof usePlayerSession>[1];
  restore?: Parameters<typeof usePlayerSession>[3];
  startAllowed?: boolean;
};
function Session({
  run,
  userId,
  onSnapshot,
  onNativeChange = () => undefined,
  restore = null,
  startAllowed = true,
}: SessionProps) {
  const { mount, state, error, networkWaiting, slowLoading, startupTransfer } = usePlayerSession(
    run,
    onNativeChange,
    () => undefined,
    restore,
    onSnapshot,
    userId,
    "ON_DEMAND",
    async () => {},
    startAllowed,
  );
  return (
    <div ref={mount}>
      {state}
      {error ? <p role="alert">{error}</p> : null}
      {networkWaiting ? <p>network-waiting</p> : null}
      {slowLoading ? <p>slow-loading</p> : null}
      {startupTransfer ? <p data-testid="startup-transfer">{formatStartupTransfer(startupTransfer.loadedBytes, startupTransfer.rateBps)}</p> : null}
    </div>
  );
}

it.each([true, false])("shows a useful failure and never replaces native evidence with the rejected mount code: native=%s", async native => {
  let receive: (event: RuntimeEventV1) => void = () => undefined;
  const instance = runtimeFixture("FAILED");
  instance.subscribe = listener => {receive = listener; return () => undefined;};
  instance.mount = async () => {
    receive({type: "FATAL_ERROR", failure: {code: "PLAYER_CONTENT_REJECTED", category: "CONTENT", phase: "STARTUP", retryable: false,
      diagnostics: [
        ...(native ? [{source: "CORE" as const, message: "Required ROM program.bin is missing"}] : []),
        {source: "RUNTIME", message: "PLAYER_CONTENT_REJECTED"},
        {source: "RUNTIME", message: "at start ([URL])"},
      ]}});
    throw new Error("PLAYER_CONTENT_REJECTED");
  };
  vi.mocked(loadProviderRuntime).mockResolvedValue(instance);
  const view = render(<Session run={sessionRun()} userId="owner-a" onSnapshot={async () => undefined} />);
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("核心无法加载游戏文件，请检查游戏内容和运行配置。");
  if (native) {expect(alert).toHaveTextContent("program.bin");}
  expect(alert).not.toHaveTextContent("PLAYER_CONTENT_REJECTED");
  expect(alert).not.toHaveTextContent("at start");
  view.unmount();
});

it("reports one actionable fatal diagnostic in the parent console and keeps the player failure message", async () => {
  let receive: (event: RuntimeEventV1) => void = () => undefined;
  const instance = runningRuntime();
  instance.subscribe = listener => {receive = listener; return () => undefined;};
  vi.mocked(loadProviderRuntime).mockResolvedValue(instance);
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    render(<Session run={sessionRun()} userId="owner-a" onSnapshot={async () => undefined} />);
    await waitFor(() => expect(instance.mount).toHaveBeenCalledOnce());
    const failure = {code: "RUNTIME_FAILED", category: "CORE", phase: "PLAYING", retryable: false,
      diagnostics: [
        {source: "RUNTIME", message: "Unexpected opcode in script.kcs at PC 0x12ab"},
        {source: "RUNTIME", message: "at EventRunner.tick ([URL])"},
        {source: "RUNTIME", message: "GET /api/v1/saves/private-save?ticket=PRIVATE_URL"},
        {source: "RUNTIME", message: "Download failed for /download?key=PRIVATE_RELATIVE_URL"},
        {source: "RUNTIME", message: "Authorization: Bearer PRIVATE_TOKEN"},
        {source: "RUNTIME", message: '{"cookie":"PRIVATE_COOKIE","saveData":"PRIVATE_SAVE"}'},
      ],
      request: {body: "PRIVATE_REQUEST"},
    } as const;
    const host = vi.mocked(loadProviderRuntime).mock.lastCall![1];
    act(() => {
      const diagnostic = {code: failure.code, message: JSON.stringify(failure)};
      host.reportDiagnostic(diagnostic);
      receive({type: "FATAL_ERROR", failure});
      host.reportDiagnostic(diagnostic);
      receive({type: "FATAL_ERROR", failure});
    });
    expect(screen.getByRole("alert")).toHaveTextContent("运行核心发生错误，请返回后重试。");
    expect(screen.getByRole("alert")).not.toHaveTextContent("Unexpected opcode");
    expect(consoleError).toHaveBeenCalledOnce();
    const output = consoleError.mock.calls.flat().join("\n");
    expect(output).toContain("RUNTIME_FAILED");
    expect(output).toContain("PLAYING");
    expect(output).toContain("CORE");
    expect(output).toContain("Unexpected opcode in script.kcs at PC 0x12ab");
    expect(output).toContain("at EventRunner.tick ([URL])");
    expect(output).not.toMatch(/PRIVATE_|\/api\/v1\/saves/u);
  } finally {
    consoleError.mockRestore();
  }
});

it("waits for landscape before loading a provider and keeps a completed session across rotations", async () => {
  const instance = runningRuntime();
  vi.mocked(loadProviderRuntime).mockResolvedValue(instance);
  const props = {run: sessionRun(), userId: "owner-a", onSnapshot: vi.fn(async () => undefined)};
  const view = render(<Session {...props} startAllowed={false} />);
  await act(async () => {});
  expect(loadProviderRuntime).not.toHaveBeenCalled();
  view.rerender(<Session {...props} startAllowed />);
  await waitFor(() => expect(instance.mount).toHaveBeenCalledOnce());
  view.rerender(<Session {...props} startAllowed={false} />);
  view.rerender(<Session {...props} startAllowed />);
  expect(loadProviderRuntime).toHaveBeenCalledOnce();
  expect(instance.exit).not.toHaveBeenCalled();
  view.unmount();
});

it("cancels an unfinished start on portrait and never saves or mounts a late provider", async () => {
  const late = runningRuntime(), active = runningRuntime();
  let finish!: (value: PlayerRuntimeV1) => void;
  vi.mocked(loadProviderRuntime).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(active);
  const props = {run: sessionRun(), userId: "owner-a", onSnapshot: vi.fn(async () => undefined)};
  const view = render(<Session {...props} startAllowed />);
  await waitFor(() => expect(loadProviderRuntime).toHaveBeenCalledOnce());
  view.rerender(<Session {...props} startAllowed={false} />);
  await act(async () => { finish(late); });
  expect(late.mount).not.toHaveBeenCalled();
  expect(late.exit).toHaveBeenCalledOnce();
  expect(props.onSnapshot).not.toHaveBeenCalled();
  view.rerender(<Session {...props} startAllowed />);
  await waitFor(() => expect(active.mount).toHaveBeenCalledOnce());
  view.unmount();
});

it("keeps the mounted runtime when callbacks and runtime events rerender the player", async () => {
  const instance = runningRuntime();
  let receive: (event: RuntimeEventV1) => void = () => undefined;
  instance.subscribe = (listener) => {
    receive = listener;
    return () => undefined;
  };
  vi.mocked(loadProviderRuntime).mockResolvedValue(instance);
  const run = sessionRun();
  const onSnapshot = vi.fn(async () => undefined);
  const view = render(
    <Session run={run} userId="owner-a" onSnapshot={onSnapshot} />,
  );
  await waitFor(() => expect(instance.mount).toHaveBeenCalledOnce());
  const newerCallback = vi.fn();
  view.rerender(
    <Session
      run={run}
      userId="owner-a"
      onSnapshot={onSnapshot}
      onNativeChange={newerCallback}
    />,
  );
  act(() =>
    receive({
      type: "CHECKPOINT_AVAILABILITY_CHANGED",
      availability: {
        available: true,
        reason: null,
        revision: "newer",
      },
    }),
  );
  expect(newerCallback).toHaveBeenCalledWith(instance);
  expect(loadProviderRuntime).toHaveBeenCalledOnce();
  expect(instance.exit).not.toHaveBeenCalled();
  view.unmount();
  await waitFor(() => expect(instance.exit).toHaveBeenCalledOnce());
});

it("disposes a late StrictMode provider without mounting over the active instance", async () => {
  const late = runningRuntime();
  const active = runningRuntime();
  let finish: (runtime: PlayerRuntimeV1) => void = () => undefined;
  vi.mocked(loadProviderRuntime)
    .mockImplementationOnce(
      () =>
        new Promise((resolveRuntime) => {
          finish = resolveRuntime;
        }),
    )
    .mockResolvedValueOnce(active);
  const view = render(
    <StrictMode>
      <Session
        run={sessionRun()}
        userId="owner-a"
        onSnapshot={async () => undefined}
      />
    </StrictMode>,
  );
  await waitFor(() => expect(active.mount).toHaveBeenCalledOnce());
  await act(async () => {
    finish(late);
  });
  expect(late.mount).not.toHaveBeenCalled();
  expect(late.exit).toHaveBeenCalledOnce();
  expect(active.getState()).toBe("RUNNING");
  view.unmount();
  await waitFor(() => expect(active.exit).toHaveBeenCalledOnce());
});

it("exports teardown through the original owner's callback before a new owner mounts", async () => {
  const first = runningRuntime();
  const next = runningRuntime();
  vi.mocked(loadProviderRuntime)
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(next);
  const run = sessionRun();
  const originalOwner = vi.fn(async () => undefined);
  const otherOwner = vi.fn(async () => undefined);
  const view = render(
    <Session run={run} userId="owner-a" onSnapshot={originalOwner} />,
  );
  await waitFor(() => expect(first.mount).toHaveBeenCalledOnce());
  expect(vi.mocked(loadProviderRuntime).mock.lastCall?.[1]).toMatchObject({storageOwner: "owner-a"});
  view.rerender(<Session run={run} userId="owner-b" onSnapshot={otherOwner} />);
  await waitFor(() => expect(next.mount).toHaveBeenCalledOnce());
  expect(vi.mocked(loadProviderRuntime).mock.lastCall?.[1]).toMatchObject({storageOwner: "owner-b"});
  expect(originalOwner).toHaveBeenCalledOnce();
  expect(otherOwner).not.toHaveBeenCalled();
  expect(first.exit).toHaveBeenCalledOnce();
  view.unmount();
  await waitFor(() => expect(next.exit).toHaveBeenCalledOnce());
});

it("shows a network wait while content reads retry and clears it on recovery or failure", async () => {
  const instance = runningRuntime();
  let receive: (event: RuntimeEventV1) => void = () => undefined;
  instance.subscribe = listener => {receive = listener; return () => undefined;};
  vi.mocked(loadProviderRuntime).mockResolvedValue(instance);
  const view = render(<Session run={sessionRun()} userId="owner-a" onSnapshot={vi.fn(async () => undefined)} />);
  await waitFor(() => expect(instance.mount).toHaveBeenCalledOnce());
  act(() => receive({type: "CONTENT_NETWORK", state: "WAITING"}));
  expect(screen.getByText("network-waiting")).toBeInTheDocument();
  act(() => receive({type: "CONTENT_NETWORK", state: "RESTORED"}));
  expect(screen.queryByText("network-waiting")).toBeNull();
  act(() => receive({type: "CONTENT_NETWORK", state: "WAITING"}));
  act(() => receive({type: "FATAL_ERROR", failure: {code: "PLAYER_CONTENT_REJECTED", category: "NETWORK", phase: "PLAYING", retryable: false,
    diagnostics: []}}));
  expect(screen.queryByText("network-waiting")).toBeNull();
  expect(instance.exit).not.toHaveBeenCalled();
  view.unmount();
});

it("tracks CONTENT_LOADING slow on-demand reads and renders a lightweight notice below network outage priority", async () => {
  const instance = runningRuntime();
  let receive: (event: RuntimeEventV1) => void = () => undefined;
  instance.subscribe = listener => {receive = listener; return () => undefined;};
  vi.mocked(loadProviderRuntime).mockResolvedValue(instance);
  const view = render(<Session run={sessionRun()} userId="owner-a" onSnapshot={vi.fn(async () => undefined)} />);
  await waitFor(() => expect(instance.mount).toHaveBeenCalledOnce());

  act(() => receive({type: "CONTENT_LOADING", state: "LOADING"}));
  expect(screen.getByText("slow-loading")).toBeInTheDocument();
  act(() => receive({type: "CONTENT_LOADING", state: "IDLE"}));
  expect(screen.queryByText("slow-loading")).toBeNull();

  act(() => receive({type: "CONTENT_LOADING", state: "LOADING"}));
  act(() => receive({type: "FATAL_ERROR", failure: {code: "PLAYER_CONTENT_REJECTED", category: "NETWORK", phase: "PLAYING", retryable: false,
    diagnostics: []}}));
  expect(screen.queryByText("slow-loading")).toBeNull();
  view.unmount();

  const notice = render(<PlayerNetworkNotice waiting={false} slowLoading={true} state="MOUNTING" />);
  expect(screen.queryByTestId("player-slow-loading")).toBeNull();

  notice.rerender(<PlayerNetworkNotice waiting={false} slowLoading={true} state="RUNNING" />);
  expect(screen.getByTestId("player-slow-loading")).toHaveTextContent("正在加载资源…");
  expect(screen.getByRole("status")).not.toHaveClass("is-hud-visible");

  notice.rerender(<PlayerNetworkNotice waiting={false} slowLoading={true} state="RUNNING" hudVisible={true} />);
  expect(screen.getByRole("status")).toHaveClass("is-hud-visible");

  notice.rerender(<PlayerNetworkNotice waiting={true} slowLoading={true} state="RUNNING" />);
  expect(screen.queryByTestId("player-slow-loading")).toBeNull();
  expect(screen.getByText("网络连接中断，正在重新连接…")).toBeInTheDocument();

  notice.rerender(<PlayerNetworkNotice waiting={false} slowLoading={false} state="RUNNING" />);
  expect(screen.queryByTestId("player-slow-loading")).toBeNull();
  notice.unmount();
});

it("tracks live indeterminate startup bytes, smooths speed, clears speed on stall/network wait, and resets on ready", async () => {
  let state: RuntimeStateV1 = "CREATED";
  let receive: (event: RuntimeEventV1) => void = () => undefined;
  let resolveMount!: () => void;
  const instance = runtimeFixture();
  instance.getState = () => state;
  instance.subscribe = listener => {receive = listener; return () => undefined;};
  instance.mount = vi.fn(() => new Promise<void>(resolve => {
    resolveMount = () => {state = "RUNNING"; resolve();};
  }));
  instance.exit = vi.fn(async () => {state = "EXITED";});
  vi.mocked(loadProviderRuntime).mockResolvedValue(instance);

  vi.useFakeTimers();
  let now = 1_000;
  const perfNow = vi.spyOn(performance, "now").mockImplementation(() => now);
  try {
    const view = render(<Session run={sessionRun()} userId="owner-a" onSnapshot={vi.fn(async () => undefined)} />);
    await act(async () => {await Promise.resolve();});
    await act(async () => {await Promise.resolve();});
    expect(instance.mount).toHaveBeenCalledOnce();

    // First indeterminate byte update shows bytes without an unstable rate.
    act(() => receive({
      type: "LOAD_TASK",
      task: {id: "provider:1", kind: "CORE_INITIALIZATION", state: "RUNNING", progress: {loadedBytes: 524_288, totalBytes: null}},
    }));
    expect(screen.getByTestId("startup-transfer")).toHaveTextContent("已下载 512 KB");

    // 500ms later: +2 MiB -> 4.0 MB/s.
    now = 1_500;
    act(() => receive({
      type: "LOAD_TASK",
      task: {id: "provider:1", kind: "CORE_INITIALIZATION", state: "RUNNING", progress: {loadedBytes: 2_621_440, totalBytes: null}},
    }));
    expect(screen.getByTestId("startup-transfer")).toHaveTextContent("已下载 2.5 MB (4.0 MB/s)");

    // Stall timer drops stale speed while keeping downloaded byte count.
    now = 1_500 + STARTUP_RATE_STALL_MS;
    act(() => {vi.advanceTimersByTime(STARTUP_RATE_STALL_MS);});
    expect(screen.getByTestId("startup-transfer")).toHaveTextContent("已下载 2.5 MB");
    expect(screen.getByTestId("startup-transfer").textContent).not.toContain("/s");

    // Resuming + CONTENT_NETWORK WAITING hides speed and shows waiting state cleanly.
    now = 5_000;
    act(() => receive({
      type: "LOAD_TASK",
      task: {id: "provider:1", kind: "CORE_INITIALIZATION", state: "RUNNING", progress: {loadedBytes: 3_670_016, totalBytes: null}},
    }));
    now = 5_500;
    act(() => receive({
      type: "LOAD_TASK",
      task: {id: "provider:1", kind: "CORE_INITIALIZATION", state: "RUNNING", progress: {loadedBytes: 5_767_168, totalBytes: null}},
    }));
    expect(screen.getByTestId("startup-transfer")).toHaveTextContent("已下载 5.5 MB (4.0 MB/s)");

    act(() => receive({type: "CONTENT_NETWORK", state: "WAITING"}));
    expect(screen.getByText("network-waiting")).toBeInTheDocument();
    expect(screen.getByTestId("startup-transfer")).toHaveTextContent("已下载 5.5 MB");
    expect(screen.getByTestId("startup-transfer").textContent).not.toContain("/s");

    // Reaching RUNNING clears the startup transfer readout.
    await act(async () => {
      receive({type: "CONTENT_NETWORK", state: "RESTORED"});
      receive({
        type: "LOAD_TASK",
        task: {id: "provider:1", kind: "CORE_INITIALIZATION", state: "COMPLETED", progress: {loadedBytes: 5_767_168, totalBytes: null}},
      });
      resolveMount();
      await Promise.resolve();
    });
    expect(screen.queryByTestId("startup-transfer")).toBeNull();
    view.unmount();
  } finally {
    perfNow.mockRestore();
    vi.useRealTimers();
  }
});

it("tears down review sessions on restore without exporting over preview or emitting save-failure notices", async () => {
  const first = runningRuntime();
  const next = runningRuntime();
  const exportSpy = vi.spyOn(first, "checkpoint");
  first.exit = vi.fn(async () => {
    throw new Error("RUNTIME_FAILED");
  });
  vi.mocked(loadProviderRuntime)
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(next);
  const run = { ...sessionRun(), purpose: "review" as const };
  const onSnapshot = vi.fn(async () => undefined);
  const failures: Event[] = [];
  const onSaveFailure = (event: Event) => { failures.push(event); };
  window.addEventListener("retrom:save-failure", onSaveFailure);
  try {
    const view = render(<Session run={run} userId="admin" onSnapshot={onSnapshot} />);
    await waitFor(() => expect(first.mount).toHaveBeenCalledOnce());
    const preview = {
      checkpoint: {
        format: run.extinfo.checkpointFormat,
        bytes: new Uint8Array([1, 2, 3]),
        metadata: {},
      },
      screenshot: null,
    };
    view.rerender(<Session run={run} userId="admin" onSnapshot={onSnapshot} restore={preview} />);
    await waitFor(() => expect(next.mount).toHaveBeenCalledOnce());
    await waitFor(() => expect(first.exit).toHaveBeenCalledOnce());
    expect(exportSpy).not.toHaveBeenCalled();
    expect(onSnapshot).not.toHaveBeenCalled();
    expect(failures).toHaveLength(0);
    view.unmount();
    await waitFor(() => expect(next.exit).toHaveBeenCalledOnce());
  } finally {
    window.removeEventListener("retrom:save-failure", onSaveFailure);
  }
});

it("reports real play-mode unmount save failures but ignores post-save exit errors", async () => {
  const first = runningRuntime();
  const second = runningRuntime();
  first.exit = vi.fn(async () => {
    throw new Error("RUNTIME_FAILED");
  });
  vi.mocked(loadProviderRuntime)
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(second);
  const failures: string[] = [];
  const onSaveFailure = (event: Event) => {
    if (event instanceof CustomEvent && event.detail && typeof event.detail.message === "string") {
      failures.push(event.detail.message);
    }
  };
  window.addEventListener("retrom:save-failure", onSaveFailure);
  try {
    const okSnapshot = vi.fn(async () => undefined);
    const viewA = render(<Session run={sessionRun()} userId="owner-a" onSnapshot={okSnapshot} />);
    await waitFor(() => expect(first.mount).toHaveBeenCalledOnce());
    viewA.unmount();
    await waitFor(() => expect(first.exit).toHaveBeenCalledOnce());
    expect(okSnapshot).toHaveBeenCalledOnce();
    expect(failures).toEqual([]);

    const failingSnapshot = vi.fn(async () => {
      throw new Error("退出存档尚未同步");
    });
    const viewB = render(<Session run={sessionRun()} userId="owner-a" onSnapshot={failingSnapshot} />);
    await waitFor(() => expect(second.mount).toHaveBeenCalledOnce());
    viewB.unmount();
    await waitFor(() => expect(failures).toEqual(["退出存档尚未同步"]));
    expect(second.exit).toHaveBeenCalledOnce();
  } finally {
    window.removeEventListener("retrom:save-failure", onSaveFailure);
  }
});

it("keeps running state without calling pause when a non-pausable runtime returns to RUNNING while blocked", async () => {
  let state: RuntimeStateV1 = "CREATED";
  let receive: (event: RuntimeEventV1) => void = () => undefined;
  const instance = runtimeFixture("CREATED");
  instance.getState = () => state;
  instance.getCapabilities = () => ({ ...runtimeFixture().getCapabilities(), pause: false });
  instance.subscribe = (listener) => { receive = listener; return () => undefined; };
  instance.mount = vi.fn(async () => { state = "RUNNING"; });
  instance.pause = vi.fn(async () => { throw new Error("PLAYER_RUNTIME_CAPABILITY_UNSUPPORTED"); });
  instance.exit = vi.fn(async () => { state = "EXITED"; });
  vi.mocked(loadProviderRuntime).mockResolvedValue(instance);

  const props = { run: sessionRun(), userId: "owner-a", onSnapshot: vi.fn(async () => undefined) };
  const view = render(<Session {...props} startAllowed />);
  await waitFor(() => expect(instance.mount).toHaveBeenCalledOnce());
  expect(view.container.textContent).toContain("RUNNING");

  act(() => {
    state = "CHECKPOINTING";
    receive({ type: "STATE_CHANGED", previous: "RUNNING", state: "CHECKPOINTING" });
  });
  expect(view.container.textContent).toContain("CHECKPOINTING");

  view.rerender(<Session {...props} startAllowed={false} />);
  act(() => {
    state = "RUNNING";
    receive({ type: "STATE_CHANGED", previous: "CHECKPOINTING", state: "RUNNING" });
  });
  expect(instance.pause).not.toHaveBeenCalled();
  expect(view.container.textContent).toContain("RUNNING");
  view.unmount();
});

it("keeps startup RUNNING even when POST /api/v1/runs/{runId}/events fails transiently and retries in background", async () => {
  vi.useFakeTimers();
  try {
    const instance = runningRuntime();
    vi.mocked(loadProviderRuntime).mockResolvedValue(instance);
    vi.mocked(api.POST)
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce({ data: undefined, error: { code: "UNAVAILABLE", message: "retry" }, response: new Response(null, { status: 503 }) } as never)
      .mockResolvedValueOnce({ data: {}, response: new Response(null, { status: 200 }) } as never);
    const view = render(<Session run={sessionRun()} userId="owner-a" onSnapshot={async () => undefined} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(instance.mount).toHaveBeenCalledOnce();
    expect(view.container.textContent).toContain("RUNNING");
    expect(within(view.container).queryByRole("alert")).toBeNull();
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(api.POST).toHaveBeenCalledTimes(3);
    expect(within(view.container).queryByRole("alert")).toBeNull();
    view.unmount();
  } finally {
    vi.useRealTimers();
  }
});
