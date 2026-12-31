import type * as SaveDraftModule from "./save-drafts";
import { act, cleanup, screen } from "@testing-library/react";
import { renderHook } from "@/components/toast-test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSaveSession } from "./use-save-session";
import { disposeRuntime } from "./runtime/dispose-runtime";
import { checkpoint, runFixture, runtimeFixture } from "./player-test-fixture";
import { makeDraft, putDraft, uploadDraft } from "./save-drafts";
import { reclaimProviderContentCache } from "./runtime/provider-dispatcher";
vi.mock("./runtime/provider-dispatcher", () => ({
  reclaimProviderContentCache: vi.fn().mockResolvedValue({ reclaimedBytes: 1, removedObjects: 1 }),
}));
vi.mock("./save-drafts", async () => {
  const original =
    await vi.importActual<typeof SaveDraftModule>("./save-drafts");
  return { ...original, putDraft: vi.fn(), uploadDraft: vi.fn() };
});
beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);
it("provides verified cache recovery for final native saves without a live runtime", async () => {
  const run = runFixture();
  const { result } = renderHook(() => useSaveSession(run, "user-a", true));
  vi.mocked(uploadDraft).mockResolvedValueOnce({ id: "native-id", version: 1 } as Awaited<ReturnType<typeof uploadDraft>>);
  await act(() => result.current.commit({ checkpoint, screenshot: null }, null));
  const reclaim = vi.mocked(putDraft).mock.calls[0][1];
  expect(reclaim).toBeTypeOf("function");
  await reclaim?.({ targetBytes: 1024 });
  expect(reclaimProviderContentCache).toHaveBeenCalledWith(run.envelope, { targetBytes: 1024 });
  expect(vi.mocked(uploadDraft).mock.calls[0][2]).toBe(reclaim);
});
describe("durable native save", () => {
  it("keeps the save screenshot when the export adds no player save point", async () => {
    const runtime = runtimeFixture();
    vi.spyOn(runtime, "checkpoint").mockResolvedValue({ ...checkpoint, screenshot: "UNCHANGED" });
    const screenshot = vi.spyOn(runtime, "screenshot");
    vi.spyOn(runtime, "getCheckpointAvailability").mockReturnValue({ available: false, reason: "UNCHANGED" });
    vi.mocked(uploadDraft).mockResolvedValueOnce({ id: "native-id", version: 1 } as Awaited<ReturnType<typeof uploadDraft>>);
    const run = runFixture();
    run.save = { id: "native-id", version: 1, screenshotUrl: "/api/v1/saves/native-id/screenshot", extinfo: run.extinfo } as NonNullable<typeof run.save>;
    const { result } = renderHook(() => useSaveSession(run, "user-a", true));
    await act(() => result.current.capture(runtime, "EXPORT"));
    expect(screenshot).not.toHaveBeenCalled();
    expect(vi.mocked(putDraft).mock.calls[0][0].screenshot).toBeNull();
  });
  it("still captures the current frame when the target save has no image to keep", async () => {
    const runtime = runtimeFixture();
    vi.spyOn(runtime, "checkpoint").mockResolvedValue({ ...checkpoint, screenshot: "UNCHANGED" });
    const screenshot = vi.spyOn(runtime, "screenshot");
    vi.spyOn(runtime, "getCheckpointAvailability").mockReturnValue({ available: false, reason: "UNCHANGED" });
    vi.mocked(uploadDraft).mockResolvedValueOnce({ id: "native-id", version: 1 } as Awaited<ReturnType<typeof uploadDraft>>);
    const { result } = renderHook(() => useSaveSession(runFixture(), "user-a", true));
    await act(() => result.current.capture(runtime, "EXPORT"));
    expect(screenshot).toHaveBeenCalledOnce();
  });
  it("keeps exact startup identity and does not acknowledge a context-expired commit", async () => {
    const run = runFixture();
    const runtime = runtimeFixture();
    const acknowledge = vi.spyOn(runtime, "acknowledgeCheckpoint");
    vi.mocked(uploadDraft).mockRejectedValue(new Error("运行上下文已过期。"));
    const { result } = renderHook(() => useSaveSession(run, "user-a", true));
    await act(() => result.current.capture(runtime, "EXPORT"));
    expect(putDraft).toHaveBeenCalledOnce();
    expect(result.current.draft?.metadata.extinfo).toEqual(run.extinfo);
    expect(result.current.draft?.userId).toBe("user-a");
    expect(acknowledge).not.toHaveBeenCalled();
    expect(result.current.status).toContain("过期");
  });
  it("retries the same commit and acknowledges only after successful server persistence", async () => {
    const runtime = runtimeFixture();
    const acknowledge = vi.spyOn(runtime, "acknowledgeCheckpoint");
    vi.spyOn(runtime, "getCheckpointAvailability").mockReturnValue({
      available: false,
      reason: "UNCHANGED",
    });
    vi.mocked(uploadDraft).mockRejectedValueOnce(new Error("响应中断"));
    const { result } = renderHook(() =>
      useSaveSession(runFixture(), "user-a", true),
    );
    await act(() => result.current.capture(runtime, "EXPORT"));
    const draft = result.current.draft;
    expect(draft).not.toBeNull();
    vi.mocked(uploadDraft).mockResolvedValueOnce({
      id: "native-id",
      version: 2,
    } as Awaited<ReturnType<typeof uploadDraft>>);
    await act(() => result.current.retry(runtime));
    expect(vi.mocked(uploadDraft).mock.calls[1][0].metadata.commitId).toBe(
      draft?.metadata.commitId,
    );
    expect(acknowledge).toHaveBeenCalledWith(checkpoint);
    expect(result.current.draft).toBeNull();
  });
  it("synchronizes a newer native revision after retry without requiring another event", async () => {
    const run = runFixture();
    const runtime = runtimeFixture();
    const newer = {
      ...checkpoint,
      bytes: new Uint8Array([4, 5, 6]),
      metadata: { revision: "newer" },
    };
    const availability = vi.spyOn(runtime, "getCheckpointAvailability");
    availability.mockReturnValue({
      available: true,
      reason: null,
      revision: "newer",
    });
    const acknowledge = vi
      .spyOn(runtime, "acknowledgeCheckpoint")
      .mockImplementation(async (captured) => {
        if (captured.metadata?.revision === "newer") {
          availability.mockReturnValue({
            available: false,
            reason: "UNCHANGED",
          });
        }
      });
    vi.mocked(uploadDraft)
      .mockRejectedValueOnce(new Error("离线"))
      .mockResolvedValueOnce({ id: "native-id", version: 1 } as Awaited<
        ReturnType<typeof uploadDraft>
      >)
      .mockResolvedValueOnce({ id: "native-id", version: 2 } as Awaited<
        ReturnType<typeof uploadDraft>
      >);
    const { result } = renderHook(() => useSaveSession(run, "user-a", true));
    await act(() => result.current.capture(runtime, "EXPORT"));
    const original = result.current.draft;
    vi.spyOn(runtime, "checkpoint").mockResolvedValue(newer);
    await act(() => result.current.retry(runtime));
    expect(uploadDraft).toHaveBeenCalledTimes(3);
    const retried = vi.mocked(uploadDraft).mock.calls[1][0];
    const latest = vi.mocked(uploadDraft).mock.calls[2][0];
    expect(retried.metadata.commitId).toBe(original?.metadata.commitId);
    expect(latest.metadata.commitId).not.toBe(retried.metadata.commitId);
    expect(latest.saveId).toBe("native-id");
    expect(latest.metadata.version).toBe(1);
    expect(latest.metadata.extinfo).toEqual(run.extinfo);
    expect(
      acknowledge.mock.calls.map(([value]) => value.metadata?.revision),
    ).toEqual(["original", "newer"]);
    expect(result.current.draft).toBeNull();
  });
  it("keeps review checkpoints in memory without durable save traffic and acknowledges native revisions", async () => {
    const run = { ...runFixture(), purpose: "review" as const };
    const runtime = runtimeFixture();
    const acknowledge = vi.spyOn(runtime, "acknowledgeCheckpoint");
    const { result } = renderHook(() => useSaveSession(run, "admin", true));
    await act(() => result.current.capture(runtime, "EXPORT"));
    expect(result.current.preview?.checkpoint).toEqual(checkpoint);
    expect(acknowledge).toHaveBeenCalledWith(checkpoint);
    expect(putDraft).not.toHaveBeenCalled();
    expect(uploadDraft).not.toHaveBeenCalled();
  });
  it("finishes an instant checkpoint without native acknowledgement", async () => {
    const runtime = runtimeFixture();
    const acknowledge = vi
      .spyOn(runtime, "acknowledgeCheckpoint")
      .mockRejectedValue(new Error("PLAYER_RUNTIME_CAPABILITY_UNSUPPORTED"));
    vi.mocked(uploadDraft).mockResolvedValueOnce({
      id: "instant-id",
      version: 1,
    } as Awaited<ReturnType<typeof uploadDraft>>);
    const { result } = renderHook(() =>
      useSaveSession(runFixture(), "user-a", false),
    );
    await act(() => result.current.capture(runtime));
    expect(uploadDraft).toHaveBeenCalledOnce();
    expect(acknowledge).not.toHaveBeenCalled();
    expect(result.current.draft).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("存档已同步。");
    expect(result.current.status).toBe("");
  });
  it("keeps instant new and overwrite choices distinct and freezes the chosen version", async () => {
    const runtime = runtimeFixture();
    const acknowledge = vi.spyOn(runtime, "acknowledgeCheckpoint");
    const saved = {
      id: "instant-id",
      name: "我的进度",
      slot: "slot-2",
      version: 1,
    } as NonNullable<ReturnType<typeof runFixture>["save"]>;
    vi.mocked(uploadDraft)
      .mockResolvedValueOnce(saved)
      .mockResolvedValueOnce({ ...saved, version: 2 })
      .mockResolvedValueOnce({ ...saved, id: "new-id" });
    const { result } = renderHook(() =>
      useSaveSession(runFixture(), "user-a", false),
    );
    await act(() => result.current.capture(runtime));
    expect(vi.mocked(uploadDraft).mock.calls[0][0].saveId).toBeNull();
    await act(() =>
      result.current.capture(runtime, "CAPTURE", result.current.currentSave),
    );
    const overwrite = vi.mocked(uploadDraft).mock.calls[1][0];
    expect(overwrite.saveId).toBe("instant-id");
    expect(overwrite.metadata).toMatchObject({
      name: "我的进度",
      slot: "slot-2",
      version: 1,
    });
    expect(result.current.currentSave?.version).toBe(2);
    await act(() => result.current.capture(runtime, "CAPTURE", null));
    const created = vi.mocked(uploadDraft).mock.calls[2][0];
    expect(created.saveId).toBeNull();
    expect(created.metadata.version).toBeUndefined();
    expect(acknowledge).not.toHaveBeenCalled();
  });
  it("freezes native overwrite id, name, slot, expected version and options", () => {
    const run = runFixture();
    const selected = {
      id: "selected-save",
      name: "我的命名",
      slot: "slot-2",
      version: 7,
    } as NonNullable<typeof run.save>;
    const draft = makeDraft("user-a", run, checkpoint, null, selected, true);
    run.extinfo.runtimeOptions.original = "changed";
    expect(draft.metadata).toMatchObject({
      name: "我的命名",
      slot: "slot-2",
      version: 7,
      extinfo: { runtimeOptions: { original: "value" } },
    });
    expect(draft.saveId).toBe("selected-save");
    expect(draft.metadata.commitId).toBe(draft.id);
  });
});

it("acknowledges J2ME RMS only after delayed persistence and serializes automatic EXPORT", async () => {
  const run = runFixture();
  run.extinfo.checkpointFormat = "j2me-rms-bundle-v1-storage-v1";
  const rms = { ...checkpoint, format: run.extinfo.checkpointFormat };
  const runtime = runtimeFixture();
  const capture = vi.spyOn(runtime, "checkpoint").mockImplementation(async (request) => {
    expect(request?.intent).toBe("EXPORT");
    return rms;
  });
  const availability = vi.spyOn(runtime, "getCheckpointAvailability");
  const acknowledge = vi.spyOn(runtime, "acknowledgeCheckpoint").mockImplementation(async () => {
    availability.mockReturnValue({ available: false, reason: "UNCHANGED" });
  });
  let release!: (value: Awaited<ReturnType<typeof uploadDraft>>) => void;
  vi.mocked(uploadDraft).mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
  const { result } = renderHook(() => useSaveSession(run, "user-a", true));
  await act(async () => { result.current.nativeChanged(runtime); });
  expect(result.current.busy).toBe(true);
  expect(putDraft).toHaveBeenCalledOnce();
  expect(acknowledge).not.toHaveBeenCalled();
  await act(async () => { result.current.nativeChanged(runtime); });
  expect(capture).toHaveBeenCalledOnce();
  await act(async () => { release({ id: "rms-save", version: 1 } as Awaited<ReturnType<typeof uploadDraft>>); });
  expect(uploadDraft).toHaveBeenCalledOnce();
  expect(acknowledge).toHaveBeenCalledWith(rms);
  expect(acknowledge).toHaveBeenCalledOnce();
  expect(result.current.busy).toBe(false);
  expect(result.current.draft).toBeNull();
});
it.each(["RUNNING", "FAILED"] as const)("retains the same native commit when acknowledgement fails while %s", async state => {
  const runtime = runtimeFixture(state);
  const acknowledge = vi.spyOn(runtime, "acknowledgeCheckpoint").mockRejectedValueOnce(new Error("确认失败"));
  vi.spyOn(runtime, "getCheckpointAvailability").mockReturnValue({ available: false, reason: "UNCHANGED" });
  vi.mocked(uploadDraft).mockResolvedValue({ id: "native-id", version: 4 } as Awaited<ReturnType<typeof uploadDraft>>);
  const { result } = renderHook(() => useSaveSession(runFixture(), "user-a", true));
  await act(() => result.current.capture(runtime, "EXPORT"));
  const draft = result.current.draft;
  expect(draft).not.toBeNull();
  expect(putDraft).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  expect(result.current.status).toBe("确认失败");
  expect(result.current.currentSave?.version).toBe(4);
  await act(() => result.current.retry(runtime));
  expect(vi.mocked(uploadDraft).mock.calls[1][0].metadata.commitId).toBe(draft?.metadata.commitId);
  expect(acknowledge).toHaveBeenCalledTimes(2);
  expect(result.current.currentSave?.version).toBe(4);
  expect(result.current.draft).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent("存档已同步。");
});

it.each(["EXITING", "EXITED"] as const)("finishes a persisted native save after the runtime becomes %s", async state => {
  const runtime = runtimeFixture();
  const current = vi.spyOn(runtime, "getState");
  const acknowledge = vi.spyOn(runtime, "acknowledgeCheckpoint").mockRejectedValue(new Error("Aborted"));
  vi.mocked(uploadDraft).mockImplementationOnce(async () => {
    current.mockReturnValue(state);
    return { id: "native-id", version: 4 } as Awaited<ReturnType<typeof uploadDraft>>;
  });
  const { result } = renderHook(() => useSaveSession(runFixture(), "user-a", true));
  await act(async () => { expect(await result.current.capture(runtime, "EXPORT")).toBe(true); });
  expect(acknowledge).not.toHaveBeenCalled();
  expect(result.current.draft).toBeNull();
  expect(result.current.status).toBe("");
  expect(result.current.currentSave?.version).toBe(4);
});

it("finishes persistence when normal exit interrupts native acknowledgement", async () => {
  const runtime = runtimeFixture();
  const current = vi.spyOn(runtime, "getState");
  vi.spyOn(runtime, "acknowledgeCheckpoint").mockImplementation(async () => {
    current.mockReturnValue("EXITED");
    throw new Error("Aborted");
  });
  vi.mocked(uploadDraft).mockResolvedValue({ id: "native-id", version: 4 } as Awaited<ReturnType<typeof uploadDraft>>);
  const { result } = renderHook(() => useSaveSession(runFixture(), "user-a", true));
  await act(async () => { expect(await result.current.capture(runtime, "EXPORT")).toBe(true); });
  expect(result.current.draft).toBeNull();
  expect(result.current.status).toBe("");
});

it("waits for an in-flight native save before committing a newer final snapshot", async () => {
  const runtime = runtimeFixture();
  const newer = { ...checkpoint, bytes: new Uint8Array([7, 8, 9]) };
  let release!: (saved: Awaited<ReturnType<typeof uploadDraft>>) => void;
  vi.mocked(uploadDraft)
    .mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
    .mockResolvedValueOnce({ id: "native-id", version: 2 } as Awaited<ReturnType<typeof uploadDraft>>);
  const { result } = renderHook(() => useSaveSession(runFixture(), "user-a", true));
  await act(async () => { result.current.nativeChanged(runtime); });
  let final!: Promise<boolean>;
  await act(async () => { final = result.current.commit({ checkpoint: newer, screenshot: null }, null); });
  const uploadsBeforePersistence = vi.mocked(uploadDraft).mock.calls.length;
  await act(async () => {
    release({ id: "native-id", version: 1 } as Awaited<ReturnType<typeof uploadDraft>>);
    await final;
  });
  expect(uploadsBeforePersistence).toBe(1);
  expect(uploadDraft).toHaveBeenCalledTimes(2);
  expect(vi.mocked(uploadDraft).mock.calls[1][0]).toMatchObject({ saveId: "native-id", metadata: { version: 1 } });
  expect(result.current.currentSave?.version).toBe(2);
  expect(result.current.draft).toBeNull();
});

it.each([true, false])("waits for the pending native save before unmount (persistence success=%s)", async (succeeds) => {
  const runtime = runtimeFixture();
  const capture = vi.spyOn(runtime, "checkpoint");
  const exit = vi.spyOn(runtime, "exit");
  const availability = vi.spyOn(runtime, "getCheckpointAvailability");
  const acknowledge = vi.spyOn(runtime, "acknowledgeCheckpoint").mockImplementation(async () => {
    availability.mockReturnValue({ available: false, reason: "UNCHANGED" });
  });
  let release!: () => void;
  vi.mocked(uploadDraft).mockImplementationOnce(() => new Promise((resolve, reject) => {
    release = () => succeeds ? resolve({ id: "native-id", version: 1 } as Awaited<ReturnType<typeof uploadDraft>>) : reject(new Error("离线"));
  }));
  const { result } = renderHook(() => useSaveSession(runFixture(), "user-a", true));
  await act(async () => { result.current.nativeChanged(runtime); });
  const draftId = result.current.draft?.id;
  let teardown!: Promise<void>;
  await act(async () => {
    teardown = disposeRuntime(runtime, async (snapshot) => {
      if (!await result.current.commit(snapshot, null)) { throw new Error("草稿尚未同步"); }
    }, result.current.settle);
  });
  expect(capture).toHaveBeenCalledOnce();
  expect(exit).not.toHaveBeenCalled();
  await act(async () => {
    release();
    if (succeeds) { await teardown; }
    else { await expect(teardown).rejects.toThrow("草稿尚未同步"); }
  });
  expect(uploadDraft).toHaveBeenCalledOnce();
  expect(putDraft).toHaveBeenCalledOnce();
  expect(acknowledge).toHaveBeenCalledTimes(succeeds ? 1 : 0);
  expect(exit).toHaveBeenCalledOnce();
  if (succeeds) { expect(result.current.draft).toBeNull(); }
  else { expect(result.current.draft?.id).toBe(draftId); }
});


it.each([true, false])("forks a cross-version restore without overwriting the source (native=%s)", async native => {
  const run = runFixture();
  const source = { id: "precious-source", name: "旧进度", version: 7, slot: null,
    restoreWarning: "core_changed", extinfo: { ...run.extinfo, coreFingerprint: "c".repeat(64) } } as NonNullable<typeof run.save>;
  run.save = source;
  const runtime = runtimeFixture();
  const fork = { ...source, id: "new-progress", version: 1, restoreWarning: "", extinfo: run.extinfo } as typeof source;
  vi.mocked(uploadDraft).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(fork);
  vi.spyOn(runtime, "getCheckpointAvailability").mockReturnValue({ available: false, reason: "UNCHANGED" });
  const { result } = renderHook(() => useSaveSession(run, "user-a", native));
  expect(result.current.currentSave).toBeNull();
  await act(() => result.current.capture(runtime, native ? "EXPORT" : "CAPTURE", source));
  const draft = result.current.draft;
  expect(draft?.saveId).toBeNull();
  expect(draft?.metadata.version).toBeUndefined();
  expect(draft?.metadata.extinfo).toEqual(run.extinfo);
  await act(() => result.current.retry(runtime));
  expect(vi.mocked(uploadDraft).mock.calls[1][0].id).toBe(draft?.id);
  await act(() => result.current.capture(runtime, native ? "EXPORT" : "CAPTURE", result.current.currentSave));
  expect(vi.mocked(uploadDraft).mock.calls[2][0].saveId).toBe("new-progress");
  expect(vi.mocked(uploadDraft).mock.calls.every(([record]) => record.saveId !== source.id)).toBe(true);
  expect(source.version).toBe(7);
});

it("coalesces rapid subsequent nativeChanged bursts into one trailing upload after a quiet window", async () => {
  vi.useFakeTimers();
  try {
    const runtime = runtimeFixture();
    let rev = 1;
    let available = true;
    vi.spyOn(runtime, "getCheckpointAvailability").mockImplementation(() => ({
      available,
      reason: available ? null : "UNCHANGED",
      revision: String(rev),
    }));
    vi.spyOn(runtime, "checkpoint").mockImplementation(async () => ({
      ...checkpoint,
      bytes: new Uint8Array([rev]),
      metadata: { revision: String(rev) },
    }));
    vi.spyOn(runtime, "acknowledgeCheckpoint").mockImplementation(async () => {
      available = false;
    });
    vi.mocked(uploadDraft).mockImplementation(async () => ({
      id: "native-id",
      version: rev,
    }) as Awaited<ReturnType<typeof uploadDraft>>);

    const { result } = renderHook(() => useSaveSession(runFixture(), "user-a", true));
    // First change syncs immediately (leading edge).
    await act(async () => { result.current.nativeChanged(runtime); });
    expect(uploadDraft).toHaveBeenCalledTimes(1);

    // Rapid subsequent bgi.gdb writes reset the quiet window without spamming uploads.
    for (let i = 2; i <= 5; i++) {
      rev = i;
      available = true;
      await act(async () => {
        vi.advanceTimersByTime(500);
        result.current.nativeChanged(runtime);
      });
    }
    expect(uploadDraft).toHaveBeenCalledTimes(1);
    expect(result.current.scheduled).toBe(true);

    // Quiet window elapses -> single trailing upload captures latest revision.
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(uploadDraft).toHaveBeenCalledTimes(2);
    expect(result.current.scheduled).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("flushes a scheduled coalesced background sync immediately on explicit capture and disposeRuntime", async () => {
  vi.useFakeTimers();
  try {
    const runtime = runtimeFixture();
    let rev = 1;
    let available = true;
    vi.spyOn(runtime, "getCheckpointAvailability").mockImplementation(() => ({
      available,
      reason: available ? null : "UNCHANGED",
      revision: String(rev),
    }));
    vi.spyOn(runtime, "checkpoint").mockImplementation(async () => ({
      ...checkpoint,
      bytes: new Uint8Array([rev]),
      metadata: { revision: String(rev) },
    }));
    vi.spyOn(runtime, "acknowledgeCheckpoint").mockImplementation(async () => {
      available = false;
    });
    vi.mocked(uploadDraft).mockImplementation(async () => ({
      id: "native-id",
      version: rev,
    }) as Awaited<ReturnType<typeof uploadDraft>>);

    const { result } = renderHook(() => useSaveSession(runFixture(), "user-a", true));
    await act(async () => { result.current.nativeChanged(runtime); });
    expect(uploadDraft).toHaveBeenCalledTimes(1);

    // Trigger rapid change within quiet window, then explicitly capture (e.g. saveBeforeLeaving).
    rev = 2;
    available = true;
    await act(async () => {
      vi.advanceTimersByTime(300);
      result.current.nativeChanged(runtime);
    });
    expect(result.current.scheduled).toBe(true);
    await act(async () => { expect(await result.current.capture(runtime, "EXPORT")).toBe(true); });
    expect(uploadDraft).toHaveBeenCalledTimes(2);
    expect(result.current.scheduled).toBe(false);

    // Trigger another change within quiet window, then disposeRuntime must flush immediately.
    rev = 3;
    available = true;
    await act(async () => {
      vi.advanceTimersByTime(300);
      result.current.nativeChanged(runtime);
    });
    expect(result.current.scheduled).toBe(true);
    await act(async () => {
      await disposeRuntime(runtime, async (snapshot) => {
        expect(await result.current.commit(snapshot, null)).toBe(true);
      }, result.current.settle);
    });
    expect(uploadDraft).toHaveBeenCalledTimes(3);
    expect(result.current.scheduled).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("automatically retries uploading an unsynced draft when the browser regains connectivity", async () => {
  const runtime = runtimeFixture();
  vi.spyOn(runtime, "getCheckpointAvailability").mockReturnValue({ available: false, reason: "UNCHANGED" });
  vi.mocked(uploadDraft)
    .mockRejectedValueOnce(new Error("离线"))
    .mockResolvedValueOnce({ id: "native-id", version: 1 } as Awaited<ReturnType<typeof uploadDraft>>);
  const { result } = renderHook(() => useSaveSession(runFixture(), "user-a", true));
  await act(() => result.current.capture(runtime, "EXPORT"));
  expect(result.current.draft).not.toBeNull();

  await act(async () => {
    window.dispatchEvent(new Event("online"));
    await Promise.resolve();
  });
  expect(uploadDraft).toHaveBeenCalledTimes(2);
  expect(result.current.draft).toBeNull();
});

it("exposes live chunked save upload progress and clears it once persistence settles", async () => {
  const runtime = runtimeFixture();
  vi.spyOn(runtime, "getCheckpointAvailability").mockReturnValue({ available: false, reason: "UNCHANGED" });
  let finish!: (save: Awaited<ReturnType<typeof uploadDraft>>) => void;
  vi.mocked(uploadDraft).mockImplementationOnce((_draft, _userId, _reclaim, onProgress) => {
    onProgress?.({ uploadedBytes: 3 * 1024 * 1024, totalBytes: 6 * 1024 * 1024 });
    return new Promise((resolve) => { finish = resolve; });
  });
  const { result } = renderHook(() => useSaveSession(runFixture(), "user-a", true));
  let pending!: Promise<boolean>;
  await act(async () => {
    pending = result.current.capture(runtime, "EXPORT");
    await Promise.resolve();
  });
  expect(result.current.uploadProgress).toEqual({
    uploadedBytes: 3 * 1024 * 1024,
    totalBytes: 6 * 1024 * 1024,
  });
  await act(async () => {
    finish({ id: "native-id", version: 1 } as Awaited<ReturnType<typeof uploadDraft>>);
    expect(await pending).toBe(true);
  });
  expect(result.current.uploadProgress).toBeNull();
});
