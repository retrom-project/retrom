# EmulatorJS 单前端与 Retrom 运行产物分发实施方案

三阶段实现已完成：统一的 EmulatorJS `v4.2.3` fork、逐组件独立产物，以及按完整清单安装、复用和清理的 Retrom/PFB 下载流程。当前实现与验收入口见[运行时数据](../runtime-and-play-data.md)、[容器部署](../docker-deployment.md)和[核心验收](../core-runtime-validation.md)；本篇保留实施方案与迁移依据。

迁移以 retrom-runtime `v0.137.0` 的正式 Provider 为基准。**第一步是从 `v4.2.3` 建立 EmulatorJS fork，把 Retrom 实际绑定在 `4.3.0-pre` 上的 6 个核心迁到这套前端，并消除构建和运行对上游 pre 发行的依赖。** 先用现行 Provider 分块格式验证这一结果，通过干净打包与空卷首启验收后，再实施按核心独立分发、按清单下载的发布改造。

## 1. 交付结果与仓库分工

| 归属 | 负责的内容 | 触发发布的变化 |
|---|---|---|
| EmulatorJS 前端 fork | 浏览器加载器、GameManager、前端公共资源、与核心构建的接口、Retrom 所需的上游补丁。为只能从历史整包取得的原版核心提供单独的导入附件 | 前端变化发前端包。一次性导入或更新某个历史核心，只发布涉及的附件 |
| 各核心仓库或已验证的上游包 | 核心二进制、配套数据、报告、许可和对应源码材料。自维护核心继续在原 fork 编译 | 哪个核心变化就发布哪个核心。共仓的多个核心可以分别固定不同 tag 的附件 |
| retrom-runtime | 两个 Provider 的声明与客户端、适配器、Content I/O、存档契约、离线 host-tool、产物选择和已验收的文件索引 | 每个 runtime tag 发布自己的文件和一份完整安装清单。第三方产物继续引用其发布者 |
| Retrom | 固定 runtime 清单，构建镜像，在持久卷安装和校验 Provider，向浏览器提供本地文件 | 升级 pin 随 Retrom 镜像发布。生产启动解析镜像内的 pin |

以修改 `bsnes` 为例：核心 fork 发新修订，runtime 更新该核心的 pin 和索引，验证后发版，Retrom 再更新镜像内的 pin。已有用户升级时只取得缺少的核心产物和本版 runtime 自有文件。前端或适配器单独修改时同理。每份清单列齐依赖，维护者只编辑变化的来源，全新安装无需回放历次 Release。

现有 runtime workflow 会重新物化两个 Provider，再把全部分块挂到当前 tag。正式 `v0.137.0` 的 191 个分块中，有 184 个与 `v0.136.0` 同名、同大小、同 SHA-256，约占本次 936 MB 压缩分块中的 860 MB。Retrom 已有校验、复用、硬链接组装、就绪标记和修复能力。实施重点在发布端、来源解析，以及把旧缓存里的文件用起来。[现有发布工作流](https://github.com/retrom-project/retrom-runtime/blob/v0.137.0/.github/workflows/release.yml) · [现行安装契约](../dependency-management.md)

## 2. 从 v4.2.3 建前端 fork

1. 在组织内创建 `EmulatorJS/EmulatorJS` 的 fork，建议名为 `retrom-project/EmulatorJS`。保留 `main` 为只快进的上游镜像，从上游 `v4.2.3` 解引用后的提交 `e150dc0491ae747028919fb82d6598954976ede6` 建 `retrom/4.2.3` 并设为默认分支。后续移植在这个维护分支上分批合入。根目录的 `retrom-fork.json` 记录基线、镜像分支、接口与资产名，沿用 fork 的不可变 tag 规则，例如首版 `retrom-core-4.2.3-r1`。
2. 在 Retrom 的 `workspace/manifest.yaml` 为前端登记 `emulatorjs-frontend`，建议使用现有的 `support` 角色和 `project/retrom-other/EmulatorJS`，加入 `retrom-runtime.dependsOn`。在同一命名 PFB 准备这三个仓库和确实要修改的 core；完整安装清单由 runtime 生成。workspace catalog 只定位源码 checkout。
3. 第一版只复现当前已部署行为。把 runtime 在打包时对 `4.2.3/data/src/emulator.js` 所做的 Asyncify 启动补丁移入 fork 源码，验证异步 `callMain` 完成后才恢复帧循环。用锁定的工具链生成实际消费的调试及压缩入口，核对 CSS、翻译、解压 worker、许可和相对引用。清单列出的文件应能在 Retrom 的同源资源路径下离线运行。确认调试和正式加载路径都通过后，再删除 runtime 中的字符串补丁。
4. fork CI 生成可复现的前端资源包及成员索引，记录上游提交、fork 提交、归档大小和 SHA-256、成员路径及摘要。前端包只携带公共资源。发布稳定版前先将未发布候选接入 PFB，按原有 `4.2.3` Target 跑回归。

已有 fork 的分支和 tag 示例可直接参照项目约定。历史 `4.3.0-pre` 代码的移植记录要保留原提交和许可来源，便于以后复核。[fork 维护约定](https://github.com/retrom-project/retrom-runtime/blob/v0.137.0/docs/maintaining-forks.md) · [现有启动补丁](https://github.com/retrom-project/retrom-runtime/blob/v0.137.0/scripts/provider-release-build.mjs) · [Retrom 工作区目录](../../workspace/manifest.yaml)

组织 fork 创建后，在其新 checkout 中用下列命令校准分支起点。确认首个维护分支推送到 fork 后，再在仓库设置中将它设为默认分支。

```bash
git remote add upstream https://github.com/EmulatorJS/EmulatorJS.git
git fetch upstream refs/tags/v4.2.3:refs/tags/v4.2.3
test "$(git rev-parse 'v4.2.3^{commit}')" = e150dc0491ae747028919fb82d6598954976ede6 &&
  git switch -c retrom/4.2.3 'v4.2.3^{commit}'
```

### 两个历史 7z 的处理

导入阶段按现有来源目录核对整包 SHA-256 与大小。`4.2.3.7z` 为 303,554,683 字节；`4.3.0-pre.7z` 为 272,494,929 字节，对应提交 `5628818822054610a2f06e61a6dc802fd1a3681f`。从已验证副本生成一次导入索引，保留每个输出的上游包、成员路径和最终摘要。首次建立索引后，日常 runtime 发版与部署都无需这两个包。[固定来源和完整摘要](https://github.com/retrom-project/retrom-runtime/blob/v0.137.0/src/providers/emulatorjs/source-catalog.ts)

逐项选择最合适的获取方式：

- **已定制核心**直接引用原有 core fork。核对核心、报告和附属文件各自的实际来源，避免用上游原版覆盖同名的定制文件。
- **官方已有单核包**固定精确版本、tarball 地址与完整性，逐成员核对当前部署字节。已抽验 `@emulatorjs/core-nestopia`、`core-gambatte`、`core-fceumm` 的 `4.2.3` 包，所用 `*-wasm.data` 的大小和 SHA-256 与现有 Provider 一致。其余核心和配套文件均需各自验证。若官方单核包包含多种大体积变体，可导入一次并单独提供实际使用的变体。[上游单核包说明](https://github.com/EmulatorJS/EmulatorJS/blob/main/data/cores/README.md)
- **只有整包提供的内容**在迁移时一次性从经过核验的输入抽取，发布到组织控制的不可变附件，并保存验证索引。每个附件包含该核使用的变体、报告和专属资源，保留对应的许可、notice 和源码材料。后续 fork 发版、runtime 构建和 Retrom 部署直接使用独立附件。历史包 URL、成员路径、提交及摘要仅作来源记录。第一阶段的正式交付只包含 fork 前端，旧前端留在已有发行或本地对照环境中。

## 3. 七个 4.3.0-pre Target 的迁移

`v0.137.0` 的 76 个 EmulatorJS Target 中，69 个使用 `4.2.3`。以下 7 个使用 `4.3.0-pre`，其中前 6 个有产品绑定。将这 6 个的前端支持移入 `retrom/4.2.3`：4 个已有专门 core fork 的继续使用原 fork 发布的核心，另外 2 个（`genesis-plus-gx-wide`、`freeintv`）将已验证的核心及所需报告导入独立附件。上游明确说明两版核心不能直接互换，因此先保留已知核心字节，逐项补齐接口；需要修改原生导出或链接器时回对应 core fork 处理。[上游差异说明](https://github.com/EmulatorJS/EmulatorJS/releases/tag/v4.3.0-pre) · [运行声明](https://github.com/retrom-project/retrom-runtime/blob/v0.137.0/src/providers/emulatorjs/catalog.ts) · [产品绑定](https://github.com/retrom-project/retrom-runtime/blob/v0.137.0/src/runtime/bindings.json)

| 顺序 | Target／平台 | 当前核心字节来源 | 独立验收重点 |
|---|---|---|---|
| 1 | `genesis-plus-gx-wide`／Mega Drive | 上游 pre 包 | 用最简单的单卡带路径贯通核心、report、宽屏输出、手柄和即时存档 |
| 1 | `bsnes`／SNES | `retrom-project/bsnes-libretro` | 验证 Asyncify 存取回调、旧版本生成的快照在新实例恢复、恢复后继续输入 |
| 2 | `freeintv`／Intellivision | 上游 pre 包 | 两个 BIOS、数字键盘、report 的同源加载、跨实例存档 |
| 2 | `azahar`／Nintendo 3DS | `retrom-project/azahar` | 线程与隔离上下文、图形和触摸输入、核心真正接受内容、原生恢复结果 |
| 3 | `dosbox-pure`／DOS | `retrom-project/dosbox-pure` | 线程、ZIP/DOSZ 程序选择、按需 Range 读取、冷启动恢复及继续输入 |
| 3 | `supermodel`／Model 3 | `retrom-project/Libretro-Supermodel` | 街机 ZIP、WebGL 画面、原生序列化、首帧后恢复及输入 |
| 4 | `ppsspp`／EmulatorJS Provider 声明 | 上游 pre 包，含 `ppsspp-assets.zip` | 在 Provider 测试宿主验证线程、配套资源、画面及异步恢复。产品 PSP 仍用独立 PPSSPP，不增加第二个产品绑定 |

前端移植先解决三个具体接口。① 加载器如何区分已解包 Blob 与待解压的 HTTP 核心包，如何定位 worker、report、线程和额外资源。② `4.2.3` 的 GameManager 从 `save_state_info` 给出的 Wasm 内存范围取数据，pre 的通用实现调用 `Module.EmulatorJSGetState()`；保留各定制核心已验证的异步保存与原生恢复回执。③ 上下文隔离、流式内容读取、启动时机和手柄事件。将涉及版本字符串的现有分支逐个映射到实际接口或 Target 明确声明的能力。ES modules、netplay、缓存重写等上游变更只在被使用的路径确实依赖它们时移植。[加载器差异](https://github.com/retrom-project/retrom-runtime/blob/v0.137.0/src/providers/emulatorjs/core-loading.ts) · [DOS 行为](https://github.com/retrom-project/retrom-runtime/blob/v0.137.0/docs/targets/dos.md) · [EmulatorJS PSP 范围](https://github.com/retrom-project/retrom-runtime/blob/v0.137.0/docs/targets/emulatorjs-psp.md)

每一批先在旧前端生成测试存档，再在同一 PFB 用候选前端、同一内容、新 Launch 恢复。对有产品绑定的 Target，走真实导入、Review Preview、Product Launch，验证画面、移动和确认、保存、恢复后继续输入，并验证所声明的退出行为。对 69 个原有 Target 比对声明、资产闭包、指纹和已声明能力；共享启动、输入或存档路径有变动时覆盖其受影响 Target 的浏览器回归。候选按核验收，全部通过后一次切换正式 pin。

### 第一阶段怎样证明已经脱离 pre 发行

- **保全第七个已发布的声明。** `emulatorjs/ppsspp` 没有产品绑定，但现行构建遍历 Provider 声明，仍会把它及资源打包。默认将该 Target 接到 fork 前端，把它依赖的核心、report 和 `ppsspp-assets.zip` 固定为独立产物，在 Provider 宿主验收；同时核对公共资源列表对 PSP 压缩包的引用。若另行决定退役这个公开 Target，须先确认消费者，再一起修改声明、资源闭包和测试。实际 PSP 产品继续走独立 PPSSPP。
- **改 runtime 的真实构建入口。** `release:build` 会先调用 `provider:input:prepare`，当前实现逐条下载 `source-catalog.ts` 的 `releases`。改成读取 fork 的前端和逐核产物，移除 pre 整包条目；同步改 catalog、fork 输出映射、PFB candidate、loader、worker 和资源 URL。发布的 Provider 文件树只包含统一前端及新资源路径。由旧包一次性导入的核心仅引用组织内的独立附件，来源记录保留原始身份。[输入物化实现](https://github.com/retrom-project/retrom-runtime/blob/v0.137.0/scripts/emulatorjs-provider-input.mjs) · [构建入口](https://github.com/retrom-project/retrom-runtime/blob/v0.137.0/package.json)
- **清理 Retrom 的默认参数。** Makefile、branch/release 镜像工作流和 PFB 入口仍列出两个版本。现有 `prepare-auth` 提前返回，只准备口令字典；pre DAT 的 `cores` 为空。分别移除默认流程中多余的 pre 参数及对空 DAT 清单的要求，保留有内容的 DAT 和来源记录。固定新 runtime pin，使镜像与首启实际消费刚验收的 Provider。[依赖准备](../../scripts/dependencies.py) · [DAT 清单](../../data/dat/emulatorjs/4.3.0-pre/manifest.json)
- **在干净环境做端到端验证。** 使用新工作目录、空构建缓存和新的数据卷，只放行已登记的实际依赖；记录下载与浏览器请求，使任何获取上游 pre 整包、前端、CDN、旧提交快照或其镜像副本的尝试直接失败。跑 fork 常规构建、runtime 正式等价的 `release:build` 和 `package:check`、Retrom 镜像构建及空卷首启。核对生成的清单、Provider 目录和浏览器加载资源，只有 fork 前端且所有来源可独立解析；原 6 个产品绑定按上表实跑。**整条链路对 pre 发行的请求数为零并通过验收**，才允许进入分发改造。历史来源和许可证中出现版本名称是可追溯信息。

## 4. retrom-runtime 的安装清单与发布

### 清单必须表达什么

继续以 `runtime-inputs.json` 作为 Retrom 固定的完整快照。建议在已正式发布的**分发描述**上引入新的 schema 版本以区分目前的分块布局。Provider Module V1、Target ID、Launch、checkpoint 和存档格式沿用各自契约。清单由现有来源目录、Provider declaration 和通过验证的组件索引生成，组件索引归入版本控制并固定摘要。Target、能力和宿主 binding 仍各有原有事实源。

| 清单部分 | 建议记录 | 消费方式 |
|---|---|---|
| 发布与工具 | runtime 仓库、tag、commit、源码树 SHA-256；配套 host-tool 的文件名、SHA-256 和大小 | 构建镜像时验证、安装 host-tool。运行服务启动时直接使用镜像内的工具 |
| 产物表 | 每个产物的来源类型、仓库和 tag/commit 或精确 npm 包版本、固定下载位置、附件名、传输 SHA-256、字节数、格式。npm 附 registry integrity，历史导入附上游整包及成员来源 | 同一份供多个 Target 使用的产物只登记一次；位置不同但字节相同的产物可按摘要复用 |
| 每个 Provider 的文件清单 | 每个最终路径对应的产物和归档成员，最终文件 SHA-256、大小、media type。裸文件直接映射。单独表达许可证、notice、源码与专属数据当前需要交付的路径 | 安装器只组装明确列出的成员。跨 Provider 可复用文件字节，同一 Provider 的目标路径必须唯一 |
| 最终身份 | 两个 Provider 的 ID、版本、文件数、展开大小、`bundleSha256`、`manifestSha256`、`moduleSha256`；Provider 自有包也作为固定产物 | 组装后沿用现有完整性校验。存档核心指纹从同一 Target 的实际核心摘要生成；仅更换归档、下载地址或前端不应制造核心变化 |

例如现有 DOSBox Pure 的 `dosbox_pure-thread-wasm.data` 为 1,811,506 字节。清单可以直接引用 `retrom-project/dosbox-pure` 的 `retrom-core-g3a5222c97456-r2` 附件，映射到 Provider 声明使用的路径。它的报告和许可分别映射；即使前端或 runtime 发新版，仍可保留这组引用。ScummVM 的 ZIP 则是一个传输摘要对应多个成员摘要。JSBeeb 等已在构建期间展开站点目录的来源，需要登记最终成员布局。若存在额外补丁或非通用转换，在产物所属仓库生成可直接安装的附件，让 Go 端只处理裸文件和约定的归档格式。[DOSBox 固定资产](https://github.com/retrom-project/retrom-runtime/blob/v0.137.0/src/providers/emulatorjs/source-catalog.ts) · [现有聚合和展开逻辑](https://github.com/retrom-project/retrom-runtime/blob/v0.137.0/scripts/build-release.mjs)

以下是该文件的提议清单片段。GitHub 来源可从 repository、tag、asset 确定下载地址。示例将文件安装到统一前端的目录，使用最终文件 SHA-256 和原 Provider 作字节对照。

```json
{
  "artifacts": {
    "dosbox-pure-thread": {
      "source": {
        "kind": "github-release",
        "repository": "https://github.com/retrom-project/dosbox-pure",
        "tag": "retrom-core-g3a5222c97456-r2",
        "commit": "49c837589408822773374a951254aafad35a3026",
        "asset": "dosbox_pure-thread-wasm.data"
      },
      "format": "raw",
      "sizeBytes": 1811506,
      "sha256": "ad4368ae51924e23f8a36a2c8fd3dc36d04bd3c1e249e5f4fae782ee78527025"
    }
  },
  "providers": [{
    "providerId": "emulatorjs",
    "files": [{
      "path": "assets/4.2.3/data/cores/dosbox_pure-thread-wasm.data",
      "artifact": "dosbox-pure-thread",
      "sizeBytes": 1811506,
      "sha256": "ad4368ae51924e23f8a36a2c8fd3dc36d04bd3c1e249e5f4fae782ee78527025",
      "mediaType": "application/octet-stream"
    }]
  }]
}
```

### 两个发布入口

1. **新增或更新依赖时**，从固定来源实际下载，验证 tag commit、归档和成员摘要，记录许可材料，生成可审查的文件索引。旧来源只有 URL 和大小上限的，要先从已发布字节补齐准确大小和 SHA-256。用现有正式安装目录作对照，区分有意的前端／核心变更和意外文件差异。改了转换规则、文件选择或 ABI 也要重新验收涉及的组件。全库第一次转换需要一次全量核验。
2. **普通 runtime tag**，用已锁定索引和本次生成的自有文件建立 `assetIndex`，构建 `client.mjs`、`provider.json`、`runtime-fingerprints.json`、provenance 和 Content I/O 等资源。用全部最终文件记录确定性生成每个 Provider 的 `integrity.json` 和 bundle 身份；沿用现行 integrity 排除自身的规则。再对自有包求传输摘要，最后写顶层清单，消除摘要自引用。host-tool、Provider 和清单来自同一次源码捕获。正常 tag 作业可在禁止访问第三方核心下载端点的条件下完成。

默认 GitHub Release 只需四个部署附件：**一份完整清单、一份 host-tool、两份 Provider 自有包**。现有发布描述或 build 记录若仍有外部使用者，先列出调用方并切换，再停发。自有包按成员所有权白名单构建，CI 检查实际上传列表与包内文件，禁止第三方核心被重新装入。核对根清单体积与现有读取上限，用真实全量清单定界。若以后必须拆分索引，顶层 pin 需固定每份索引的摘要，并在镜像构建阶段将索引随根清单一起写入镜像。

runtime 优先修改 `scripts/build-release.mjs`、`provider-release-build.mjs`、`runtime-inputs.mjs`、`provider-release.mjs` 和 release/quality workflows；同步调整 package 检查和源码策略。依赖变更 PR 保留真实下载与完整组装门禁；普通 PR 和 tag 检查索引、产物闭包和自有包的可复现性。保留独立的干净环境端到端安装验证。对比同一个 candidate 的“真实物化”和“按索引生成”结果，要求两者的文件树、模块、bundle 身份和核心指纹一致。[现有清单生成](https://github.com/retrom-project/retrom-runtime/blob/v0.137.0/scripts/runtime-inputs.mjs) · [核心指纹算法](https://github.com/retrom-project/retrom-runtime/blob/v0.137.0/scripts/runtime-fingerprints.mjs)

PFB 继续使用显式导入基座、loose Provider watcher 和本地 core candidate。候选清单标记 `release: null`，可从同一 PFB 的已验证本地材料组装；正式 pin 拒绝工作树路径、未发布候选和浮动标签。稳定 runtime 只接受符合现有发布策略的已固定来源。镜像 pin 和部署源切换应由同一套 Go／Python 契约样例覆盖，防止某个入口仍默认拼接旧 runtime tag 的分块地址。

## 5. Retrom 首启、重启与升级

`make runtime-provider-pin-release` 校验并固定真实 release 的完整清单到 `data/runtime-inputs.json`。镜像带清单、配套 host-tool 和现有系统依赖，Provider 安装到数据卷。Go 的 `internal/providersync` 是唯一下载和组装实现。pin、镜像验证、CLI、PFB seed/import 共用它。核对 Python 的严格字段校验和镜像 CI：镜像构建可仅准备所需工具与清单，真实全量安装保留在独立验证步骤，避免每个构建步骤重复准备核心。[当前镜像](../../Dockerfile) · [安装器](../../internal/providersync/sync.go) · [镜像准备入口](../../scripts/prepare_image_inputs.py)

| 启动场景 | 安装器行为 | 网络预期 |
|---|---|---|
| 新数据卷 | 读取镜像内清单，获取缺少的自有包、前端和核心，完整组装两个 Provider 后启动服务 | 每个缺少的产物至多成功获取一次。默认装齐本版声明的 Target |
| 已安装，同一清单 | `ready.json` 匹配镜像内清单摘要，快速检查本地完整性元数据与文件存在、大小；成功即启动 | 0 请求，包括 HEAD、Release API 和更新检查 |
| 换镜像，清单相同 | 同上。镜像版本号本身不触发下载 | 0 请求 |
| 新清单，或同版安装损坏 | 复用在卷内、共享 seed 或旧安装中找到并校验通过的文件。先判断产物所需成员是否已齐，再决定取整个归档；损坏时只修复受影响对象 | 只取包含缺失成员的产物 |
| 中断、并发启动、来源不可用 | 使用安装根锁和共享对象锁。保留已验证的对象，丢弃未完成的临时下载。新组合未就绪时停止启动，重试可接续 | 成功对象不重复获取；离线且本地材料齐全时仍能安装 |

实现按以下次序：

1. 校验镜像内 pin、版本前进规则、来源和输出路径。候选允许明确的本地来源；正式来源为固定 HTTPS 资产。保留 `RETROM_RUNTIME_INPUT_BASE_URL` 和本地目录能力，给多仓镜像约定按传输 SHA-256 寻址的统一布局，解决同名附件冲突。显式选择离线目录或镜像时，只使用选定源。浏览器始终从 Retrom 取资源。
2. 按最终文件 SHA-256 建本地复用索引。首次跨格式升级，读取旧卷的 `active.json`、`integrity.json` 和已验证 chunks/seed，按大小筛选、按 SHA-256 复核，再硬链接或复制。匹配依据是字节，即使附件重分组或安装路径变化也可复用。保留已部署的旧 pin／旧镜像及其历史附件，当前切换无需清卷或迁移游戏数据库。
3. 对缺失产物按摘要去重并有界并发下载。检查可用空间，以临时文件流式验大小和 SHA-256。解包限定格式、成员、数量、展开大小和目标路径，拒绝路径逃逸和链接；逐成员验摘要，再原子发布缓存对象。仅部分成员缺失且源为归档时，下载成本以整个归档计，这决定了发布端应按可独立升级的核心分包。
4. 在 staging 用已验证文件组装两个 Provider，核对文件清单、模块、指纹索引、bundle 摘要及完整闭包。两者均完成后原子切换 `active.json`，再写 `ready.json`。在两次写入之间中断时，下次按镜像 pin 复核已完成组合并补标记。写入新 active 前的失败保留上一套已认证安装。生产 GC 在新组合生效后运行；共享缓存 GC 尊重其他环境引用。保留 `RETROM_PROVIDER_VERIFY=full` 的逐文件重验与修复能力。
5. 将分阶段日志记录为清单摘要、需安装和已复用的文件／字节、下载的产物和失败来源。正常重启只输出快速检查结果。生产继续拒绝 Provider 降级及同版本不同 bundle；已发布缺陷通过新的前进版本修正。

## 6. 交付次序与放行条件

| 批次 | 可独立评审的交付物 | 完成条件 |
|---|---|---|
| A1 · 建 fork 并迁移 | 从 `v4.2.3` 建 fork，移入现有启动补丁。按第 3 节将 6 个产品绑定及已声明的 PSP Target 接入 fork 前端，逐项迁移配套资源，验证旧存档 | 6 个产品绑定通过产品用例，PSP 声明通过 Provider 宿主用例，原 `4.2.3` 回归通过 |
| A2 · 交付无 pre 依赖的版本 | 保持现有分块发布机制。接入 fork 与独立核心产物，移除 pre 获取路径并发布新的配套 pin | 第 3 节的冷构建、镜像构建与空卷首启通过，产物只有一套前端，对 pre 发行的请求为零。至此第一阶段完成 |
| B · 跑通新分发 | 在 A2 基础上，runtime 输出新格式候选清单，Retrom 支持读取、缓存复用和离线组装。在同一 PFB 选一个已有 fork 核心、一个官方单核包、一个归档型核心验证 | 空卷干净安装、旧卷升级、断网重启、中断重试和摘要错误均符合第 5 节。原生产 pin 仍能在现有流程使用 |
| C · 发布瘦身 | 把两个 Provider 的所有来源迁到已验证索引。适配 pin、镜像、离线缓存、PFB watcher／candidate 和依赖升级 CI。已发布旧格式的过渡读取仅限实际消费者 | 纯 adapter 变更的 runtime tag 上传第三方核心 **0 字节**；干净 tag 作业拉取第三方核心 **0 字节**。冷启动安装闭包与完整物化一致，历史镜像仍可按原 pin 安装 |
| D · 正式切换新分发 | 已验收的前端或核心先发不可变 tag，runtime 固定它们并发布，Retrom 以独立变更更新正式 pin，再发布新镜像 | 真实 Release 冷装、从旧数据卷升级、换相同 pin 镜像、断网重启均通过。GitHub 附件清单与实际 HTTP 请求记录可复核 |

最后用三次只改一处的升级验证独立发布：只改 adapter，核心及前端下载为零；只更新 `bsnes`，允许其变化产物及本版 runtime 自有包，其他核心和前端下载为零；只更新前端，核心下载为零。再测磁盘不足、损坏归档、同尺寸文件内容损坏的 full verify、同时启动两次、离线镜像安装和一次失败后重启。PFB 内保留私有测试样本和原始证据，正式 tag 与生产 pin 只引用已发布资产。
