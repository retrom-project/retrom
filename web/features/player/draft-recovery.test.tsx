import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DraftRecovery } from "./draft-recovery";
import type { SaveDraft } from "./save-drafts";
import type { SaveUploadProgress } from "./draft-upload";

const { listDrafts, uploadDraft, removeDraft, exportDraft } = vi.hoisted(() => ({
  listDrafts: vi.fn<() => Promise<SaveDraft[]>>(),
  uploadDraft: vi.fn<
    (
      draft: SaveDraft,
      userId: string,
      reclaim?: unknown,
      onProgress?: (progress: SaveUploadProgress) => void,
    ) => Promise<void>
  >(),
  removeDraft: vi.fn(),
  exportDraft: vi.fn(),
}));

vi.mock("@/features/auth/auth-provider", () => ({
  useAuth: () => ({ context: { user: { id: "user-1" } } }),
}));

vi.mock("./save-drafts", () => ({
  listDrafts,
  uploadDraft,
  removeDraft,
  exportDraft,
}));

const sampleDraft = (id: string, recoveryError?: string): SaveDraft => ({
  id,
  userId: "user-1",
  gameId: "game-1",
  gameTitle: "Test Game",
  createdAtMs: 1_700_000_000_000,
  metadata: {
    commitId: id,
    runId: "run-1",
    name: "手动存档",
    kind: "checkpoint",
    slot: null,
    extinfo: {
      coreId: "fceumm",
      providerId: "emulatorjs",
      targetId: "fceumm",
      coreFingerprint: "sha256:core",
      romHash: "a".repeat(64),
      checkpointFormat: "emulatorjs-state-v1-storage-v1",
      runtimeOptions: {},
      content: { kind: "SINGLE_FILE" },
    },
  },
  saveId: null,
  payload: new Blob([new Uint8Array([1, 2, 3])]),
  screenshot: null,
  checkpointMetadata: null,
  ...(recoveryError ? { recoveryError } : {}),
});

describe("DraftRecovery", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("auto-uploads recoverable drafts on online, shows chunk upload progress, and skips permanent recovery errors", async () => {
    const recoverable = sampleDraft("draft-ok");
    const blocked = sampleDraft("draft-err", "存档版本冲突");
    listDrafts.mockResolvedValueOnce([recoverable, blocked]).mockResolvedValueOnce([blocked]);
    let resolveUpload!: () => void;
    uploadDraft.mockImplementationOnce((_draft, _userId, _reclaim, onProgress) => {
      onProgress?.({ uploadedBytes: 5 * 1024 * 1024, totalBytes: 10 * 1024 * 1024 });
      return new Promise<void>((resolve) => {
        resolveUpload = resolve;
      });
    });

    render(<DraftRecovery />);
    await screen.findByText("未同步的存档");
    expect(uploadDraft).not.toHaveBeenCalled();

    window.dispatchEvent(new Event("online"));
    await waitFor(() =>
      expect(uploadDraft).toHaveBeenCalledWith(recoverable, "user-1", undefined, expect.any(Function)),
    );
    expect(await screen.findByText(/50% \(5\.0 \/ 10\.0 MB\)/u)).toBeTruthy();

    resolveUpload();
    expect(uploadDraft).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(listDrafts).toHaveBeenCalledTimes(2));
  });
});
