import type { ReactNode } from "react";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "@/components/toast-test-utils";
import type { Schema } from "@/lib/api/types";
import type { ContentLoading } from "@/features/player/content-loading";
import { GameDetailContent } from "./game-detail-content";

vi.mock("@/lib/use-resource", () => ({
  useResource: () => ({
    data: {
      cores: [{ id: "ppsspp", name: "PPSSPP", fingerprint: "b".repeat(64), platformIds: ["psp"] }],
      platforms: [{ id: "psp", name: "PlayStation Portable" }],
    },
    loading: false,
    error: "",
  }),
}));
vi.mock("@/lib/use-phone-layout", () => ({usePhoneLayout: () => false}));
vi.mock("./detail-title", () => ({DetailTitle: ({title}: {title: string}) => <h1>{title}</h1>}));
vi.mock("./detail-similar-games", () => ({
  DetailSimilarGames: ({gameId}: {gameId: string}) => <section data-testid="similar-games" data-game-id={gameId} />,
}));
vi.mock("@/features/player/content-loading", () => ({targetContentLoading: () => "ON_DEMAND_AND_PRELOAD"}));
vi.mock("@/features/player/launch-button", () => ({
  LaunchButton: ({children, contentLoading = "ON_DEMAND", variant}: {children: ReactNode; contentLoading?: ContentLoading; variant?: string}) =>
    <button data-content-loading={contentLoading} data-variant={variant}>{children}</button>,
}));
afterEach(cleanup);

const game: Schema<"Game"> = {
  id: "game", platformInstanceId: "directory", directoryName: "PSP", platformId: "psp",
  title: "测试游戏", titleLetter: "#", sortName: "", description: "", developer: "", publisher: "", genre: "", players: null,
  releaseYear: null, status: "published", source: "server_import", version: 1,
  contentHash: "a".repeat(64), tags: [], media: [], favorite: false, lastPlayedAtMs: null,
  createdAtMs: 0, updatedAtMs: 0,
};
const save: Schema<"Save"> = {
  id: "save", name: "进度", kind: "game_save", slot: null, version: 1,
  sizeBytes: 1024, createdAtMs: 0, updatedAtMs: 0, screenshotUrl: null,
  restorable: true, restoreReason: "", restoreWarning: "", game,
  extinfo: {coreId: "ppsspp", providerId: "retrom-runtime", targetId: "ppsspp",
    coreFingerprint: "b".repeat(64), romHash: game.contentHash, checkpointFormat: "ppsspp-game-save-v1-storage-v1",
    content: {kind: "SINGLE_FILE", entryFile: "game.iso"}, runtimeOptions: {}},
};
const detail: Schema<"GameDetail"> = {
  game, files: [], coreIds: ["ppsspp"], defaultCoreId: "ppsspp", saves: [save], favoriteFolderIds: [],
  runtimeConfig: {content: {kind: "SINGLE_FILE", entryFile: "game.iso"}},
};

it("uses the selected loading mode for every game-detail launch, including individual saved progress", () => {
  render(<GameDetailContent detail={detail} mode="user" busy={false}
    onFavorite={vi.fn()} onReview={vi.fn()} onChange={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", {name: "启动选项"}));
  const loading = screen.getByRole("combobox", {name: "内容加载"});
  for (const mode of ["PRELOAD", "ON_DEMAND"] as const) {
    fireEvent.change(loading, {target: {value: mode}});
    for (const name of ["重新开始游戏", "从存档继续", "从这里继续"]) {
      expect(screen.getByRole("button", {name})).toHaveAttribute("data-content-loading", mode);
    }
  }
  expect(screen.getByRole("button", {name: "从这里继续"})).toHaveAttribute("data-variant", "secondary");
});

it("links the directory name and encoded tag ids to the filtered library", () => {
  const tagged: Schema<"GameDetail"> = {
    ...detail,
    game: {
      ...game,
      tags: [{ id: "tag/hack+1", name: "hack", nsfw: false, version: 1, gameCount: 5 }],
    },
  };
  render(<GameDetailContent detail={tagged} mode="user" busy={false}
    onFavorite={vi.fn()} onReview={vi.fn()} onChange={vi.fn()} />);
  expect(screen.getByRole("link", {name: "PSP"})).toHaveAttribute("href", "/library?platformInstanceId=directory");
  expect(screen.getByRole("link", {name: "hack"})).toHaveAttribute("href", "/library?tagId=tag%2Fhack%2B1");
});

it("keeps the directory name as plain text while reviewing an unpublished game", () => {
  render(<GameDetailContent detail={detail} mode="review" busy={false}
    onFavorite={vi.fn()} onReview={vi.fn()} onChange={vi.fn()} />);
  expect(screen.queryByRole("link", {name: "PSP"})).toBeNull();
  expect(screen.getAllByText("PSP").length).toBeGreaterThan(0);
});

it("renders missing text facts with muted dashes and resolves platform and save core names from catalog", () => {
  const view = render(<GameDetailContent detail={detail} mode="user" busy={false}
    onFavorite={vi.fn()} onReview={vi.fn()} onChange={vi.fn()} />);
  expect(screen.getByText("PlayStation Portable")).toBeInTheDocument();
  expect(view.container.querySelector(".save-library-card-meta")).toHaveTextContent("PPSSPP");
  const missing = view.container.querySelectorAll(".game-detail-fact strong.is-missing");
  expect(missing).toHaveLength(5);
  expect(Array.from(missing).every(node => node.textContent === "—")).toBe(true);
  expect(view.container.querySelector(".game-detail-feature-preview")).toHaveAttribute("data-empty", "true");
});

it("shows a non-interactive badge instead of a single tab when only save screenshot is present", () => {
  const coverMedia: Schema<"GameMedia"> = {
    id: "cov", kind: "cover", url: "/cover.png", mediaType: "image/png", ordinal: 0,
  };
  const withShot: Schema<"GameDetail"> = {
    ...detail,
    game: { ...game, media: [coverMedia] },
    saves: [{ ...save, screenshotUrl: "/shot.png" }],
  };
  const view = render(<GameDetailContent detail={withShot} mode="user" busy={false}
    onFavorite={vi.fn()} onReview={vi.fn()} onChange={vi.fn()} />);
  expect(screen.queryByRole("tablist")).toBeNull();
  expect(screen.getByText("最近存档")).toBeInTheDocument();
  const images = Array.from(view.container.querySelectorAll("img"));
  expect(images.length).toBeGreaterThanOrEqual(5);
  expect(images.every((img) => img.getAttribute("loading") === "eager")).toBe(true);
});

it("renders an integrated tab switcher when both save screenshot and video exist and fades single-source video badge while playing", () => {
  const videoMedia: Schema<"GameMedia"> = {
    id: "vid", kind: "video", url: "/preview.mp4", mediaType: "video/mp4", ordinal: 0,
  };
  const both: Schema<"GameDetail"> = {
    ...detail,
    game: { ...game, media: [videoMedia] },
    saves: [{ ...save, screenshotUrl: "/shot.png" }],
  };
  const bothView = render(<GameDetailContent detail={both} mode="user" busy={false}
    onFavorite={vi.fn()} onReview={vi.fn()} onChange={vi.fn()} />);
  expect(screen.getByRole("tablist", { name: "游戏预览内容" })).toBeInTheDocument();
  expect(screen.getByRole("tab", { name: "最近存档" })).toHaveAttribute("aria-selected", "true");
  fireEvent.click(screen.getByRole("tab", { name: "视频预览" }));
  expect(screen.getByRole("tab", { name: "视频预览" })).toHaveAttribute("aria-selected", "true");
  expect(bothView.container.querySelector("video")).toHaveAttribute("src", "/preview.mp4");
  bothView.unmount();

  const videoOnly: Schema<"GameDetail"> = {
    ...detail,
    game: { ...game, media: [videoMedia] },
    saves: [],
  };
  const videoView = render(<GameDetailContent detail={videoOnly} mode="user" busy={false}
    onFavorite={vi.fn()} onReview={vi.fn()} onChange={vi.fn()} />);
  const badge = screen.getByText("视频预览");
  expect(badge).not.toHaveAttribute("data-hidden");
  const videoEl = videoView.container.querySelector("video")!;
  fireEvent.play(videoEl);
  expect(badge).toHaveAttribute("data-hidden", "true");
  fireEvent.pause(videoEl);
  expect(badge).not.toHaveAttribute("data-hidden");
});

it("copies the canonical game detail URL and opens a manual-copy fallback dialog when clipboard fails", async () => {
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("blocked"));
  const originalClipboard = navigator.clipboard;
  const originalExecCommand = document.execCommand;
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  Object.defineProperty(document, "execCommand", { configurable: true, value: vi.fn().mockReturnValue(false) });
  try {
    render(<GameDetailContent detail={detail} mode="user" busy={false}
      onFavorite={vi.fn()} onReview={vi.fn()} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "复制游戏链接" }));
    expect(await screen.findByRole("status")).toHaveTextContent("已复制游戏链接");
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/games/game`);
    expect(screen.getByRole("button", { name: "已复制游戏链接" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "已复制游戏链接" }));
    const dialog = await screen.findByRole("dialog", { name: "复制游戏链接" });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "游戏分享链接" })).toHaveValue(`${window.location.origin}/games/game`);
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(screen.queryByRole("dialog", { name: "复制游戏链接" })).not.toBeInTheDocument();
  } finally {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: originalClipboard });
    Object.defineProperty(document, "execCommand", { configurable: true, value: originalExecCommand });
  }
});

it("hides the share link button in review mode", () => {
  render(<GameDetailContent detail={detail} mode="review" busy={false}
    onFavorite={vi.fn()} onReview={vi.fn()} onChange={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "复制游戏链接" })).not.toBeInTheDocument();
});

it("renders DetailSimilarGames only in user mode and never in admin or review modes", () => {
  const userView = render(<GameDetailContent detail={detail} mode="user" busy={false}
    onFavorite={vi.fn()} onReview={vi.fn()} onChange={vi.fn()} />);
  expect(screen.getByTestId("similar-games")).toHaveAttribute("data-game-id", "game");
  userView.unmount();

  const adminView = render(<GameDetailContent detail={detail} mode="admin" busy={false}
    onFavorite={vi.fn()} onReview={vi.fn()} onChange={vi.fn()} />);
  expect(screen.queryByTestId("similar-games")).toBeNull();
  adminView.unmount();

  render(<GameDetailContent detail={detail} mode="review" busy={false}
    onFavorite={vi.fn()} onReview={vi.fn()} onChange={vi.fn()} />);
  expect(screen.queryByTestId("similar-games")).toBeNull();
});
