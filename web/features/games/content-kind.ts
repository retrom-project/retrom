import type { Schema } from "@/lib/api/types";

const contentNames: Record<Schema<"RuntimeContent">["kind"], string> = {
  SINGLE_FILE: "单文件游戏",
  DOS_BUNDLE: "DOS 游戏项目",
  ARCADE: "街机游戏",
  RPG_MAKER_PROJECT: "RPG Maker 游戏项目",
  SCUMMVM_PROJECT: "ScummVM 游戏项目",
  ONS_PROJECT: "ONS 游戏项目",
  KIRIKIRI_PROJECT: "吉里吉里游戏项目",
  BUTTERSCOTCH_PROJECT: "Butterscotch 游戏项目",
  TYRANOSCRIPT_PROJECT: "TyranoScript 游戏项目",
  NXENGINE_PROJECT: "洞窟物语游戏项目",
  DAPHNE_PROJECT: "Daphne 游戏项目",
  BGI_PROJECT: "BGI / Ethornell 游戏项目",
  SIGLUS_PROJECT: "Siglus 游戏项目",
  CATSYSTEM2_PROJECT: "CatSystem2 游戏项目",
  ARTEMIS_PROJECT: "Artemis Engine 游戏项目",
  YURIS_PROJECT: "YU-RIS 游戏项目",
  RENPY_PROJECT: "Ren'Py 游戏项目",
  CMVS_PROJECT: "CMVS / CVNS 游戏项目",
  SYSTEMNNN_PROJECT: "SystemNNN 游戏项目",
  REALLIVE_PROJECT: "RealLive 游戏项目",
  AVG32_PROJECT: "AVG32 游戏项目",
  XSYSTEM4_PROJECT: "AliceSoft System 4 游戏项目",
  XSYSTEM35_PROJECT: "AliceSoft System 3.x 游戏项目",
  SYSTEM3_PROJECT: "AliceSoft System 1-3 游戏项目",
  FVP_PROJECT: "FAVORITE FVP 游戏项目",
  AI5WIN_PROJECT: "AI5WIN 游戏项目",
  SOFTPAL_PROJECT: "SoftPAL / sena-rs 游戏项目",
  LOVE_PROJECT: "LÖVE 游戏项目",
  SHIINA_PROJECT: "ShiinaRio 游戏项目",
  WOLF_PROJECT: "WOLF RPG Editor 游戏项目",
  LIVEMAKER_PROJECT: "LiveMaker 游戏项目",
  QLIE_PROJECT: "QLIE 游戏项目",
  N2SYSTEM_PROJECT: "N2System 游戏项目",
  MAJIRO_PROJECT: "Majiro 游戏项目",
  NEXAS_PROJECT: "NeXAS 游戏项目",
  ADVHD_PROJECT: "AdvHD 游戏项目",
};

export function contentKindLabel(kind: Schema<"RuntimeContent">["kind"]): string {
  return contentNames[kind] ?? kind;
}
