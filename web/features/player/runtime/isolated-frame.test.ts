import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LaunchEnvelopeV1, RuntimeWebResourceV1 } from "./contract";
import { prepareIsolatedFrame } from "./isolated-frame";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const resource: RuntimeWebResourceV1 = {
  role: "game",
  ordinal: 0,
  kind: "NATIVE_WEB",
  origin: "https://run-1.rpg.example.test",
  entryUrl: "https://run-1.rpg.example.test/run/11111111-1111-4111-8111-111111111111/index.html",
  indexUrl: "https://app.example.test/api/v1/runs/1/index",
  bridgeUrl: "https://app.example.test/runtime/bridge.js",
  entryFile: "index.html",
  contentDigest: "a".repeat(64),
};

const envelope = {
  session: { id: "11111111-1111-4111-8111-111111111111" },
} as LaunchEnvelopeV1;

it("retries shell.html handshake after a timeout and configures on recovery", async () => {
  vi.useFakeTimers();
  fetchMock.mockResolvedValueOnce(new Response("/* bridge */", { status: 200 }));

  const assignedSrcs: string[] = [];
  const posted: unknown[] = [];
  const contentWindow = {
    postMessage: (data: unknown, origin: string) => posted.push({ data, origin }),
  } as unknown as Window;
  const frame = {
    contentWindow,
    set src(value: string) {
      assignedSrcs.push(value);
      if (value.endsWith("/shell.html") && assignedSrcs.filter((s) => s.endsWith("/shell.html")).length === 2) {
        queueMicrotask(() => {
          window.dispatchEvent(new MessageEvent("message", {
            data: { type: "RETROM_ISOLATION_READY" },
            origin: resource.origin,
            source: contentWindow,
          }));
        });
      }
    },
  } as unknown as HTMLIFrameElement;

  const done = prepareIsolatedFrame(frame, envelope, resource, new AbortController().signal, {
    handshakeTimeoutMs: 500,
    handshakeRetryDelaysMs: [100, 200],
  });
  await vi.runAllTimersAsync();
  await expect(done).resolves.toBeUndefined();

  expect(assignedSrcs).toEqual([
    `${resource.origin}/__retrom/runtime-isolation/${envelope.session.id}/shell.html`,
    "about:blank",
    `${resource.origin}/__retrom/runtime-isolation/${envelope.session.id}/shell.html`,
  ]);
  expect(posted).toHaveLength(1);
});
