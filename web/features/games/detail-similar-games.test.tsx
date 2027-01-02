import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Game } from "@/lib/api/types";
import { readGameReturnPath } from "@/lib/return-path";
import { clearViewCache, getSeededGamePreview } from "@/lib/view-cache";
import { DetailSimilarGames } from "./detail-similar-games";

const mocks = vi.hoisted(() => ({
  loadSimilarGames: vi.fn(),
}));

vi.mock("@/features/library/api", async (original) => ({
  ...(await original<object>()),
  loadSimilarGames: mocks.loadSimilarGames,
}));

function makeGame(id: string, title: string): Game {
  return {
    id,
    version: 1,
    title,
    platformId: "neogeo",
    platformInstanceId: "dir-fbneo",
    directoryName: "FBNeo 街机",
    titleLetter: "H",
    sortName: "",
    description: "",
    developer: "SNK",
    publisher: "SNK",
    genre: "横版射击",
    players: "2",
    releaseYear: 1998,
    status: "published",
    source: "server_import",
    contentHash: id,
    favorite: false,
    tags: [],
    media: [],
    createdAtMs: 1,
    updatedAtMs: 1,
    lastPlayedAtMs: null,
  };
}

beforeEach(() => {
  clearViewCache();
  window.sessionStorage.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("DetailSimilarGames", () => {
  it("loads similar games asynchronously, toggles excludeHack, and seeds preview + returnTo on click", async () => {
    const game2 = makeGame("g-ms2", "合金弹头 2");
    const gameHack = makeGame("g-ms-hack", "合金弹头 2 无敌改版");
    mocks.loadSimilarGames
      .mockResolvedValueOnce({ source: "semantic", items: [game2] })
      .mockResolvedValueOnce({ source: "semantic", items: [game2, gameHack] });

    render(<DetailSimilarGames gameId="g-ms1" />);

    expect(await screen.findByRole("heading", { name: "相似游戏" })).toBeVisible();
    expect(screen.getByText("基于 AI 语义向量推荐的相似作品")).toBeVisible();
    expect(mocks.loadSimilarGames).toHaveBeenCalledWith(
      "g-ms1",
      { limit: 12, excludeHack: true },
      expect.any(AbortSignal),
    );

    const cardLink = screen.getByRole("link", { name: /合金弹头 2/u });
    expect(cardLink).toHaveAttribute("href", "/games/g-ms2");
    fireEvent.click(cardLink);
    expect(getSeededGamePreview("g-ms2")).toEqual(game2);
    expect(readGameReturnPath("g-ms2")).toBe("/games/g-ms1");

    const includeButton = screen.getByRole("button", { name: "包含改版" });
    fireEvent.click(includeButton);
    await waitFor(() =>
      expect(mocks.loadSimilarGames).toHaveBeenLastCalledWith(
        "g-ms1",
        { limit: 12, excludeHack: false },
        expect.any(AbortSignal),
      ),
    );
    expect(await screen.findByRole("link", { name: /合金弹头 2 无敌改版/u })).toBeVisible();
    expect(includeButton).toHaveAttribute("aria-pressed", "true");
  });

  it("hides the entire section when no similar games are returned", async () => {
    mocks.loadSimilarGames.mockResolvedValueOnce({ source: "metadata", items: [] });
    const view = render(<DetailSimilarGames gameId="g-empty" />);
    await waitFor(() => expect(mocks.loadSimilarGames).toHaveBeenCalledTimes(1));
    expect(view.container.querySelector(".game-detail-similar")).toBeNull();
    expect(screen.queryByRole("heading", { name: "相似游戏" })).toBeNull();
  });

  it("shows metadata fallback description when source is metadata", async () => {
    mocks.loadSimilarGames.mockResolvedValueOnce({
      source: "metadata",
      items: [makeGame("g-contra", "魂斗罗")],
    });
    render(<DetailSimilarGames gameId="g-ms1" />);
    expect(await screen.findByText("基于标签、厂商与类型推荐的相似作品")).toBeVisible();
  });
});
