# Retrom

[![Retrom：自托管多平台浏览器游戏库][promotion-preview]][promotion-original]

---

Retrom 是面向个人和可信朋友的自托管多平台浏览器游戏库。集中整理游戏，直接在浏览器中游玩，随时从存档继续进度。

管理员维护共享游戏库，每个用户拥有独立的存档、收藏夹和最近游玩记录。

[快速部署](#快速部署) · [功能预览](#功能预览) · [支持平台](#支持平台) · [文档](#文档)

[![Retrom 首页：索尼克2 主视觉、跨平台最近玩过与发现游戏][home-preview]][home-original]

## 功能预览

### 浏览游戏，直接开玩

通过封面、游戏详情、左侧悬浮目录、共享标签、字母索引和搜索筛选找到想玩的游戏，在浏览器中启动。支持普通界面和手柄沉浸界面。

[![游戏库：悬浮目录导航、封面墙、字母索引与搜索筛选][library-preview]][library-original]

### 保存进度，随时继续

支持即时存档与游戏原生存档，提供截图预览、重命名、搜索筛选和恢复入口，方便找到想要继续的进度。

[![我的存档：索尼克2 与合金弹头1 的多份即时存档、截图预览与继续游玩入口][saves-preview]][saves-original]

### 收藏分类与最近游玩

按平台、系列或主题建立收藏夹，在首页查看最近玩过和一直喜欢的游戏。

[![我的收藏：32 款跨平台经典游戏封面墙与分类收藏夹导航][favorites-preview]][favorites-original]

<details>
<summary>更多界面预览</summary>

游戏详情：

[![游戏详情：合金弹头1 的封面、画面预览、简介资料、启动选项与游戏存档][detail-preview]][detail-original]

最近游玩：

[![最近游玩：按时间排列的跨平台游戏记录与快捷启动入口][recent-preview]][recent-original]

手柄沉浸模式：

[![沉浸模式：主机大屏平台与收藏入口轮播][immersive-platforms-preview]][immersive-platforms-original]

[![沉浸模式：收藏游戏大屏列表浏览与简介展示][immersive-games-preview]][immersive-games-original]

[![沉浸模式：手柄系统菜单与音量、显示控制][immersive-menu-preview]][immersive-menu-original]

浏览器游玩与模拟器设置：

[![浏览器游玩：索尼克2 实机画面与悬浮模拟器设置栏][player-settings-preview]][player-settings-original]

[![浏览器游玩：暗黑主题原生显示设置面板][player-display-preview]][player-display-original]

</details>

## 支持平台

支持 NES、SNES、Mega Drive、GBA、Nintendo DS、街机，以及 RPG Maker、ONScripter、Siglus 等引擎游戏。平台与核心由配套的 [retrom-runtime](https://github.com/retrom-project/retrom-runtime) 提供，具体游戏格式、输入方式和存档类型随核心而异。

完整的平台／核心对应关系、Provider Target 和存档类型见 [支持平台与核心清单](https://github.com/retrom-project/retrom-runtime/blob/master/docs/supported-platforms-and-cores.md)。清单随 runtime 更新；已部署环境的支持范围以其配套 runtime 版本为准。

## 快速部署

准备 Linux 服务器、Docker Engine 和 Compose，以及应用域名、游戏隔离泛域名和覆盖两者的 HTTPS 证书。发行镜像已包含应用及配套运行资源，游戏和 BIOS 由管理员自行准备。

1. 从 [Releases](https://github.com/retrom-project/retrom/releases) 选择发行版本。
2. 按照 [Docker 部署指南](docs/docker-deployment.md) 获取该版本的 Compose 和 Nginx 配置，设置域名、HTTPS、持久数据目录并启动服务。
3. 打开 `https://你的域名/setup` 创建首个管理员。
4. 在“游戏目录”创建目录，再从“游戏入库 → 来源扫描”导入游戏，审核并发布。

首次安装、版本兼容、备份和升级的具体步骤均见部署指南。

## 管理自己的游戏库

管理员通过服务器目录扫描导入 Pegasus / EmulationStation 来源，整理资料、试玩审核后发布，也可替换已入库游戏的文件、封面和视频。

| 管理能力 | 用途 |
| --- | --- |
| 目录与核心 | 配置平台目录、可用核心和默认核心 |
| 运行依赖 | 安装 BIOS，查看并补齐缺失依赖与街机父包 |
| 资料与标签 | 维护游戏详情、封面、视频和共享标签 |
| 账号管理 | 管理用户、邀请和密码重置 |

## 文档

| 文档 | 内容 |
| --- | --- |
| [Docker 部署指南](docs/docker-deployment.md) | 安装配置、启动检查、数据备份、升级与故障排查 |
| [备份与恢复指南](docs/backup-and-restore.md) | 备份范围、不停机一致性快照 SOP、红线清单与灾备恢复 |
| [文档索引](docs/README.md) | 使用、管理和开发文档的完整入口 |
| [导入与审核](docs/import-and-review.md) | 来源扫描、游戏审核和内容维护 |
| [运行与存档](docs/runtime-and-play-data.md) | 游戏运行、存档保存与恢复 |
| [账号、配置与部署](docs/backend-api-and-operations.md) | 账号管理、服务配置和反向代理 |

## 开发

后端使用 Go，前端使用 Next.js / TypeScript。持久数据存放在 PostgreSQL 中，临时运行状态由 Redis 管理；游戏运行与核心适配由 retrom-runtime 提供。

联合开发使用 [retrom-project](https://github.com/retrom-project/retrom-project) 工作区中的命名 PFB。环境准备和日常开发流程见 [PFB 开发说明](docs/pfb-development.md)，检查命令和测试要求见[工程质量与测试](docs/engineering-quality-and-testing.md)。贡献代码前请阅读 [AGENTS.md](AGENTS.md)。

本项目不附带商业游戏或 BIOS。

[home-preview]: https://raw.githubusercontent.com/retrom-project/retrom-images/8f789086d4bef15cb74f86542711ab5e00f2190c/showcase/2026-12-11-v0.0.225/01-home.webp
[home-original]: https://github.com/retrom-project/retrom-images/releases/download/showcase-2026-12-11-v0.0.225/01-home.png
[library-preview]: https://raw.githubusercontent.com/retrom-project/retrom-images/8f789086d4bef15cb74f86542711ab5e00f2190c/showcase/2026-12-11-v0.0.225/10-library-overview.webp
[library-original]: https://github.com/retrom-project/retrom-images/releases/download/showcase-2026-12-11-v0.0.225/10-library-overview.png
[detail-preview]: https://raw.githubusercontent.com/retrom-project/retrom-images/8f789086d4bef15cb74f86542711ab5e00f2190c/showcase/2026-12-11-v0.0.225/15-game-detail.webp
[detail-original]: https://github.com/retrom-project/retrom-images/releases/download/showcase-2026-12-11-v0.0.225/15-game-detail.png
[saves-preview]: https://raw.githubusercontent.com/retrom-project/retrom-images/8f789086d4bef15cb74f86542711ab5e00f2190c/showcase/2026-12-11-v0.0.225/20-saves-overview.webp
[saves-original]: https://github.com/retrom-project/retrom-images/releases/download/showcase-2026-12-11-v0.0.225/20-saves-overview.png
[favorites-preview]: https://raw.githubusercontent.com/retrom-project/retrom-images/8f789086d4bef15cb74f86542711ab5e00f2190c/showcase/2026-12-11-v0.0.225/30-favorites-all.webp
[favorites-original]: https://github.com/retrom-project/retrom-images/releases/download/showcase-2026-12-11-v0.0.225/30-favorites-all.png
[recent-preview]: https://raw.githubusercontent.com/retrom-project/retrom-images/8f789086d4bef15cb74f86542711ab5e00f2190c/showcase/2026-12-11-v0.0.225/40-recent-overview.webp
[recent-original]: https://github.com/retrom-project/retrom-images/releases/download/showcase-2026-12-11-v0.0.225/40-recent-overview.png
[immersive-platforms-preview]: https://raw.githubusercontent.com/retrom-project/retrom-images/8f789086d4bef15cb74f86542711ab5e00f2190c/showcase/2026-12-11-v0.0.225/50-immersive-platforms.webp
[immersive-platforms-original]: https://github.com/retrom-project/retrom-images/releases/download/showcase-2026-12-11-v0.0.225/50-immersive-platforms.png
[immersive-games-preview]: https://raw.githubusercontent.com/retrom-project/retrom-images/8f789086d4bef15cb74f86542711ab5e00f2190c/showcase/2026-12-11-v0.0.225/51-immersive-games.webp
[immersive-games-original]: https://github.com/retrom-project/retrom-images/releases/download/showcase-2026-12-11-v0.0.225/51-immersive-games.png
[immersive-menu-preview]: https://raw.githubusercontent.com/retrom-project/retrom-images/8f789086d4bef15cb74f86542711ab5e00f2190c/showcase/2026-12-11-v0.0.225/52-immersive-system-menu.webp
[immersive-menu-original]: https://github.com/retrom-project/retrom-images/releases/download/showcase-2026-12-11-v0.0.225/52-immersive-system-menu.png
[player-settings-preview]: https://raw.githubusercontent.com/retrom-project/retrom-images/8f789086d4bef15cb74f86542711ab5e00f2190c/showcase/2026-12-11-v0.0.225/60-player-emulator-settings.webp
[player-settings-original]: https://github.com/retrom-project/retrom-images/releases/download/showcase-2026-12-11-v0.0.225/60-player-emulator-settings.png
[player-display-preview]: https://raw.githubusercontent.com/retrom-project/retrom-images/8f789086d4bef15cb74f86542711ab5e00f2190c/showcase/2026-12-11-v0.0.225/61-player-native-display.webp
[player-display-original]: https://github.com/retrom-project/retrom-images/releases/download/showcase-2026-12-11-v0.0.225/61-player-native-display.png
[promotion-preview]: https://raw.githubusercontent.com/retrom-project/retrom-images/014c6fccd243d8a57e50876707dc49bf53eb9b74/showcase/2026-10-18-v0.0.133/retrom-promotion-20261018.webp
[promotion-original]: https://github.com/retrom-project/retrom-images/releases/download/showcase-2026-10-18-v0.0.133/retrom-promotion-20261018.png
