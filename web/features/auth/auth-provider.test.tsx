import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { configureClient, writeHeaders } from "@/lib/api/client";
import type { Schema } from "@/lib/api/types";
import {
  AuthProvider,
  FOREGROUND_AUTH_REFRESH_INTERVAL_MS,
  useAuth,
} from "./auth-provider";

function signedInContext(csrfToken: string): Schema<"AuthContext"> {
  return {
    initialized: true,
    csrfToken,
    user: {
      id: "00000000-0000-4000-8000-000000000001",
      username: "player",
      displayName: "Player",
      role: "user",
      status: "active",
      version: 1,
      createdAtMs: 1_000,
      lastLoginAtMs: 1_000,
      allowNsfw: false,
    },
  };
}

function AuthProbe() {
  const { context, error, logout } = useAuth();
  return (
    <div>
      <span data-testid="user">{context?.user?.username ?? "anonymous"}</span>
      <span data-testid="csrf">{context?.csrfToken ?? ""}</span>
      <span data-testid="error">{error}</span>
      <button type="button" onClick={() => void logout()}>
        logout
      </button>
    </div>
  );
}

let visibility: DocumentVisibilityState = "visible";

beforeEach(() => {
  visibility = "visible";
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-18T00:00:00Z"));
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
  configureClient("");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  configureClient("");
});

it("refreshes auth context silently after foreground resume past the throttle window", async () => {
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(signedInContext("csrf-1")));
  render(
    <AuthProvider>
      <AuthProbe />
    </AuthProvider>,
  );
  await act(async () => {
    await vi.runOnlyPendingTimersAsync();
  });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("user")).toHaveTextContent("player");
  expect(writeHeaders()).toEqual({ "X-Retrom-Csrf": "csrf-1" });

  // Resuming within the 6-hour interval does not make an extra request.
  vi.advanceTimersByTime(FOREGROUND_AUTH_REFRESH_INTERVAL_MS - 1_000);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(fetchSpy).toHaveBeenCalledTimes(1);

  // Resuming past the 6-hour interval refreshes context and CSRF silently.
  fetchSpy.mockResolvedValueOnce(Response.json(signedInContext("csrf-2")));
  vi.advanceTimersByTime(1_000);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(fetchSpy).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId("csrf")).toHaveTextContent("csrf-2");
  expect(writeHeaders()).toEqual({ "X-Retrom-Csrf": "csrf-2" });
  expect(screen.getByTestId("error")).toHaveTextContent("");
});

it("keeps active views intact on transient resume failure and retries on online", async () => {
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(signedInContext("csrf-1")));
  render(
    <AuthProvider>
      <AuthProbe />
    </AuthProvider>,
  );
  await act(async () => {
    await vi.runOnlyPendingTimersAsync();
  });

  fetchSpy.mockRejectedValueOnce(new Error("offline"));
  vi.advanceTimersByTime(FOREGROUND_AUTH_REFRESH_INTERVAL_MS);
  await act(async () => {
    window.dispatchEvent(new Event("pageshow"));
  });
  expect(fetchSpy).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId("user")).toHaveTextContent("player");
  expect(screen.getByTestId("error")).toHaveTextContent("");

  // Failed foreground refresh does not advance the throttle timestamp, so regaining network retries immediately.
  fetchSpy.mockResolvedValueOnce(Response.json(signedInContext("csrf-3")));
  await act(async () => {
    window.dispatchEvent(new Event("online"));
  });
  expect(fetchSpy).toHaveBeenCalledTimes(3);
  expect(screen.getByTestId("csrf")).toHaveTextContent("csrf-3");
});

it("discards a stale foreground refresh that resolves after logout", async () => {
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(signedInContext("csrf-1")));
  render(
    <AuthProvider>
      <AuthProbe />
    </AuthProvider>,
  );
  await act(async () => {
    await vi.runOnlyPendingTimersAsync();
  });

  let resolveForeground!: (response: Response) => void;
  let startedForeground!: () => void;
  const foregroundStarted = new Promise<void>((resolve) => {
    startedForeground = resolve;
  });
  fetchSpy.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveForeground = resolve;
        startedForeground();
      }),
  );
  vi.advanceTimersByTime(FOREGROUND_AUTH_REFRESH_INTERVAL_MS);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await foregroundStarted;
  });
  expect(fetchSpy).toHaveBeenCalledTimes(2);

  fetchSpy
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(
      Response.json({ initialized: true, user: null, csrfToken: "" }),
    );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "logout" }));
  });
  expect(screen.getByTestId("user")).toHaveTextContent("anonymous");

  await act(async () => {
    resolveForeground(Response.json(signedInContext("stale-csrf")));
  });
  expect(screen.getByTestId("user")).toHaveTextContent("anonymous");
  expect(writeHeaders()).toEqual({});
});

it("does not trigger foreground refresh while signed out", async () => {
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      Response.json({ initialized: true, user: null, csrfToken: "" }),
    );
  render(
    <AuthProvider>
      <AuthProbe />
    </AuthProvider>,
  );
  await act(async () => {
    await vi.runOnlyPendingTimersAsync();
  });
  vi.advanceTimersByTime(FOREGROUND_AUTH_REFRESH_INTERVAL_MS * 2);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pageshow"));
  });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});

it("starts initial auth sync immediately without macrotask delay and deduplicates concurrent refresh calls", async () => {
  let resolveFetch!: (response: Response) => void;
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
    () => new Promise((resolve) => { resolveFetch = resolve; }),
  );
  function RefreshTrigger() {
    const { refresh } = useAuth();
    return <button type="button" onClick={() => { void refresh(); void refresh(); }}>sync</button>;
  }
  render(
    <AuthProvider>
      <AuthProbe />
      <RefreshTrigger />
    </AuthProvider>,
  );
  // Request starts immediately during mount without waiting for any macrotask timer.
  await act(async () => {
    await Promise.resolve();
  });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "sync" }));
  await act(async () => {
    await Promise.resolve();
  });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  await act(async () => {
    resolveFetch(Response.json(signedInContext("csrf-immediate")));
  });
  expect(screen.getByTestId("user")).toHaveTextContent("player");
  expect(screen.getByTestId("csrf")).toHaveTextContent("csrf-immediate");
});

it("resolves initial auth sync cleanly under React StrictMode double-mount with a single request", async () => {
  let resolveFetch!: (response: Response) => void;
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
    () => new Promise((resolve) => { resolveFetch = resolve; }),
  );
  render(
    <StrictMode>
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>
    </StrictMode>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  await act(async () => {
    resolveFetch(Response.json(signedInContext("csrf-strict")));
  });
  expect(screen.getByTestId("user")).toHaveTextContent("player");
  expect(screen.getByTestId("csrf")).toHaveTextContent("csrf-strict");
});

it("retries transient 503 and network errors during initial auth context load", async () => {
  const fetchSpy = vi.spyOn(globalThis, "fetch")
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValueOnce(Response.json({ code: "SERVICE_UNAVAILABLE", message: "busy" }, { status: 503 }))
    .mockResolvedValueOnce(Response.json(signedInContext("csrf-recovered")));
  render(
    <AuthProvider>
      <AuthProbe />
    </AuthProvider>,
  );
  await act(async () => {
    await vi.runAllTimersAsync();
  });
  expect(fetchSpy).toHaveBeenCalledTimes(3);
  expect(screen.getByTestId("user")).toHaveTextContent("player");
  expect(screen.getByTestId("csrf")).toHaveTextContent("csrf-recovered");
  expect(screen.getByTestId("error")).toHaveTextContent("");
});
