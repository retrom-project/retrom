import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LaunchEnvelopeV1 } from "@/features/player/runtime/contract";
import { api } from "@/lib/api/client";
import { usePlayerHostRoom } from "./host-room-bridge";
import { useRoomSocket } from "./use-room-socket";

function createEnvelope(mediaStream = true): LaunchEnvelopeV1 {
  const envelope = JSON.parse(
    readFileSync(
      resolve(
        process.cwd(),
        "../api/runtime-provider/v1/fixtures/valid/checkpoint-restore.json",
      ),
      "utf8",
    ),
  ) as LaunchEnvelopeV1;
  envelope.runtime.capabilities = {
    ...envelope.runtime.capabilities,
    multiplayer: mediaStream
      ? { maxPorts: 4, mediaStream: true, remoteInput: true, rollback: false }
      : { maxPorts: 1, mediaStream: false, remoteInput: false, rollback: false },
  };
  return envelope;
}

function okResponse<T>(data: T) {
  return { data, error: undefined, response: new Response(null, { status: 200 }) };
}

function errorResponse(status: number, code: string, message: string) {
  return { data: undefined, error: { code, message }, response: new Response(null, { status }) };
}

describe("usePlayerHostRoom", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, "", "/play/run-1?returnTo=%2F");
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.history.replaceState(null, "", "/");
  });

  it("persists roomId into the URL when creating a room and clears it on close", async () => {
    const getSpy = vi.spyOn(api, "GET").mockResolvedValue(okResponse({ items: [] }) as never);
    const postSpy = vi.spyOn(api, "POST").mockResolvedValue(
      okResponse({ id: "room-new" }) as never,
    );
    const reportError = vi.fn();

    const { result } = renderHook(() =>
      usePlayerHostRoom(
        { id: "run-1", gameId: "game-1", purpose: "play" },
        createEnvelope(true),
        undefined,
        reportError,
      ),
    );
    await waitFor(() => expect(getSpy).toHaveBeenCalledOnce());
    expect(result.current.active).toBe(false);

    // Double-clicking while POST is in flight only sends one creation request.
    act(() => {
      result.current.onRoom?.();
      result.current.onRoom?.();
    });

    await waitFor(() => expect(result.current.active).toBe(true));
    expect(postSpy).toHaveBeenCalledOnce();
    expect(result.current.roomId).toBe("room-new");
    expect(result.current.open).toBe(true);
    expect(window.location.search).toBe("?returnTo=%2F&roomId=room-new");

    // Closing the room resets state and strips roomId from the URL.
    act(() => {
      result.current.onRoomClosed();
    });
    expect(result.current.active).toBe(false);
    expect(result.current.roomId).toBeNull();
    expect(result.current.open).toBe(false);
    expect(window.location.search).toBe("?returnTo=%2F");
    expect(reportError).not.toHaveBeenCalled();
  });

  it("recovers an already-open room for the current run on mount when roomId is absent from the URL", async () => {
    vi.spyOn(api, "GET").mockResolvedValue(
      okResponse({
        items: [
          { id: "room-other", hostRunId: "run-other", status: "open" },
          { id: "room-existing", hostRunId: "run-1", status: "open" },
        ],
      }) as never,
    );
    const postSpy = vi.spyOn(api, "POST");
    const reportError = vi.fn();

    const { result } = renderHook(() =>
      usePlayerHostRoom(
        { id: "run-1", gameId: "game-1", purpose: "play" },
        createEnvelope(true),
        undefined,
        reportError,
      ),
    );

    await waitFor(() => expect(result.current.active).toBe(true));
    expect(result.current.roomId).toBe("room-existing");
    expect(result.current.open).toBe(false);
    expect(window.location.search).toBe("?returnTo=%2F&roomId=room-existing");
    expect(postSpy).not.toHaveBeenCalled();

    // Clicking the toolbar button toggles the room panel instead of creating a second room.
    act(() => {
      result.current.onRoom?.();
    });
    expect(result.current.open).toBe(true);
    expect(postSpy).not.toHaveBeenCalled();
  });

  it("awaits in-flight room recovery before creating when the user clicks immediately on reload", async () => {
    let resolveList!: (value: unknown) => void;
    vi.spyOn(api, "GET").mockImplementation(
      () => new Promise((resolvePromise) => { resolveList = resolvePromise; }) as never,
    );
    const postSpy = vi.spyOn(api, "POST");
    const reportError = vi.fn();

    const { result } = renderHook(() =>
      usePlayerHostRoom(
        { id: "run-1", gameId: "game-1", purpose: "play" },
        createEnvelope(true),
        undefined,
        reportError,
      ),
    );

    act(() => {
      result.current.onRoom?.();
    });
    await act(async () => {
      resolveList(okResponse({ items: [{ id: "room-recovered", hostRunId: "run-1", status: "open" }] }));
    });

    await waitFor(() => expect(result.current.roomId).toBe("room-recovered"));
    expect(result.current.active).toBe(true);
    expect(result.current.open).toBe(true);
    expect(postSpy).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("re-attaches to the existing open room if POST returns 409 Conflict for the same run", async () => {
    const getSpy = vi.spyOn(api, "GET")
      .mockResolvedValueOnce(okResponse({ items: [] }) as never)
      .mockResolvedValueOnce(
        okResponse({ items: [{ id: "room-conflict", hostRunId: "run-1", status: "open" }] }) as never,
      );
    vi.spyOn(api, "POST").mockResolvedValue(
      errorResponse(409, "CONFLICT", "Room already active") as never,
    );
    const reportError = vi.fn();

    const { result } = renderHook(() =>
      usePlayerHostRoom(
        { id: "run-1", gameId: "game-1", purpose: "play" },
        createEnvelope(true),
        undefined,
        reportError,
      ),
    );
    await waitFor(() => expect(getSpy).toHaveBeenCalledTimes(1));

    act(() => {
      result.current.onRoom?.();
    });
    await waitFor(() => expect(result.current.roomId).toBe("room-conflict"));
    expect(result.current.active).toBe(true);
    expect(result.current.open).toBe(true);
    expect(window.location.search).toBe("?returnTo=%2F&roomId=room-conflict");
    expect(reportError).not.toHaveBeenCalled();
  });

  it("stays closed after onRoomClosed even when originally mounted with initialRoomId", () => {
    window.history.replaceState(null, "", "/play/run-1?returnTo=%2F&roomId=room-initial");
    const { result, rerender } = renderHook(
      ({ initialRoomId }: { initialRoomId?: string }) =>
        usePlayerHostRoom(
          { id: "run-1", gameId: "game-1", purpose: "play" },
          createEnvelope(true),
          initialRoomId,
          vi.fn(),
        ),
      { initialProps: { initialRoomId: "room-initial" } },
    );

    expect(result.current.active).toBe(true);
    expect(result.current.roomId).toBe("room-initial");
    expect(result.current.open).toBe(true);

    act(() => {
      result.current.onRoomClosed();
    });
    rerender({ initialRoomId: "room-initial" });

    expect(result.current.active).toBe(false);
    expect(result.current.roomId).toBeNull();
    expect(window.location.search).toBe("?returnTo=%2F");
  });

  it("does not reopen a closed panel or re-attach a closed room when initialRoomId later syncs", async () => {
    vi.spyOn(api, "GET").mockResolvedValue(okResponse({ items: [] }) as never);
    vi.spyOn(api, "POST").mockResolvedValue(okResponse({ id: "room-new" }) as never);

    const { result, rerender } = renderHook(
      ({ initialRoomId }: { initialRoomId?: string }) =>
        usePlayerHostRoom(
          { id: "run-1", gameId: "game-1", purpose: "play" },
          createEnvelope(true),
          initialRoomId,
          vi.fn(),
        ),
      { initialProps: { initialRoomId: undefined as string | undefined } },
    );

    act(() => {
      result.current.onRoom?.();
    });
    await waitFor(() => expect(result.current.roomId).toBe("room-new"));
    expect(result.current.open).toBe(true);

    // User closes the panel while staying in the room; a later prop sync with the same roomId keeps it closed.
    act(() => {
      result.current.closePanel();
    });
    expect(result.current.open).toBe(false);
    rerender({ initialRoomId: "room-new" });
    expect(result.current.roomId).toBe("room-new");
    expect(result.current.open).toBe(false);

    // User closes the room; a stale prop change back to that roomId must not re-attach it.
    act(() => {
      result.current.onRoomClosed();
    });
    rerender({ initialRoomId: undefined });
    rerender({ initialRoomId: "room-new" });
    expect(result.current.active).toBe(false);
    expect(result.current.roomId).toBeNull();
  });

  it("reads roomId synchronously from window.location on client remount without flashing inactive", () => {
    window.history.replaceState(null, "", "/play/run-1?returnTo=%2F&roomId=room-from-url");
    const getSpy = vi.spyOn(api, "GET").mockResolvedValue(okResponse({ items: [] }) as never);

    const { result } = renderHook(() =>
      usePlayerHostRoom(
        { id: "run-1", gameId: "game-1", purpose: "play" },
        createEnvelope(true),
        undefined,
        vi.fn(),
      ),
    );

    expect(result.current.active).toBe(true);
    expect(result.current.roomId).toBe("room-from-url");
    expect(result.current.open).toBe(false);
    expect(getSpy).not.toHaveBeenCalled();
  });
});

describe("useRoomSocket", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("does not leak closedReason from a previous room when switching roomId directly", async () => {
    const getSpy = vi.spyOn(api, "GET")
      .mockResolvedValueOnce(errorResponse(404, "NOT_FOUND", "closed") as never)
      .mockImplementationOnce(() => new Promise(() => undefined) as never);

    const { result, rerender } = renderHook(
      ({ roomId }: { roomId: string | null }) => useRoomSocket(roomId, vi.fn()),
      { initialProps: { roomId: "room-closed" as string | null } },
    );

    await waitFor(() => expect(result.current.closedReason).toBe("ROOM_CLOSED"));

    rerender({ roomId: "room-fresh" });
    expect(result.current.closedReason).toBeNull();
    expect(result.current.room).toBeNull();
    expect(getSpy).toHaveBeenCalledTimes(2);
  });
});
