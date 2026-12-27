import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AuthProvider } from "@/features/auth/auth-provider";
import { ToastProvider } from "@/components/toast-provider";
import { PlayerShell } from "./player-shell";
import { loadProviderRuntime } from "./runtime/provider-dispatcher";
import type { LaunchEnvelopeV1, RuntimeEventV1, RuntimeFinalSnapshotV1, RuntimeHostV1, RuntimeStateV1 } from "./runtime/contract";
import type { SaveDraft } from "./save-drafts";
import { runFixture, runtimeFixture } from "./player-test-fixture";

const replaceMock = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: replaceMock }) }));
vi.mock("./runtime/provider-dispatcher", () => ({ loadProviderRuntime: vi.fn(), reclaimProviderContentCache: vi.fn() }));

function browserStorage() {
  const records = new Map<string, SaveDraft>();
  const db = {
    close: vi.fn(),
    transaction: () => {
      let complete = () => {};
      const tx = {
        oncomplete: null as null | (() => void),
        objectStore: () => ({
          put: (draft: SaveDraft) => { complete = () => { records.set(draft.id, draft); }; return { result: draft.id }; },
          get: (id: string) => ({ result: records.get(id) }),
          delete: (id: string) => { complete = () => { records.delete(id); }; return { result: undefined }; },
        }),
      };
      queueMicrotask(() => { complete(); tx.oncomplete?.(); });
      return tx;
    },
  };
  vi.stubGlobal("indexedDB", {
    open: () => {
      const request = { result: db, onsuccess: null as null | (() => void) };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  });
  return records;
}

type FakeInstance = {
  runtime: ReturnType<typeof runtimeFixture>;
  emit: (event: RuntimeEventV1) => void;
  setState: (next: RuntimeStateV1) => void;
  setAvailable: (value: boolean, revision?: string) => void;
};

function createInstance(checkpointFormat: string, bytes = new Uint8Array([9, 8, 7])): FakeInstance {
  let state: RuntimeStateV1 = "CREATED";
  let available = false;
  let revision = "1";
  const listeners = new Set<(event: RuntimeEventV1) => void>();
  const emit = (event: RuntimeEventV1) => listeners.forEach((listener) => listener(event));
  const runtime = runtimeFixture();
  runtime.getState = () => state;
  runtime.subscribe = (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  runtime.mount = vi.fn(async () => { state = "RUNNING"; });
  runtime.getCheckpointAvailability = () => ({ available, reason: available ? null : "UNCHANGED", revision });
  runtime.checkpoint = vi.fn(async () => ({ format: checkpointFormat, bytes, metadata: { revision } }));
  runtime.acknowledgeCheckpoint = vi.fn(async () => {
    available = false;
    emit({ type: "CHECKPOINT_AVAILABILITY_CHANGED", availability: runtime.getCheckpointAvailability() });
  });
  runtime.exit = vi.fn(async () => { state = "EXITED"; });
  return {
    runtime,
    emit,
    setState: (next) => {
      const previous = state;
      state = next;
      emit({ type: "STATE_CHANGED", previous, state: next });
    },
    setAvailable: (value, nextRevision = revision) => {
      available = value;
      revision = nextRevision;
      emit({ type: "CHECKPOINT_AVAILABILITY_CHANGED", availability: runtime.getCheckpointAvailability() });
    },
  };
}

function createSelfExitFetchMock(run: ReturnType<typeof runFixture>, failFirstUpload: boolean) {
  let saveWrites = 0;
  function handleSaveWrite(method: string) {
    saveWrites++;
    if (method === "POST" && failFirstUpload && saveWrites === 1) {
      return Response.json({ code: "INTERNAL_ERROR", message: "save upload failed" }, { status: 500 });
    }
    return Response.json({ id: "native-save", name: "Game save", slot: null, version: saveWrites, extinfo: run.extinfo });
  }
  return vi.fn(async (input: Request | string, init?: RequestInit) => {
    const path = typeof input === "string" ? input : new URL(input.url).pathname;
    const method = init?.method ?? (typeof input === "string" ? "GET" : input.method);
    if (path === "/api/v1/auth/context") { return Response.json({ user: { id: "owner" }, csrfToken: "fixture-csrf" }); }
    if (path === `/api/v1/runs/${run.id}`) {
      return method === "DELETE" ? new Response(null, { status: 204 }) : Response.json(run);
    }
    if (path === "/api/v1/saves" || path === "/api/v1/saves/native-save") { return handleSaveWrite(method); }
    if (path.endsWith("/events")) { return Response.json({}); }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
}

function setupSelfExitHarness(options: { purpose?: "play" | "review"; failFirstUpload?: boolean } = {}) {
  const { purpose = "play", failFirstUpload = false } = options;
  browserStorage();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(hover: hover) and (pointer: fine)",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  const run = runFixture();
  const envelope = JSON.parse(
    readFileSync(resolve(process.cwd(), "../api/runtime-provider/v1/fixtures/valid/game-save-restore.json"), "utf8"),
  ) as LaunchEnvelopeV1;
  run.envelope = { ...envelope, restore: null };
  run.purpose = purpose;
  run.extinfo.checkpointFormat = "fixture-state-v1";
  const instances: FakeInstance[] = [];
  const launches: { envelope: LaunchEnvelopeV1; host: RuntimeHostV1 }[] = [];
  vi.mocked(loadProviderRuntime).mockImplementation(async (env, host) => {
    const created = createInstance(run.extinfo.checkpointFormat);
    instances.push(created);
    launches.push({ envelope: env as LaunchEnvelopeV1, host });
    return created.runtime;
  });
  const fetchMock = createSelfExitFetchMock(run, failFirstUpload);
  vi.stubGlobal("fetch", fetchMock);
  const view = render(
    <AuthProvider>
      <ToastProvider>
        <PlayerShell runId={run.id} returnTo="/library" contentLoading="ON_DEMAND" />
      </ToastProvider>
    </AuthProvider>,
  );
  return { view, run, instances, launches };
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("shows ended dialog with restart and no dead cancel when a game self-exits without a final snapshot", async () => {
  const h = setupSelfExitHarness();
  await waitFor(() => expect(h.instances).toHaveLength(1));

  // Game exits from Title screen with no save snapshot written.
  act(() => {
    h.instances[0].setState("EXITED");
    h.instances[0].emit({ type: "EXIT_REQUESTED" });
  });

  const dialog = await screen.findByRole("alertdialog", { name: "游戏已结束" });
  expect(dialog).toBeVisible();
  expect(within(dialog).queryByRole("button", { name: "取消" })).not.toBeInTheDocument();
  expect(within(dialog).queryByRole("button", { name: "同步存档" })).not.toBeInTheDocument();

  // Pressing Escape must not dismiss the ended dialog onto a black screen.
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.getByRole("alertdialog", { name: "游戏已结束" })).toBeVisible();

  // Restarting cleanly remounts a fresh runtime in the same Run.
  fireEvent.click(screen.getByRole("button", { name: "重新启动游戏" }));
  await waitFor(() => expect(h.instances).toHaveLength(2));
  expect(h.launches[1].envelope.restore).toBeNull();
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

  // Exiting cleanly a second time can still restart again (monotonic restartKey).
  act(() => {
    h.instances[1].setState("EXITED");
    h.instances[1].emit({ type: "EXIT_REQUESTED" });
  });
  await screen.findByRole("alertdialog", { name: "游戏已结束" });
  fireEvent.click(screen.getByRole("button", { name: "重新启动游戏" }));
  await waitFor(() => expect(h.instances).toHaveLength(3));
});

it("restores the latest background-synced native save when restarting after a clean exit without finalSnapshot", async () => {
  const h = setupSelfExitHarness();
  await waitFor(() => expect(h.instances).toHaveLength(1));

  // In-game save triggers background sync and gets acknowledged before Title Exit.
  act(() => { h.instances[0].setAvailable(true, "rev-1"); });
  await waitFor(() => expect(h.instances[0].runtime.acknowledgeCheckpoint).toHaveBeenCalledOnce());

  act(() => {
    h.instances[0].setState("EXITED");
    h.instances[0].emit({ type: "EXIT_REQUESTED" });
  });

  await screen.findByRole("alertdialog", { name: "游戏已结束" });
  expect(screen.getByText(/本次游玩的存档已同步/u)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "重新启动游戏" }));
  await waitFor(() => expect(h.instances).toHaveLength(2));

  const restore = h.launches[1].envelope.restore;
  expect(restore?.kind).toBe("LOCAL");
  const loaded = await h.launches[1].host.loadRestore(restore);
  expect(Array.from(loaded ?? [])).toEqual([9, 8, 7]);
});

it("blocks restart while an exit snapshot draft failed to sync and unlocks restart once retry succeeds", async () => {
  const h = setupSelfExitHarness({ failFirstUpload: true });
  await waitFor(() => expect(h.instances).toHaveLength(1));

  const snapshot: RuntimeFinalSnapshotV1 = {
    checkpoint: { format: h.run.extinfo.checkpointFormat, bytes: new Uint8Array([4, 5, 6]), metadata: { revision: "final" } },
    screenshot: null,
  };
  act(() => {
    h.instances[0].setState("EXITED");
    h.instances[0].emit({ type: "EXIT_REQUESTED", finalSnapshot: snapshot });
  });

  await screen.findByRole("alertdialog", { name: "游戏已结束" });
  expect(screen.queryByRole("button", { name: "重新启动游戏" })).not.toBeInTheDocument();
  const retry = screen.getByRole("button", { name: "重试同步存档" });
  expect(retry).toBeEnabled();

  fireEvent.click(retry);
  const restart = await screen.findByRole("button", { name: "重新启动游戏" });
  expect(screen.queryByRole("button", { name: "取消" })).not.toBeInTheDocument();

  fireEvent.click(restart);
  await waitFor(() => expect(h.instances).toHaveLength(2));
  const loaded = await h.launches[1].host.loadRestore(h.launches[1].envelope.restore);
  expect(Array.from(loaded ?? [])).toEqual([4, 5, 6]);
});

it("shows only exit without restart or cancel when a review session ends itself", async () => {
  const h = setupSelfExitHarness({ purpose: "review" });
  await waitFor(() => expect(h.instances).toHaveLength(1));

  act(() => {
    h.instances[0].setState("EXITED");
    h.instances[0].emit({ type: "EXIT_REQUESTED" });
  });

  await screen.findByRole("alertdialog", { name: "游戏已结束" });
  expect(screen.queryByRole("button", { name: "重新启动游戏" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "取消" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "退出游戏" })).toBeEnabled();
});
