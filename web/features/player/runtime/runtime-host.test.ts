import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { LaunchEnvelopeV1 } from "./contract";
import { createRuntimeHost } from "./runtime-host";

vi.mock("./isolated-frame", () => ({
  prepareIsolatedFrame: vi.fn(async (frame: HTMLIFrameElement) => {
    expectDialogPermission(frame);
    frame.src = "https://isolated.retrom.invalid/shell.html";
  }),
}));
vi.mock("./blank-frame", () => ({
  prepareBlankFrame: vi.fn(async (frame: HTMLIFrameElement, target: HTMLElement) => {
    expectDialogPermission(frame);
    target.append(frame);
  }),
}));

afterEach(() => {
  vi.clearAllMocks();
  document.body.replaceChildren();
});

function expectDialogPermission(frame: HTMLIFrameElement) {
  const permissions = frame.getAttribute("sandbox")?.split(/\s+/u) ?? [];
  expect(permissions).toContain("allow-modals");
  expect(permissions).not.toContain("allow-popups");
  expect(permissions).not.toContain("allow-top-navigation");
}

it.each(["ISOLATED_ORIGIN_RESOURCE", "SAME_ORIGIN_BLANK"] as const)(
  "permits game confirmation dialogs before the %s navigation",
  async (frameMode) => {
    const envelope = JSON.parse(readFileSync(resolve(
      process.cwd(), "../api/runtime-provider/v1/fixtures/valid/isolated-web.json",
    ), "utf8")) as LaunchEnvelopeV1;
    envelope.runtime.capabilities.frameMode = frameMode;
    const controller = new AbortController();
    const target = document.createElement("div");
    document.body.append(target);
    try {
      const mounted = await createRuntimeHost(envelope, controller.signal).mountFrame(
        target, { resourceRole: frameMode === "SAME_ORIGIN_BLANK" ? null : "game" },
      );
      expectDialogPermission(mounted.element);
      expect(mounted.element.referrerPolicy).toBe("no-referrer");
    } finally {
      controller.abort();
    }
    expect(target.childElementCount).toBe(0);
  },
);
it("passes the per-core touch gamepad preference before a runtime mounts", () => {
  const envelope = JSON.parse(readFileSync(resolve(
    process.cwd(), "../api/runtime-provider/v1/fixtures/valid/single-minimal.json",
  ), "utf8")) as LaunchEnvelopeV1;
  localStorage.clear();
  const key = `retrom:touch-gamepad:${envelope.runtime.coreId}`;
  expect(createRuntimeHost(envelope, new AbortController().signal).touchGamepadEnabled).toBe(true);
  localStorage.setItem(key, "off");
  expect(createRuntimeHost(envelope, new AbortController().signal).touchGamepadEnabled).toBe(false);
  expect(createRuntimeHost(envelope, new AbortController().signal).touchStickMode).toBe("FLOATING");
  localStorage.setItem(`retrom:touch-stick:${envelope.runtime.coreId}`, "FIXED");
  expect(createRuntimeHost(envelope, new AbortController().signal).touchStickMode).toBe("FIXED");
  expect(createRuntimeHost(envelope, new AbortController().signal).renderResolution).toBeUndefined();

  envelope.runtime.capabilities.renderResolutions = ["1080p", "720p", "auto", "native"];
  expect(createRuntimeHost(envelope, new AbortController().signal).renderResolution).toBe("auto");
  localStorage.setItem(`retrom:render-resolution:${envelope.runtime.coreId}`, "720p");
  expect(createRuntimeHost(envelope, new AbortController().signal).renderResolution).toBe("720p");
  localStorage.setItem(`retrom:render-resolution:${envelope.runtime.coreId}`, "1440p");
  expect(createRuntimeHost(envelope, new AbortController().signal).renderResolution).toBe("auto");
  localStorage.clear();
});

it("retries transient network and 503 failures during remote loadRestore and fails fast on 404", async () => {
  vi.useFakeTimers();
  const payload = new Uint8Array([1, 2, 3, 4]);
  const fetchSpy = vi.spyOn(globalThis, "fetch")
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
    .mockResolvedValueOnce(new Response(payload, { status: 200 }));
  try {
    const envelope = JSON.parse(readFileSync(resolve(
      process.cwd(), "../api/runtime-provider/v1/fixtures/valid/checkpoint-restore.json",
    ), "utf8")) as LaunchEnvelopeV1;
    const descriptor = {
      kind: "HTTP" as const,
      format: envelope.runtime.checkpoint!.readFormats[0],
      url: "/api/v1/saves/test-save/payload",
      sizeBytes: payload.byteLength,
      sha256: createHash("sha256").update(payload).digest("hex"),
    };
    const promise = createRuntimeHost(envelope, new AbortController().signal).loadRestore(descriptor);
    await vi.runAllTimersAsync();
    const restored = await promise;
    expect(restored).toEqual(payload);
    expect(fetchSpy).toHaveBeenCalledTimes(3);

    fetchSpy.mockReset();
    fetchSpy.mockResolvedValueOnce(new Response("missing", { status: 404 }));
    await expect(createRuntimeHost(envelope, new AbortController().signal).loadRestore(descriptor))
      .rejects.toThrow("PLAYER_RUNTIME_RESTORE_UNAVAILABLE");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  } finally {
    fetchSpy.mockRestore();
    vi.useRealTimers();
  }
});
