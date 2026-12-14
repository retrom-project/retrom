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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/features/auth/auth-provider";
import { ToastProvider } from "@/components/toast-provider";
import { focusGame } from "./player-focus";
import { PlayerShell } from "./player-shell";
import { loadProviderRuntime } from "./runtime/provider-dispatcher";
import type {
  PlayerRuntimeV1,
  RuntimeEventV1,
  RuntimeStateV1,
} from "./runtime/contract";
import { runFixture, runtimeFixture } from "./player-test-fixture";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("./runtime/provider-dispatcher", () => ({
  loadProviderRuntime: vi.fn(),
  reclaimProviderContentCache: vi.fn(),
}));

async function flushAnimationFrames() {
  await act(async () => {
    await new Promise<void>((resolveFrame) => {
      requestAnimationFrame(() => resolveFrame());
    });
  });
}

function createSameOriginFrame(parent: HTMLElement) {
  const frame = document.createElement("iframe");
  frame.className = "player-frame";
  parent.append(frame);
  const childDoc = frame.contentDocument!;
  const childWin = frame.contentWindow!;
  const winFocus = vi.spyOn(childWin, "focus").mockImplementation(() => {});
  return { frame, childDoc, childWin, winFocus };
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("focusGame", () => {
  it("focuses the same-origin iframe window and active retrom-runtime canvas instead of leaving child BODY focused", () => {
    const mount = document.createElement("div");
    mount.className = "player-runtime-mount";
    document.body.append(mount);
    const { frame, childDoc, winFocus } = createSameOriginFrame(mount);
    const canvas = childDoc.createElement("canvas");
    childDoc.body.append(canvas);
    const runtime = runtimeFixture("RUNNING");
    runtime.getCanvas = () => canvas;

    expect(focusGame(runtime, mount)).toBe(true);
    expect(document.activeElement).toBe(frame);
    expect(winFocus).toHaveBeenCalledOnce();
    expect(canvas.tabIndex).toBe(0);
    expect(childDoc.activeElement).toBe(canvas);
  });

  it("focuses EmulatorJS canvas inside .ejs_parent and delivers bubbling keydown to .ejs_parent", () => {
    const mount = document.createElement("div");
    mount.className = "player-runtime-mount";
    document.body.append(mount);
    const { frame, childDoc, winFocus } = createSameOriginFrame(mount);
    const ejsParent = childDoc.createElement("div");
    ejsParent.className = "ejs_parent";
    ejsParent.setAttribute("tabindex", "-1");
    const canvasParent = childDoc.createElement("div");
    canvasParent.className = "ejs_canvas_parent";
    const canvas = childDoc.createElement("canvas");
    canvasParent.append(canvas);
    ejsParent.append(canvasParent);
    childDoc.body.append(ejsParent);
    const received: string[] = [];
    ejsParent.addEventListener("keydown", (event) => {
      received.push(event.code);
    });
    const runtime = runtimeFixture("RUNNING");
    runtime.getCanvas = () => canvas;

    expect(focusGame(runtime, mount)).toBe(true);
    expect(document.activeElement).toBe(frame);
    expect(winFocus).toHaveBeenCalledOnce();
    expect(childDoc.activeElement).toBe(canvas);

    childDoc.activeElement?.dispatchEvent(
      new childDoc.defaultView!.KeyboardEvent("keydown", {
        code: "Digit5",
        bubbles: true,
      }),
    );
    expect(received).toEqual(["Digit5"]);
  });

  it("focuses EmulatorJS .ejs_parent directly inside a same-origin iframe when getCanvas returns null", () => {
    const mount = document.createElement("div");
    mount.className = "player-runtime-mount";
    document.body.append(mount);
    const { frame, childDoc, winFocus } = createSameOriginFrame(mount);
    const ejsParent = childDoc.createElement("div");
    ejsParent.className = "ejs_parent";
    childDoc.body.append(ejsParent);
    const received: string[] = [];
    ejsParent.addEventListener("keydown", (event) => {
      received.push(event.code);
    });
    const runtime = runtimeFixture("RUNNING");
    runtime.getCanvas = () => null;

    expect(focusGame(runtime, mount)).toBe(true);
    expect(document.activeElement).toBe(frame);
    expect(winFocus).toHaveBeenCalledOnce();
    expect(ejsParent.tabIndex).toBe(0);
    expect(childDoc.activeElement).toBe(ejsParent);

    childDoc.activeElement?.dispatchEvent(
      new childDoc.defaultView!.KeyboardEvent("keydown", {
        code: "Digit1",
        bubbles: true,
      }),
    );
    expect(received).toEqual(["Digit1"]);
  });

  it("falls back cleanly to iframe focus for isolated cross-origin frames", () => {
    const mount = document.createElement("div");
    mount.className = "player-runtime-mount";
    document.body.append(mount);
    const frame = document.createElement("iframe");
    frame.className = "player-frame";
    mount.append(frame);
    const isolatedWinFocus = vi.fn();
    Object.defineProperty(frame, "contentDocument", {
      configurable: true,
      get() {
        throw new DOMException("cross-origin", "SecurityError");
      },
    });
    Object.defineProperty(frame, "contentWindow", {
      configurable: true,
      get() {
        return { focus: isolatedWinFocus };
      },
    });
    const runtime = runtimeFixture("RUNNING");
    runtime.getCanvas = () => null;

    expect(focusGame(runtime, mount)).toBe(true);
    expect(document.activeElement).toBe(frame);
    expect(isolatedWinFocus).toHaveBeenCalledOnce();
  });

  it("focuses a direct canvas when no iframe is mounted", () => {
    const mount = document.createElement("div");
    mount.className = "player-runtime-mount";
    const canvas = document.createElement("canvas");
    mount.append(canvas);
    document.body.append(mount);

    expect(focusGame(null, mount)).toBe(true);
    expect(canvas.tabIndex).toBe(0);
    expect(document.activeElement).toBe(canvas);
  });
});

type SurfaceMode = "retrom-canvas" | "ejs-canvas" | "ejs-parent-only";

type ShellFixtureOptions = {
  desktopPointer?: boolean;
  pausable?: boolean;
  deferMount?: boolean;
  surfaceMode?: SurfaceMode;
  withCurrentSave?: boolean;
};

async function mountPlayerShell(options: ShellFixtureOptions = {}) {
  const {
    desktopPointer = true,
    pausable = true,
    deferMount = false,
    surfaceMode = "retrom-canvas",
    withCurrentSave = false,
  } = options;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches:
      desktopPointer && query === "(hover: hover) and (pointer: fine)",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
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
    runtime: { capabilities: { pause: boolean; frameMode: string } };
  };
  envelope.runtime.capabilities.pause = pausable;
  envelope.runtime.capabilities.frameMode = "SAME_ORIGIN_BLANK";
  if (withCurrentSave) {
    run.save = {
      id: "save-1",
      name: "Slot 1",
      slot: null,
      version: 1,
      extinfo: run.extinfo,
    } as NonNullable<typeof run.save>;
  }

  let state: RuntimeStateV1 = "CREATED";
  const listeners = new Set<(event: RuntimeEventV1) => void>();
  const emit = (event: RuntimeEventV1) => {
    for (const listener of listeners) {
      listener(event);
    }
  };
  let frame!: HTMLIFrameElement;
  let childDoc!: Document;
  let winFocus!: ReturnType<typeof vi.spyOn>;
  let canvas: HTMLCanvasElement | null = null;
  let ejsParent: HTMLDivElement | null = null;
  let finishMount!: () => void;

  const runtime: PlayerRuntimeV1 = runtimeFixture("CREATED");
  runtime.getState = () => state;
  runtime.getCapabilities = () => ({
    ...runtimeFixture().getCapabilities(),
    pause: pausable,
    frameMode: "SAME_ORIGIN_BLANK",
  });
  runtime.getInputCapabilities = () => ({ hostShortcuts: ["MENU", "PAUSE"] });
  runtime.subscribe = (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  runtime.getCanvas = () => (surfaceMode === "ejs-parent-only" ? null : canvas);
  runtime.pause = vi.fn(async () => {
    if (!pausable || state === "PAUSED") {
      return;
    }
    const previous = state;
    state = "PAUSED";
    emit({ type: "STATE_CHANGED", previous, state });
  });
  runtime.resume = vi.fn(async () => {
    if (!pausable || state === "RUNNING") {
      return;
    }
    const previous = state;
    state = "RUNNING";
    emit({ type: "STATE_CHANGED", previous, state });
  });
  runtime.exit = vi.fn(async () => {
    state = "EXITED";
  });
  runtime.mount = vi.fn((target: HTMLElement) => {
    const mounted = createSameOriginFrame(target);
    frame = mounted.frame;
    childDoc = mounted.childDoc;
    winFocus = mounted.winFocus;
    if (surfaceMode === "retrom-canvas") {
      canvas = childDoc.createElement("canvas");
      childDoc.body.append(canvas);
    } else {
      ejsParent = childDoc.createElement("div");
      ejsParent.className = "ejs_parent";
      ejsParent.setAttribute("tabindex", "-1");
      if (surfaceMode === "ejs-canvas") {
        const wrapper = childDoc.createElement("div");
        wrapper.className = "ejs_canvas_parent";
        canvas = childDoc.createElement("canvas");
        wrapper.append(canvas);
        ejsParent.append(wrapper);
      }
      childDoc.body.append(ejsParent);
    }
    if (!deferMount) {
      state = "RUNNING";
      emit({ type: "STATE_CHANGED", previous: "MOUNTING", state: "RUNNING" });
      return Promise.resolve();
    }
    state = "MOUNTING";
    return new Promise<void>((resolveMount) => {
      finishMount = () => {
        state = "RUNNING";
        emit({ type: "STATE_CHANGED", previous: "MOUNTING", state: "RUNNING" });
        resolveMount();
      };
    });
  });

  vi.mocked(loadProviderRuntime).mockResolvedValue(runtime);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: Request | string, init?: RequestInit) => {
      const path =
        typeof input === "string" ? input : new URL(input.url).pathname;
      const method = init?.method ?? (typeof input === "string" ? "GET" : input.method);
      if (path === "/api/v1/auth/context") {
        return Response.json({ user: { id: "owner" }, csrfToken: "csrf" });
      }
      if (path === `/api/v1/runs/${run.id}` && method === "GET") {
        return Response.json(run);
      }
      if (path.endsWith("/events")) {
        return Response.json({});
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    }),
  );

  const view = render(
    <AuthProvider>
      <ToastProvider>
        <PlayerShell
          runId={run.id}
          returnTo="/library"
          contentLoading="ON_DEMAND"
        />
      </ToastProvider>
    </AuthProvider>,
  );
  await waitFor(() => expect(runtime.mount).toHaveBeenCalledOnce());
  if (!deferMount) {
    await waitFor(() =>
      expect(view.container.querySelector(".player-loading-layer")).toBeNull(),
    );
  }

  return {
    view,
    runtime,
    getFrame: () => frame,
    getChildDoc: () => childDoc,
    getWinFocus: () => winFocus,
    getCanvas: () => canvas,
    getEjsParent: () => ejsParent,
    finishMount: () => finishMount(),
  };
}

describe("PlayerShell keyboard focus restoration", () => {
  it.each([
    ["retrom-canvas", true],
    ["retrom-canvas", false],
    ["ejs-canvas", true],
    ["ejs-parent-only", true],
  ] as const)(
    "clicking .player-hud-dismiss while RUNNING restores focus into the game (%s, desktopPointer=%s)",
    async (surfaceMode, desktopPointer) => {
      const p = await mountPlayerShell({ surfaceMode, desktopPointer });
      await flushAnimationFrames();
      const dismiss = await screen.findByRole("button", {
        name: "收起游戏工具栏",
      });
      p.getWinFocus().mockClear();

      // Clicking the dismiss overlay steals focus to the parent button, which unmounts on hide.
      dismiss.focus();
      expect(document.activeElement).toBe(dismiss);
      fireEvent.click(dismiss);
      expect(screen.queryByRole("button", { name: "收起游戏工具栏" })).toBeNull();
      expect(document.activeElement).toBe(document.body);

      await flushAnimationFrames();
      expect(document.activeElement).toBe(p.getFrame());
      expect(p.getWinFocus()).toHaveBeenCalled();
      const expectedTarget =
        surfaceMode === "ejs-parent-only" ? p.getEjsParent() : p.getCanvas();
      expect(p.getChildDoc().activeElement).toBe(expectedTarget);

      if (p.getEjsParent()) {
        const keys: string[] = [];
        p.getEjsParent()!.addEventListener("keydown", (event) => {
          keys.push(event.code);
        });
        const ChildKeyboardEvent = p.getChildDoc().defaultView!.KeyboardEvent;
        p.getChildDoc().activeElement?.dispatchEvent(
          new ChildKeyboardEvent("keydown", {
            code: "Digit5",
            bubbles: true,
          }),
        );
        expect(keys).toEqual(["Digit5"]);
      }
    },
  );

  it("restores game focus when transitioning MOUNTING -> RUNNING after the loading layer unmounts", async () => {
    const p = await mountPlayerShell({
      deferMount: true,
      surfaceMode: "retrom-canvas",
    });
    expect(p.view.container.querySelector(".player-loading-layer")).not.toBeNull();
    expect(document.activeElement).toBe(document.body);

    await act(async () => {
      p.finishMount();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(p.view.container.querySelector(".player-loading-layer")).toBeNull(),
    );
    await flushAnimationFrames();

    expect(document.activeElement).toBe(p.getFrame());
    expect(p.getChildDoc().activeElement).toBe(p.getCanvas());
    expect(p.getWinFocus()).toHaveBeenCalled();
  });

  it("does not steal focus on MOUNTING -> RUNNING if the user actively holds toolbar focus", async () => {
    const p = await mountPlayerShell({
      deferMount: true,
      surfaceMode: "retrom-canvas",
    });
    const back = screen.getByRole("button", { name: "返回并退出游戏" });
    back.focus();
    expect(document.activeElement).toBe(back);

    await act(async () => {
      p.finishMount();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(p.view.container.querySelector(".player-loading-layer")).toBeNull(),
    );
    await flushAnimationFrames();

    expect(document.activeElement).toBe(back);
  });

  it("restores game focus when closing PlayerMenu, PlayerSaveChoice, and PlayerExitDialog while RUNNING", async () => {
    const p = await mountPlayerShell({
      pausable: false,
      withCurrentSave: true,
      surfaceMode: "ejs-canvas",
    });
    await flushAnimationFrames();
    expect(p.getChildDoc().activeElement).toBe(p.getCanvas());

    // 1. Open and close the more-actions menu via Escape while RUNNING.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await flushAnimationFrames();
    expect(document.activeElement).toBe(p.getFrame());
    expect(p.getChildDoc().activeElement).toBe(p.getCanvas());

    // 2. Open and close PlayerSaveChoice while RUNNING.
    const saveButton = screen.getByRole("button", { name: "创建存档" });
    saveButton.focus();
    await act(async () => {
      fireEvent.click(saveButton);
    });
    expect(await screen.findByRole("dialog", { name: "保存存档" })).toBeInTheDocument();
    fireEvent.click(
      p.view.container.querySelector(".responsive-sheet-close")!,
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "保存存档" })).toBeNull(),
    );
    await flushAnimationFrames();
    expect(document.activeElement).toBe(p.getFrame());
    expect(p.getChildDoc().activeElement).toBe(p.getCanvas());

    // 3. Open and cancel PlayerExitDialog while RUNNING (non-pausable core).
    const backButton = screen.getByRole("button", { name: "返回并退出游戏" });
    backButton.focus();
    await act(async () => {
      fireEvent.click(backButton);
    });
    expect(await screen.findByRole("alertdialog", { name: "退出游戏？" })).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "取消" }));
    });
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog", { name: "退出游戏？" })).toBeNull(),
    );
    await flushAnimationFrames();
    expect(document.activeElement).toBe(p.getFrame());
    expect(p.getChildDoc().activeElement).toBe(p.getCanvas());
  });

  it("restores game focus when resuming from the pause overlay", async () => {
    const p = await mountPlayerShell({
      pausable: true,
      surfaceMode: "retrom-canvas",
    });
    await flushAnimationFrames();

    await act(async () => {
      await p.runtime.pause();
    });
    const pauseOverlay = await screen.findByRole("button", { name: /已暂停/ });
    pauseOverlay.focus();
    expect(document.activeElement).toBe(pauseOverlay);

    await act(async () => {
      fireEvent.click(pauseOverlay);
    });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /已暂停/ })).toBeNull(),
    );
    await flushAnimationFrames();
    expect(document.activeElement).toBe(p.getFrame());
    expect(p.getChildDoc().activeElement).toBe(p.getCanvas());
  });
});
