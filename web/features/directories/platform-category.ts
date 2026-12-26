export type DirectoryCategory =
  | "arcade"
  | "console"
  | "handheld"
  | "computer"
  | "visual-novel"
  | "runtime"
  | "other";

export const directoryCategories: ReadonlyArray<{
  id: DirectoryCategory;
  label: string;
}> = [
  { id: "arcade", label: "街机" },
  { id: "console", label: "家用主机" },
  { id: "handheld", label: "掌机" },
  { id: "computer", label: "电脑" },
  { id: "visual-novel", label: "视觉小说" },
  { id: "runtime", label: "游戏引擎与运行环境" },
  { id: "other", label: "其他" },
];

// A directory inherits its category from its base platform, including custom directories.
export const platformCategory: Readonly<Record<string, DirectoryCategory>> = {
  "3do": "console",
  ai5win: "visual-novel",
  amiga: "computer",
  amigacd32: "console",
  amstradcpc: "computer",
  apple2: "computer",
  arcade: "arcade",
  arduboy: "handheld",
  artemis: "visual-novel",
  atari2600: "console",
  atari5200: "console",
  atari7800: "console",
  atari800: "computer",
  atarijaguar: "console",
  atarist: "computer",
  atom: "computer",
  atomiswave: "arcade",
  avg32: "visual-novel",
  bbc: "computer",
  bbkrpg: "computer",
  bgi: "visual-novel",
  butterscotch: "runtime",
  c128: "computer",
  c64: "computer",
  catsystem2: "visual-novel",
  cavestory: "runtime",
  cdi: "console",
  channelf: "console",
  cmvs: "visual-novel",
  colecovision: "console",
  daphne: "arcade",
  doom: "runtime",
  dos: "computer",
  dreamcast: "console",
  fds: "console",
  flash: "runtime",
  fvp: "visual-novel",
  gamegear: "handheld",
  gba: "handheld",
  gbc: "handheld",
  gx4000: "console",
  intellivision: "console",
  j2me: "runtime",
  kirikiri: "visual-novel",
  lavax: "computer",
  livemaker: "visual-novel",
  love2d: "runtime",
  lutro: "runtime",
  lynx: "handheld",
  mastersystem: "console",
  megadrive: "console",
  megaduck: "handheld",
  model3: "arcade",
  mrp: "runtime",
  msx: "computer",
  multivision: "console",
  n64: "console",
  naomi: "arcade",
  naomi2: "arcade",
  nds: "handheld",
  neogeocd: "console",
  nes: "console",
  ngpc: "handheld",
  nintendo3ds: "handheld",
  odyssey2: "console",
  ons: "visual-novel",
  openbor: "runtime",
  pc88: "computer",
  pc98: "computer",
  pce: "console",
  pcecd: "console",
  pcfx: "console",
  pet: "computer",
  pico: "console",
  pico8: "runtime",
  plus4: "computer",
  pokemini: "handheld",
  ps2: "console",
  psp: "handheld",
  psx: "console",
  pv1000: "console",
  reallive: "visual-novel",
  renpy: "visual-novel",
  rpgmaker: "runtime",
  samcoupe: "computer",
  satellaview: "console",
  saturn: "console",
  scummvm: "runtime",
  siglus: "visual-novel",
  sega32x: "console",
  segacd: "console",
  sg1000: "console",
  sgb: "handheld",
  shiina: "visual-novel",
  snes: "console",
  softpal: "visual-novel",
  supergrafx: "console",
  supervision: "handheld",
  symbian: "runtime",
  system3: "visual-novel",
  systemnnn: "visual-novel",
  thomson: "computer",
  tic80: "runtime",
  tyranoscript: "visual-novel",
  uzebox: "console",
  vectrex: "console",
  vic20: "computer",
  virtualboy: "console",
  wasm4: "runtime",
  wolf: "runtime",
  wonderswan: "handheld",
  x68000: "computer",
  xegs: "console",
  xsystem35: "visual-novel",
  xsystem4: "visual-novel",
  yuris: "visual-novel",
  zx81: "computer",
  zxspectrum: "computer",
};

export function categoryForPlatform(
  platformId: string | undefined,
): DirectoryCategory {
  return platformId ? (platformCategory[platformId] ?? "other") : "other";
}

export function categoryLabelForPlatform(
  platformId: string | undefined,
): string {
  return (
    directoryCategories.find(
      (category) => category.id === categoryForPlatform(platformId),
    )?.label ?? "其他"
  );
}
