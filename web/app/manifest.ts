import type { MetadataRoute } from "next";

const shortcutIcons = [
  { src: "/pwa/icons/icon-192.png", sizes: "192x192", type: "image/png" },
];

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Retrom",
    short_name: "Retrom",
    description: "自己的游戏库，随时继续游玩。",
    lang: "zh-CN",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#101521",
    theme_color: "#101521",
    icons: [
      { src: "/pwa/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/pwa/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/pwa/icons/maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/pwa/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      {
        name: "游戏库",
        short_name: "游戏库",
        description: "按目录与标签浏览全部游戏",
        url: "/library",
        icons: shortcutIcons,
      },
      {
        name: "最近游玩",
        short_name: "最近",
        description: "继续最近玩过的游戏",
        url: "/recent",
        icons: shortcutIcons,
      },
      {
        name: "我的收藏",
        short_name: "收藏",
        description: "打开收藏的游戏与分类",
        url: "/favorites",
        icons: shortcutIcons,
      },
      {
        name: "我的存档",
        short_name: "存档",
        description: "管理游戏进度与云端存档",
        url: "/saves",
        icons: shortcutIcons,
      },
    ],
  };
}
