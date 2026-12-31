import { fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Schema } from "@/lib/api/types";
import { GameMediaEditor } from "./game-media-editor";

const { notify, upload } = vi.hoisted(() => ({
  notify: vi.fn(),
  upload: vi.fn(),
}));

vi.mock("@/components/toast-provider", () => ({
  useToast: () => ({ notify }),
}));

vi.mock("@/lib/api/client", () => ({
  api: { DELETE: vi.fn() },
  upload,
  ApiError: class ApiError extends Error {},
}));

const sampleGame: Schema<"Game"> = {
  id: "game-1",
  title: "Test Game",
  sortName: "",
  titleLetter: "T",
  description: "",
  developer: "",
  publisher: "",
  genre: "",
  players: null,
  releaseYear: null,
  platformId: "nes",
  platformInstanceId: "dir-1",
  directoryName: "NES",
  status: "published",
  source: "server_import",
  version: 2,
  contentHash: "a".repeat(64),
  favorite: false,
  lastPlayedAtMs: null,
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_000_000,
  media: [],
  tags: [],
};

describe("GameMediaEditor", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("restricts cover input accept attribute to JPEG, PNG, and WebP and blocks GIF uploads", async () => {
    const onChange = vi.fn();
    const { container } = render(<GameMediaEditor game={sampleGame} onChange={onChange} />);
    const inputs = container.querySelectorAll<HTMLInputElement>('input[type="file"]');
    const coverInput = inputs[0];
    expect(coverInput.accept).toBe("image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp");

    const gifFile = new File([new Uint8Array([0x47, 0x49, 0x46, 0x38])], "cover.gif", { type: "image/gif" });
    fireEvent.change(coverInput, { target: { files: [gifFile] } });

    expect(upload).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith({
      tone: "bad",
      message: "不支持 GIF 图片，请上传 JPG、PNG 或 WebP 格式。",
    });

    const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "cover.png", { type: "image/png" });
    upload.mockResolvedValueOnce({ game: sampleGame });
    fireEvent.change(coverInput, { target: { files: [pngFile] } });

    await waitFor(() => expect(upload).toHaveBeenCalledOnce());
    expect(onChange).toHaveBeenCalledOnce();
  });
});
