import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AuthProvider } from "@/features/auth/auth-provider";
import { ToastProvider } from "@/components/toast-provider";
import { PlayerShell } from "./player-shell";
import { loadProviderRuntime } from "./runtime/provider-dispatcher";
import type {
  PlayerRuntimeV1,
  RuntimeEventV1,
  RuntimeInputFilterPolicyV1,
  RuntimeStateV1,
} from "./runtime/contract";
import { runFixture, runtimeFixture } from "./player-test-fixture";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("./runtime/provider-dispatcher", () => ({
  loadProviderRuntime: vi.fn(),
  reclaimProviderContentCache: vi.fn(),
}));

const MOBILE_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

function setupMobileEnvironment() {
  let orientationType: OrientationType = "landscape-primary";
  let visibility: DocumentVisibilityState = "visible";
  let fullscreenEl: Element | null = document.documentElement;
  const orientationListeners = new Set<EventListener>();

  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MOBILE_UA);
  Object.defineProperty(window.screen, "orientation", {
    configurable: true,
    value: {
      get type() {
        return orientationType;
      },
      lock: vi.fn(async () => undefined),
      unlock: vi.fn(),
      addEventListener: (_type: string, listener: EventListener) => {
        orientationListeners.add(listener);
      },
      removeEventListener: (_type: string, listener: EventListener) => {
        orientationListeners.delete(listener);
      },
    },
  });
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  vi.spyOn(document, "hasFocus").mockImplementation(() => visibility === "visible");
  Object.defineProperty(document, "fullscreenEnabled", { configurable: true, get: () => true });
  Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => fullscreenEl });
  document.documentElement.requestFullscreen = vi.fn(async () => {
    fullscreenEl = document.documentElement;
    document.dispatchEvent(new Event("fullscreenchange"));
  });
  document.exitFullscreen = vi.fn(async () => {
    fullscreenEl = null;
    document.dispatchEvent(new Event("fullscreenchange"));
  });
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query === "(orientation: landscape)" ? orientationType.startsWith("landscape") : false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );

  return {
    setOrientation(next: OrientationType) {
      orientationType = next;
      for (const listener of orientationListeners) {
        listener(new Event("change"));
      }
      window.dispatchEvent(new Event("orientationchange"));
      window.dispatchEvent(new Event("resize"));
    },
    setVisibility(next: DocumentVisibilityState) {
      visibility = next;
      document.dispatchEvent(new Event("visibilitychange"));
    },
    dropFullscreen() {
      fullscreenEl = null;
      document.dispatchEvent(new Event("fullscreenchange"));
    },
  };
}

function createNonPausableRuntime() {
  let state: RuntimeStateV1 = "CREATED";
  const listeners = new Set<(event: RuntimeEventV1) => void>();
  const policies: Array<RuntimeInputFilterPolicyV1 | null> = [];
  const runtime: PlayerRuntimeV1 = runtimeFixture("CREATED");
  runtime.getState = () => state;
  runtime.getCapabilities = () => ({
    ...runtimeFixture().getCapabilities(),
    pause: false,
    inputFilter: true,
    frameMode: "SAME_ORIGIN_BLANK",
  });
  runtime.getInputCapabilities = () => ({ hostShortcuts: ["MENU"] });
  runtime.subscribe = (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  runtime.mount = vi.fn(async () => {
    state = "RUNNING";
    for (const listener of listeners) {
      listener({ type: "STATE_CHANGED", previous: "MOUNTING", state: "RUNNING" });
    }
  });
  runtime.pause = vi.fn(async () => {
    throw new Error("PLAYER_RUNTIME_CAPABILITY_UNSUPPORTED");
  });
  runtime.resume = vi.fn(async () => {
    throw new Error("PLAYER_RUNTIME_CAPABILITY_UNSUPPORTED");
  });
  runtime.setInputFilter = vi.fn(async (policy) => {
    policies.push(policy);
  });
  runtime.exit = vi.fn(async () => {
    state = "EXITED";
  });
  return { runtime, policies };
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  Reflect.deleteProperty(document, "fullscreenElement");
  Reflect.deleteProperty(document, "fullscreenEnabled");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("handles mobile background/portrait return, fullscreen loss, and touch HUD/menu without calling unsupported pause", async () => {
  const env = setupMobileEnvironment();
  const { runtime, policies } = createNonPausableRuntime();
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
  const envelope = run.envelope as {
    runtime: { capabilities: { pause: boolean; inputFilter: boolean; frameMode: string } };
  };
  envelope.runtime.capabilities.pause = false;
  envelope.runtime.capabilities.inputFilter = true;
  envelope.runtime.capabilities.frameMode = "SAME_ORIGIN_BLANK";

  vi.mocked(loadProviderRuntime).mockResolvedValue(runtime);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: Request | string, init?: RequestInit) => {
      const urlPath = typeof input === "string" ? input : new URL(input.url).pathname;
      const method = init?.method ?? (typeof input === "string" ? "GET" : input.method);
      if (urlPath === "/api/v1/auth/context") {
        return Response.json({ user: { id: "owner" }, csrfToken: "csrf" });
      }
      if (urlPath === `/api/v1/runs/${run.id}` && method === "GET") {
        return Response.json(run);
      }
      if (urlPath.endsWith("/events")) {
        return Response.json({});
      }
      throw new Error(`Unexpected request: ${method} ${urlPath}`);
    }),
  );

  render(
    <AuthProvider>
      <ToastProvider>
        <PlayerShell runId={run.id} returnTo="/library" contentLoading="ON_DEMAND" />
      </ToastProvider>
    </AuthProvider>,
  );
  await waitFor(() => expect(runtime.mount).toHaveBeenCalledOnce());

  // 1. Switch to background, rotate to portrait, and return to foreground.
  await act(async () => {
    env.setVisibility("hidden");
    env.setOrientation("portrait-primary");
    env.setVisibility("visible");
  });
  expect(await screen.findByRole("region", { name: "横屏游玩提示" })).toBeInTheDocument();
  expect(runtime.pause).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(policies.at(-1)?.suppressInput).toBe(true);

  // Repeat background -> foreground in portrait.
  await act(async () => {
    env.setVisibility("hidden");
    env.setVisibility("visible");
  });
  expect(runtime.pause).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).toBeNull();

  // 2. Rotate back to landscape.
  await act(async () => {
    env.setOrientation("landscape-primary");
  });
  await waitFor(() => expect(screen.queryByRole("region", { name: "横屏游玩提示" })).toBeNull());
  expect(runtime.resume).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(policies.at(-1)?.suppressInput).toBe(false);

  // 3. Lose fullscreen mid-play and choose windowed continuation.
  await act(async () => {
    env.dropFullscreen();
  });
  expect(await screen.findByRole("region", { name: "恢复全屏提示" })).toBeInTheDocument();
  expect(runtime.pause).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "不全屏继续" }));
  });
  await waitFor(() => expect(screen.queryByRole("region", { name: "恢复全屏提示" })).toBeNull());
  expect(runtime.resume).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).toBeNull();

  // 4. Dismiss HUD, reveal mobile HUD via touch handle, and open more-actions menu.
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "收起游戏工具栏" }));
  });
  const handle = await screen.findByRole("button", { name: "显示游戏工具栏" });
  await act(async () => {
    fireEvent.click(handle);
  });
  expect(runtime.pause).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).toBeNull();

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
  });
  expect(await screen.findByRole("menu")).toBeInTheDocument();
  expect(runtime.pause).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).toBeNull();
});
