import { expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/client";
import type { Directory, Schema } from "@/lib/api/types";
import { createRecommendedDirectories, recommendedDirectories } from "./recommended-directories";
import { categoryForPlatform, categoryLabelForPlatform } from "./platform-category";

const catalog: Schema<"RuntimeCatalog"> = {
  platforms: ["nes", "snes", "j2me", "rpgmaker", "gba"].map((id) => ({ id, name: id })),
  cores: [
    { id: "fceumm", name: "NES", fingerprint: "installed", platformIds: ["nes"] },
    { id: "snes9x", name: "SNES", fingerprint: "installed", platformIds: ["snes"] },
    { id: "j2me", name: "Java", fingerprint: "", platformIds: ["j2me"] },
    { id: "rpgmaker", name: "RPG Maker", fingerprint: null, platformIds: ["rpgmaker"] },
  ], providers: [], bindings: [],
};
function directory(input: Schema<"DirectoryWriteRequest">, id = input.slug): Directory {
  return { ...input, id, version: 1, gameCount: 0 };
}

it("recommends only installed platform/core pairs while retaining valid multi-target cores", () => {
  expect(recommendedDirectories(catalog).map((item) => item.platformId)).toEqual(["nes", "snes", "rpgmaker"]);
  expect(recommendedDirectories({ ...catalog, cores: [] })).toEqual([]);
  expect(recommendedDirectories({ ...catalog, platforms: [] })).toEqual([]);
});

it("preserves customized and disabled recommendations and makes repeat clicks idempotent", async () => {
  const templates = recommendedDirectories(catalog);
  const customized = { ...directory(templates[0]), name: "我的精选", defaultCoreId: "other-nes", coreIds: ["other-nes"], enabled: false };
  const equivalent = { ...directory(templates[1]), name: "收藏目录", slug: "my-custom-snes" };
  const active = [customized, equivalent];
  const preserved = structuredClone(active);
  const actions = {
    list: async () => [...active],
    create: vi.fn(async (input: Schema<"DirectoryWriteRequest">) => { const item = directory(input); active.push(item); return item; }),
  };
  expect(await createRecommendedDirectories(templates, actions, new AbortController().signal)).toMatchObject({ created: 1, existing: 2, failures: [] });
  expect(active.slice(0, 2)).toEqual(preserved);
  actions.create.mockClear();
  expect(await createRecommendedDirectories(templates, actions, new AbortController().signal)).toMatchObject({ created: 0, existing: 3, failures: [] });
  expect(actions.create).not.toHaveBeenCalled();
});

it("confirms concurrent creations by rereading instead of treating every 409 as success", async () => {
  const templates = recommendedDirectories(catalog).slice(0, 2);
  const active: Directory[] = [];
  const summary = await createRecommendedDirectories(templates, {
    list: async () => [...active],
    create: async (input) => {
      if (input.platformId === "nes") { active.push(directory(input)); }
      throw new ApiError("VERSION_CONFLICT", "conflict", 409);
    },
  }, new AbortController().signal);
  expect(summary).toMatchObject({ created: 0, existing: 1 });
  expect(summary.failures.map((item) => item.name)).toEqual([templates[1].name]);
});

it("does not create remaining directories after navigation aborts or permission is lost", async () => {
  const controller = new AbortController();
  const templates = recommendedDirectories(catalog);
  const create = vi.fn(async (input: Schema<"DirectoryWriteRequest">) => { controller.abort(); return directory(input); });
  expect(await createRecommendedDirectories(templates, { list: async () => [], create }, controller.signal)).toMatchObject({ created: 1 });
  expect(create).toHaveBeenCalledTimes(1);
  const denied = vi.fn(async () => { throw new ApiError("FORBIDDEN", "forbidden", 403); });
  expect((await createRecommendedDirectories(templates, { list: async () => [], create: denied }, new AbortController().signal)).failures).toHaveLength(1);
  expect(denied).toHaveBeenCalledTimes(1);
});

it("classifies love2d under runtime engines and recommends the LÖVE directory when installed", () => {
  expect(categoryForPlatform("love2d")).toBe("runtime");
  expect(categoryLabelForPlatform("love2d")).toBe("游戏引擎与运行环境");
  expect(categoryForPlatform("softpal")).toBe("visual-novel");
  expect(categoryLabelForPlatform("softpal")).toBe("视觉小说");
  const loveCatalog: Schema<"RuntimeCatalog"> = {
    platforms: [{ id: "love2d", name: "LÖVE" }],
    cores: [{ id: "love", name: "LÖVE (love.js)", fingerprint: "installed", platformIds: ["love2d"] }],
    providers: [],
    bindings: [],
  };
  expect(recommendedDirectories(loveCatalog)).toEqual([{
    platformId: "love2d",
    defaultCoreId: "love",
    name: "LÖVE",
    description: "",
    coreIds: ["love"],
    enabled: true,
    slug: "love2d-love",
  }]);
});

it("classifies wolf under runtime engines and recommends the WOLF RPG Editor directory when installed", () => {
  expect(categoryForPlatform("wolf")).toBe("runtime");
  expect(categoryLabelForPlatform("wolf")).toBe("游戏引擎与运行环境");
  const wolfCatalog: Schema<"RuntimeCatalog"> = {
    platforms: [{ id: "wolf", name: "WOLF RPG Editor" }],
    cores: [{ id: "wolf_web", name: "WOLF RPG Editor (wolf-web)", fingerprint: "installed", platformIds: ["wolf"] }],
    providers: [],
    bindings: [],
  };
  expect(recommendedDirectories(wolfCatalog)).toEqual([{
    platformId: "wolf",
    defaultCoreId: "wolf_web",
    name: "WOLF RPG Editor",
    description: "",
    coreIds: ["wolf_web"],
    enabled: true,
    slug: "wolf-wolf-web",
  }]);
});

it("classifies mrp under runtime engines and recommends the Mythroad (MRP) directory when installed", () => {
  expect(categoryForPlatform("mrp")).toBe("runtime");
  expect(categoryLabelForPlatform("mrp")).toBe("游戏引擎与运行环境");
  const mrpCatalog: Schema<"RuntimeCatalog"> = {
    platforms: [{ id: "mrp", name: "Mythroad (MRP)" }],
    cores: [{ id: "vmrp", name: "VMRP", fingerprint: "installed", platformIds: ["mrp"] }],
    providers: [],
    bindings: [],
  };
  expect(recommendedDirectories(mrpCatalog)).toEqual([{
    platformId: "mrp",
    defaultCoreId: "vmrp",
    name: "Mythroad (MRP)",
    description: "",
    coreIds: ["vmrp"],
    enabled: true,
    slug: "mrp-vmrp",
  }]);
});

it("classifies symbian under runtime engines and recommends the Symbian S60 directory when installed", () => {
  expect(categoryForPlatform("symbian")).toBe("runtime");
  expect(categoryLabelForPlatform("symbian")).toBe("游戏引擎与运行环境");
  const symbianCatalog: Schema<"RuntimeCatalog"> = {
    platforms: [{ id: "symbian", name: "Symbian S60" }],
    cores: [{ id: "eka2l1", name: "EKA2L1", fingerprint: "installed", platformIds: ["symbian"] }],
    providers: [],
    bindings: [],
  };
  expect(recommendedDirectories(symbianCatalog)).toEqual([{
    platformId: "symbian",
    defaultCoreId: "eka2l1",
    name: "Symbian S60",
    description: "",
    coreIds: ["eka2l1"],
    enabled: true,
    slug: "symbian-eka2l1",
  }]);
});

it("classifies gamecube under consoles and recommends the Nintendo GameCube directory when installed", () => {
  expect(categoryForPlatform("gamecube")).toBe("console");
  expect(categoryLabelForPlatform("gamecube")).toBe("家用主机");
  const gamecubeCatalog: Schema<"RuntimeCatalog"> = {
    platforms: [{ id: "gamecube", name: "Nintendo GameCube" }],
    cores: [{ id: "dolphin", name: "Dolphin", fingerprint: "installed", platformIds: ["gamecube"] }],
    providers: [],
    bindings: [],
  };
  expect(recommendedDirectories(gamecubeCatalog)).toEqual([{
    platformId: "gamecube",
    defaultCoreId: "dolphin",
    name: "Nintendo GameCube",
    description: "",
    coreIds: ["dolphin"],
    enabled: true,
    slug: "gamecube-dolphin",
  }]);
});

it("classifies wii under consoles and recommends the Nintendo Wii directory when installed", () => {
  expect(categoryForPlatform("wii")).toBe("console");
  expect(categoryLabelForPlatform("wii")).toBe("家用主机");
  const wiiCatalog: Schema<"RuntimeCatalog"> = {
    platforms: [{ id: "wii", name: "Nintendo Wii" }],
    cores: [{ id: "dolphin", name: "Dolphin", fingerprint: "installed", platformIds: ["wii"] }],
    providers: [],
    bindings: [],
  };
  expect(recommendedDirectories(wiiCatalog)).toEqual([{
    platformId: "wii",
    defaultCoreId: "dolphin",
    name: "Nintendo Wii",
    description: "",
    coreIds: ["dolphin"],
    enabled: true,
    slug: "wii-dolphin",
  }]);
});

it("classifies qlie under visual novels and recommends the QLIE directory when installed", () => {
  expect(categoryForPlatform("qlie")).toBe("visual-novel");
  expect(categoryLabelForPlatform("qlie")).toBe("视觉小说");
  const qlieCatalog: Schema<"RuntimeCatalog"> = {
    platforms: [{ id: "qlie", name: "QLIE" }],
    cores: [{ id: "qlie", name: "QLIE (CrySirror)", fingerprint: "installed", platformIds: ["qlie"] }],
    providers: [],
    bindings: [],
  };
  expect(recommendedDirectories(qlieCatalog)).toEqual([{
    platformId: "qlie",
    defaultCoreId: "qlie",
    name: "QLIE",
    description: "",
    coreIds: ["qlie"],
    enabled: true,
    slug: "qlie-qlie",
  }]);
});

it("classifies n2system under visual novels and recommends the N2System directory when installed", () => {
  expect(categoryForPlatform("n2system")).toBe("visual-novel");
  expect(categoryLabelForPlatform("n2system")).toBe("视觉小说");
  const n2systemCatalog: Schema<"RuntimeCatalog"> = {
    platforms: [{ id: "n2system", name: "N2System" }],
    cores: [{ id: "n2system", name: "N2System (CrySirror)", fingerprint: "installed", platformIds: ["n2system"] }],
    providers: [],
    bindings: [],
  };
  expect(recommendedDirectories(n2systemCatalog)).toEqual([{
    platformId: "n2system",
    defaultCoreId: "n2system",
    name: "N2System",
    description: "",
    coreIds: ["n2system"],
    enabled: true,
    slug: "n2system-n2system",
  }]);
});
