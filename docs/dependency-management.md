# 配套运行输入

`workspace/manifest.yaml` 拥有源码仓库、维护 branch 和依赖边。部署与默认准备的配套权威是版本控制的 `data/runtime-inputs.json`：它固定 runtime 源码树、两个 Provider 的完整安装身份和自足 host tool。工具的 `host-tool.json`、Provider provenance 与清单必须来自同次源码捕获，不能按版本字符串拼接不同来源。

## 清单与原始产物

新的 Distribution V2 清单给出完整资产表和每个 Provider 的最终文件表。资产固定 repository、不可移动 tag、commit、文件名、传输大小及 SHA256；文件固定安装路径、来源资产、归档成员、大小、SHA256 和媒体类型。支持 raw、ZIP、7z、tar.gz；安装不执行任意脚本或改写第三方文本。字段权威与发布构建见 runtime 的[组件分发说明](https://github.com/retrom-project/retrom-runtime/blob/master/docs/component-distribution.md)。

runtime 每版发布完整清单、host tool 和两个 Provider 自有包。核心、许可和源码材料从清单固定的原始 Release 读取，不复制到每个 runtime Release。一次更新一个核心时，清单中其他核心继续指向原 tag；安装器按 SHA 复用相同字节，不需要下载上一版清单才能理解当前版本。

已发布的 Distribution V1 分块清单和现有显式 candidate 仍可读取。它们使用相同 Provider Bundle V1、active 布局和版本规则；业务 API、Target 身份、checkpoint 格式没有变化。生产 pin 只固定已发布并完整验证的发行，不把本地候选的计划 tag 或地址写入 `data/runtime-inputs.json`。

## 镜像与首次启动

镜像构建只准备 host tool 和清单。自动构建使用 `scripts/prepare_image_inputs.py --tool-only`；该路径完整校验工具归档、实际文件和源码身份，不安装或下载任何 Provider 核心。CI 在镜像构建之后单独完整准备 Provider，继续执行原有部署连接检查。

后端在打开 runtime、对外服务之前调用 `internal/providersync`：

1. 空数据目录时，按清单下载缺失资产，校验传输 SHA/大小，再安全选取和校验每个安装文件。Provider client、manifest、integrity、来源和指纹一并校验。
2. 两个 Provider 全部成功后原子切换 active，发布绑定清单摘要的完成标记。失败或取消保留原 active，重试复用已经完整校验的缓存。
3. 同一清单再次启动只做本地元数据检查，不请求下载源；`RETROM_PROVIDER_VERIFY=full` 显式逐文件重算 SHA。
4. 更新镜像改变 runtime 清单时，只获取缺失或损坏的资产。已安装或种子目录中相同 SHA 的文件可经过验证后复用；Provider 自有包按新版本独立更新。
5. 新版本生效后清理不再引用的核心资产、解出的缓存文件及旧 Bundle。`a/b/c` 更新为 `a/b/c1` 时，a/b 的缓存原样保留，只下载 c1，切换成功才删除 c。失败升级不会提前删除 c。由 V1 升级后，退休的分块和清单也在成功切换后清理。

生产拒绝低版本（`RUNTIME_PROVIDER_DOWNGRADE_FORBIDDEN`）及同版本不同 Bundle。安装不读取或清理游戏、数据库、用户存档；存档可恢复性仍由现有运行规则判定。

默认按各资产固定的 GitHub/npm 来源下载。`RETROM_RUNTIME_INPUT_BASE_URL` 可显式指定本地目录或 HTTPS 镜像；本机回环 HTTP 用于候选和测试。V2 镜像目录/HTTP 路径按资产 SHA256 命名，避免不同仓库的 `LICENSE` 等同名文件冲突，字节身份始终由清单决定。

## PFB 准备与共享缓存

```sh
make prepare-deps runtime-provider-prepare
```

完整准备结果位于本 checkout 的 `.cache/runtime-inputs/<清单摘要>/`，包括工具、已安装 Provider 和 active。`make runtime-provider-prepare` 完整准备；工具专用准备使用独立 `tool-only/` 命名空间。PFB 日常 up/restart 不自动构建或下载 Provider，只加载已验证基座和 watcher 输出。

共享下载默认位于工作区 `.cache/runtime-providers/`，由 Git owner 定位，基线和各 PFB 共用。V2 核心资产缓存为 `artifacts/<资产SHA>/`，保存认证归档或明确的已验证本地种子，以及按文件 SHA 保存的选中成员。工具归档保留独立的 `runtime-inputs/<SHA>/` 缓存，由工具准备逻辑拥有；已发布 V1 分块使用 `chunks/`。各下载/发布使用进程锁和同文件系统原子替换。

共享核心缓存登记仍在使用它的 Provider 根。成功准备或导入之后，退休的本环境快照和旧 Bundle 才能清理；共享 GC 合并所有存续根的引用，其他 PFB 仍在使用的核心继续保留。不能仅按当前一个清单清空共享缓存，也不能借清理删除另一个 PFB 的 workspace。

Provider 下载、原始归档选择、组装、完成标记与核心 GC 只有一套 Go 实现：`cmd/retrom-providers sync|verify|gc`，镜像内为 `retrom providers …`。后端直接调用同一实现；Python 负责工具和准备快照，不再实现第二套核心解包器。无网络部署可通过显式 `--source` 或 `--seed` 预先准备，完整验证后正常启动。

## 升级与候选

`make runtime-provider-pin-release TAG=<runtime-release-tag>` 下载该发行的清单，完整核验工具和 Provider 后才更新 pin。默认来源由真实 repository/tag 派生；显式镜像只改变运输地址。固定版本、文件摘要和已发布 tag 不手工伪造或覆盖。

本地候选明确 `release:null`。用 `RETROM_RUNTIME_INPUT_ARCHIVE_ROOT` 指向完整的 SHA 命名资产目录，或用 `RETROM_RUNTIME_INPUT_BASE_URL` 指向显式镜像。`make runtime-provider-prepare-candidate RETROM_PROVIDER_CANDIDATE_ROOT=<候选目录>` 仍在暂存目录完整核验并通过升级规则后切换。V1 candidate 继续使用其平铺分块材料。候选失败或被拒绝不会改变当前基座。

初次认证后的完整准备与共享缓存支持离线重复准备；`make runtime-provider-cache-import SOURCE_ROOT=<已准备集合>` 可离线导入认证材料。PFB 导入保持 ID、URL、数据库、游戏、存档和本地 core overlay，不通过 reset 绕过升级检查。

## 验证

安装器回归覆盖空缓存、同清单禁网启动、跨版本复用、单核心升级、旧核心清理、失败保留、损坏修复、空间不足和并发共享缓存。`scripts/verify-provider-image-upgrade.py` 用两个仅含真实安装器及不同 pin 的临时镜像验证这些下载/激活边界；它不替代完整双应用镜像部署检查或游戏浏览器验收。

逐核心产品验证见[运行产品验证边界](core-runtime-validation.md)，完整标准见[项目验收](project-acceptance.md)。执行结果保存在对应 CI 或忽略的验收目录，不把局部安装通过当作全部 T01–T47 或全部核心产品通过。
