import { afterEach, describe, expect, it, vi } from "vitest";
import { buildGameShareUrl, copyTextToClipboard } from "./share-game-link";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("buildGameShareUrl", () => {
  it("builds a clean canonical game detail URL without query parameters", () => {
    expect(buildGameShareUrl("game-123", "https://retrom.example")).toBe(
      "https://retrom.example/games/game-123",
    );
  });

  it("uses the current window origin when none is provided and encodes the game ID", () => {
    expect(buildGameShareUrl("a/b")).toBe(`${window.location.origin}/games/a%2Fb`);
  });
});

describe("copyTextToClipboard", () => {
  it("uses navigator.clipboard.writeText when available", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const original = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    try {
      await expect(copyTextToClipboard("https://retrom.example/games/1")).resolves.toBe(true);
      expect(writeText).toHaveBeenCalledExactlyOnceWith("https://retrom.example/games/1");
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: original,
      });
    }
  });

  it("falls back to execCommand when clipboard.writeText is unavailable or rejects", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("NotAllowedError"));
    const originalClipboard = navigator.clipboard;
    const originalExecCommand = document.execCommand;
    const execCommand = vi.fn().mockReturnValue(true);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: execCommand,
    });
    try {
      await expect(copyTextToClipboard("http://192.168.1.10/games/42")).resolves.toBe(true);
      expect(writeText).toHaveBeenCalledOnce();
      expect(execCommand).toHaveBeenCalledExactlyOnceWith("copy");
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: originalClipboard,
      });
      Object.defineProperty(document, "execCommand", {
        configurable: true,
        value: originalExecCommand,
      });
    }
  });

  it("returns false when neither clipboard API nor execCommand succeeds", async () => {
    const originalClipboard = navigator.clipboard;
    const originalExecCommand = document.execCommand;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    });
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: vi.fn().mockReturnValue(false),
    });
    try {
      await expect(copyTextToClipboard("http://192.168.1.10/games/42")).resolves.toBe(false);
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: originalClipboard,
      });
      Object.defineProperty(document, "execCommand", {
        configurable: true,
        value: originalExecCommand,
      });
    }
  });
});
