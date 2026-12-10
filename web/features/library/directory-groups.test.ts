import { expect, it } from "vitest";
import type { Directory } from "@/lib/api/types";
import { groupPopulatedDirectories, totalDirectoryGames } from "./directory-groups";

function dir(
  id: string,
  name: string,
  platformId: string,
  gameCount: number,
  enabled = true,
): Directory {
  return {
    id,
    name,
    slug: id,
    description: "",
    platformId,
    defaultCoreId: "core",
    coreIds: ["core"],
    enabled,
    gameCount,
    version: 1,
  };
}

it("filters empty or disabled directories, orders groups canonically, and sorts names by pinyin/latin", () => {
  const directories = [
    dir("empty", "空目录", "nes", 0, true),
    dir("disabled", "停用目录", "gba", 50, false),
    dir("vn", "KiriKiri 视觉小说", "kirikiri", 12),
    dir("gba", "Game Boy Advance", "gba", 120),
    dir("gbc", "GBC 经典", "gbc", 30),
    dir("arcade", "街机精选", "arcade", 200),
    dir("nes", "红白机", "nes", 80),
    dir("snes", "超级任天堂", "snes", 60),
  ];

  const groups = groupPopulatedDirectories(directories);
  expect(groups.map((group) => group.id)).toEqual(["arcade", "console", "handheld", "visual-novel"]);
  expect(groups[1].items.map((item) => item.id)).toEqual(["snes", "nes"]);
  expect(groups[2].totalGames).toBe(150);
  expect(totalDirectoryGames(directories)).toBe(502);
});

it("filters directories by name, platform id, or slug", () => {
  const directories = [
    dir("gba-cn", "掌机汉化", "gba", 42),
    dir("psx", "PlayStation", "psx", 18),
  ];
  expect(groupPopulatedDirectories(directories, "gba").map((g) => g.items[0]?.id)).toEqual(["gba-cn"]);
  expect(groupPopulatedDirectories(directories, "play").map((g) => g.items[0]?.id)).toEqual(["psx"]);
  expect(groupPopulatedDirectories(directories, "none")).toEqual([]);
});
