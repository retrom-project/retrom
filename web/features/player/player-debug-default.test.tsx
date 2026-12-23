import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Page from "@/app/play/[runId]/page";
import { ToastProvider } from "@/components/toast-provider";
import { AuthProvider } from "@/features/auth/auth-provider";
import { PlayerShell } from "./player-shell";
import { runFixture, runtimeFixture } from "./player-test-fixture";
import { loadProviderRuntime } from "./runtime/provider-dispatcher";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("./runtime/provider-dispatcher", () => ({
  loadProviderRuntime: vi.fn(),
  reclaimProviderContentCache: vi.fn(),
}));

const originalRetromMode = process.env.RETROM_MODE;

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalRetromMode === undefined) {
    delete process.env.RETROM_MODE;
  } else {
    process.env.RETROM_MODE = originalRetromMode;
  }
});

async function renderPlayer({
  defaultDebugOpen,
  mobile = false,
  returnTo = "/library",
}: {
  defaultDebugOpen: boolean;
  mobile?: boolean;
  returnTo?: string;
}) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: mobile
      ? query.includes("max-width: 1279px")
      : query === "(hover: hover) and (pointer: fine)",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));

  const run = runFixture();
  run.envelope = JSON.parse(
    readFileSync(
      resolve(process.cwd(), "../api/runtime-provider/v1/fixtures/valid/checkpoint-restore.json"),
      "utf8",
    ),
  ) as typeof run.envelope;

  const runtime = runtimeFixture("RUNNING");
  runtime.mount = vi.fn(async () => undefined);
  runtime.exit = vi.fn(async () => undefined);
  vi.mocked(loadProviderRuntime).mockResolvedValue(runtime);

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: Request | string, init?: RequestInit) => {
      const path = typeof input === "string" ? input : new URL(input.url).pathname;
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
          returnTo={returnTo}
          contentLoading="ON_DEMAND"
          defaultDebugOpen={defaultDebugOpen}
        />
      </ToastProvider>
    </AuthProvider>,
  );
  await waitFor(() => expect(runtime.mount).toHaveBeenCalledOnce());
  return view;
}

describe("Play page RETROM_MODE default debug panel wiring", () => {
  it("passes defaultDebugOpen=false in release mode and when RETROM_MODE is unset", async () => {
    delete process.env.RETROM_MODE;
    const unsetEl = await Page({
      params: Promise.resolve({ runId: "run-1" }),
      searchParams: Promise.resolve({}),
    });
    expect(unsetEl.props.defaultDebugOpen).toBe(false);

    process.env.RETROM_MODE = "release";
    const releaseEl = await Page({
      params: Promise.resolve({ runId: "run-1" }),
      searchParams: Promise.resolve({}),
    });
    expect(releaseEl.props.defaultDebugOpen).toBe(false);
  });

  it("passes defaultDebugOpen=true in non-release mode (RETROM_MODE=test)", async () => {
    process.env.RETROM_MODE = "test";
    const testEl = await Page({
      params: Promise.resolve({ runId: "run-1" }),
      searchParams: Promise.resolve({}),
    });
    expect(testEl.props.defaultDebugOpen).toBe(true);
  });
});

describe("PlayerShell default debug panel state", () => {
  it("starts closed in release mode and can be opened and closed manually", async () => {
    const view = await renderPlayer({ defaultDebugOpen: false });
    const debugButton = screen.getByRole("button", { name: "调试信息" });
    expect(debugButton).toHaveAttribute("aria-pressed", "false");
    expect(view.container.querySelectorAll(".player-debug-panel")).toHaveLength(0);

    fireEvent.click(debugButton);
    expect(debugButton).toHaveAttribute("aria-pressed", "true");
    expect(view.container.querySelectorAll(".player-debug-panel")).toHaveLength(2);

    fireEvent.click(debugButton);
    expect(debugButton).toHaveAttribute("aria-pressed", "false");
    expect(view.container.querySelectorAll(".player-debug-panel")).toHaveLength(0);
  });

  it("starts open in non-release mode on desktop and stays freely toggleable", async () => {
    const view = await renderPlayer({ defaultDebugOpen: true });
    const debugButton = screen.getByRole("button", { name: "调试信息" });
    expect(debugButton).toHaveAttribute("aria-pressed", "true");
    expect(view.container.querySelector(".player-debug-panel.is-left")).not.toBeNull();
    expect(view.container.querySelector(".player-debug-panel.is-right")).not.toBeNull();

    fireEvent.click(debugButton);
    expect(debugButton).toHaveAttribute("aria-pressed", "false");
    expect(view.container.querySelectorAll(".player-debug-panel")).toHaveLength(0);

    fireEvent.click(debugButton);
    expect(debugButton).toHaveAttribute("aria-pressed", "true");
    expect(view.container.querySelectorAll(".player-debug-panel")).toHaveLength(2);
  });

  it("keeps the debug panel closed on mobile even in non-release mode", async () => {
    const view = await renderPlayer({ defaultDebugOpen: true, mobile: true });
    expect(screen.queryByRole("button", { name: "调试信息" })).toBeNull();
    expect(view.container.querySelectorAll(".player-debug-panel")).toHaveLength(0);
  });

  it("keeps the debug panel closed in immersive mode even in non-release mode", async () => {
    const view = await renderPlayer({ defaultDebugOpen: true, returnTo: "/immersive" });
    expect(screen.queryByRole("button", { name: "调试信息" })).toBeNull();
    expect(view.container.querySelectorAll(".player-debug-panel")).toHaveLength(0);
  });
});
