import { afterEach, describe, expect, test, vi } from "vitest";
import { ApiError, upload } from "./client";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("upload non-JSON response handling", () => {
  test("turns a proxy 413 HTML page into a structured PAYLOAD_TOO_LARGE ApiError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("<html><body>413 Request Entity Too Large</body></html>", {
          status: 413,
          headers: { "Content-Type": "text/html" },
        }),
      ),
    );
    await expect(upload("/api/v1/test", new FormData())).rejects.toMatchObject({
      code: "PAYLOAD_TOO_LARGE",
      status: 413,
    });
  });

  test("turns a 502 plain-text response into SERVICE_UNAVAILABLE ApiError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("Bad Gateway", { status: 502 }))),
    );
    await expect(upload("/api/v1/test", new FormData())).rejects.toBeInstanceOf(
      ApiError,
    );
    await expect(upload("/api/v1/test", new FormData())).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      status: 502,
    });
  });
});
