# 受管文件与数据库

PostgreSQL保存事实，Redis保存TTL临时run与原子作用域限流，本地POSIX文件系统保存payload。管理员选择的来源路径只读；批准、启动、恢复只消费受管文件，源文件移走不影响已导入内容。私有ROM/BIOS和路径不提交Git。

数据根目录 `RETROM_DATA_DIR` 按生命周期划分为三个独立分区，数据库的 `storage_key` 仍保持逻辑相对路径不变：

| 内容 | 数据库 / 运行逻辑路径 | 物理路径（相对 `RETROM_DATA_DIR`） | 纳入备份 |
| --- | --- | --- | --- |
| 游戏内容及媒体 | `games/<game-id>/<file-uuid>` | `managed/games/<game-id>/<file-uuid>` | 是 |
| 历史 KRKR 离线原档（新导入不再生成，支持显式命令回收） | `games/<game-id>/origins/<game-file-id>/original` | `managed/games/<game-id>/origins/<game-file-id>/original` | 是 |
| 存档 payload 及截图 | `saves/<save-id>/<file-uuid>` | `managed/saves/<save-id>/<file-uuid>` | 是 |
| BIOS／运行依赖 | `bios/<bios-file-id>/<file-uuid>` | `managed/bios/<bios-file-id>/<file-uuid>` | 是 |
| 封面缩略图缓存（惰性生成） | `thumbnails/cover-sm/<xx>/<sha256>.webp` | `cache/thumbnails/cover-sm/<xx>/<sha256>.webp` | 否 |
| Run 临时资源（mkxp 子集 ZIP） | `runs/<run-id>/<file-uuid>` | `work/runs/<run-id>/<file-uuid>` | 否 |
| 尚未发布的临时文件、导入暂存 | `temporary/<uuid>` | `work/temporary/<uuid>` | 否 |
| 浏览器分块上传暂存 | — | `work/uploads/<upload-id>/` | 否 |

`managed/` 只保存不可变持久业务对象（`games/`、`saves/`、`bios/`）；`work/` 必须与 `managed/` 位于同一文件系统（启动时校验设备号），以保障从 `work/temporary/` 到 `managed/` 的原子 `rename` 及 `StageTree` 硬链接；`cache/thumbnails/` 使用独立的 `cache/thumbnails/.tmp/` 暂存并原地原子发布，可随时清空重建，也允许单独挂载高速盘。账号链接密钥另存于 `RETROM_DATA_DIR/account-link.key`。`providers/` 默认由 `RETROM_PROVIDER_ROOT` 独立管理，可按清单重下，不纳入备份。备份只需包含 PostgreSQL、`managed/`、`account-link.key` 及部署配置，完整操作步骤、红线清单与灾备恢复流程见[备份与恢复指南](backup-and-restore.md)及[Docker 部署指南](docker-deployment.md#数据备份与版本升级)。

准备先写 `work/temporary/` 独占文件，计算 SHA/大小、fsync，再原子 rename 并 fsync 文件/父目录。通用存储允许0字节项目文件；ROM/save/BIOS领域在适用边界要求非空。DB事务内不进行复制、解包或Node运行准备。

普通受管文件及每个逻辑成员上限为 8 GiB；项目最多 50,000 成员，正文总量最多 64 GiB。受管项目 ZIP 支持 ZIP64，物理上限另加每个成员两份最长路径、头部和 ZIP64 元数据的预算，不能套用 8 GiB 或恰好 64 GiB 的限制。目录/归档读取同时限制实际成员数量和字节数；拒绝危险、重复路径、符号链接和加密归档成员。

runtime 声明 ZIP_STORE 布局的项目在导入/替换的内容准备阶段写为一个 STORE ZIP；当前包含 RPG Maker 七种版本、WOLF RPG Editor、BGI、CatSystem2、CMVS / CVNS、YU-RIS、FAVORITE FVP、AliceSoft（System 1-3 / System 3.x / System 4）、AI5WIN、ShiinaRio、NeXAS、Ren'Py、SystemNNN、Siglus、RealLive、AVG32、TyranoScript、洞窟物语、GameMaker、LÖVE、KRKR、ONS 和 ScummVM。原生 ZIP、单 ROM 及范围外文件集合使用 FILES 布局。输入仍接受目录、ZIP、7z 和标准 `.love` 归档；ASAR/EXE 等项目转换由 runtime 解释，不新增 gzip/RAR 导入能力。浏览器上传只是可选来源，不是打包依赖。

项目内容准备过程先在 `temporary/` 下解包或暂存源文件，经 `normalize-content` 归一化后构建运行包：写入的同一遍计算整包大小和摘要，随后逐成员回读校验，再 fsync/rename，然后短事务发布物理包记录与成员索引。完成、失败及取消清理本次暂存；事务结果不明先按分配 ID 核实。STORE 不压缩正文，活动受管运行内容保留一份包；所有平台（包括 KRKR）新导入与内容替换均不再额外留存离线原档；只读来源原包不由系统删除。空间检查按实际展开量与新包所需空间计算并保留 1 GiB 余量，不按压缩输入大小乘二估算。

历史版本为改写后的 KRKR 游戏保留在 `games/<game-id>/origins/<game-file-id>/original` 的离线原档仍保持向后兼容：不展示、不提供下载/重转换/切换 API，审核和正式运行始终读取当前主文件及逻辑成员；未手动回收前，备份仍应包含数据库和 `managed/` 下的全部目录。

通过 metadata.pegasus.txt 等挂载来源导入时，来源中的元数据、原档、补丁、封面和其他文件始终保留。平台只回收自己在受管根内创建的导入副本与归一化中间文件；清理不接受来源绝对路径。替换已入库内容仍先校验并发布新包、确认事务，再由既有退休清理按 24 小时宽限和当前引用复查回收旧受管内容。提交结果无法核实时保留已发布的新文件，不能把核对失败当作未提交后删除。

大项目的 normalize-content 请求最多执行60分钟，单个扫描候选准备最多90分钟；后台内容替换从接收起最多90分钟，包含有界等待、来源暂存、归一化、构包校验和提交。提交HTTP结束不取消已接收替换；显式取消与服务停止传入后台上下文，在发布前生效。进入短事务发布边界时canCancel=false，取消请求返回当前进度，不能将已发布内容报告为cancelled；COMMIT结果不明按本次分配文件ID核实，不能盲删。HTTP请求仍为10分钟，运行临时资源拼装仍为2分钟。替换只保存Redis暂态，不增加持久业务表，原子发布及退休文件清理规则保持一致。

runtime 可返回有界的归一化摘要，Host 在输出文件大小与摘要核对后写入结构化服务日志。摘要包含转换器标识、版本、来源内容摘要、格式与校验/修正数量及最多八类告警，不进入 Game 配置、内容身份或业务表。异常修正和省略的物理条目还可附带最多 2,048 条结构化明细，整个摘要编码不超过 4 MiB；正常条目不逐项记录。每条必填稳定告警码和归档/成员逻辑相对路径（各最多 4,096 字节），可选过滤前后 SHA-256、大小（各不超过 8 GiB）、32 位无符号 seed/校验值，不包含宿主绝对路径。过滤前 SHA-256 对应解压后尚未过滤的资源流，不等同于整个原物理归档的摘要。详细临时审计与归一化输出一起回收，服务日志保留异常明细；该阶段日志不表示数据库提交或游戏运行已经成功。

运行资源冻结具体 key、包记录、成员偏移、长度和 SHA。浏览器继续使用普通单文件 URL/Range，服务端返回逻辑成员的长度、强 ETag 和 MIME，不暴露物理偏移。Linux 保留可用的 sendfile 路径；每次请求使用独立描述符，有界 Read/Seek 及 ServeContent 的受限复制防止跨成员读取。Tyrano/ScummVM 等宿主工具也通过同一有界 locator 读取。

mkxp 所需 ZIP 的成员集合和路径完全一致时复用物理包；子集或路径不同则在 `runs/<run-id>/` 生成 Run 临时 ZIP。成员正文在复制时已核对 SHA，临时 ZIP 只校验目录与偏移，不逐成员回读、不 fsync。关闭时释放，每次读取 Run 续期，过期或进程中断残留按与 Run 相同的两小时空闲宽限有界回收；`temporary/` 下的导入暂存及其他未发布文件仍按 24 小时宽限回收，长时间导入不会被提前清理。不会每次启动都新增永久游戏 ZIP。

宿主工具需要真实目录树时（如 ScummVM 检测），独立受管文件以硬链接暂存，不复制字节；只有项目包成员需要复制，复制前按所需字节加 1 GiB 余量检查可用空间。暂存树成员的回收时间取成员与顶层暂存目录 mtime 的较新者，避免新硬链接继承旧源文件时间而被提前回收；不修改源 inode 时间。

文件替换写新路径，再短事务活动切换；退休文件24小时宽限。覆写已有存档提交成功后会刷新被替换旧 payload 与旧截图的修改时间，使其同样受 24 小时宽限保护，避免在备份窗口内被孤立清理提前删除。单维护worker每分钟处理≤50个deleted Game、每类≤100退休文件、≤50个仍有私人资源的deleted User，以及≤1000个文件系统遍历步骤。扫描器保留目录偏移，空ReadDir批次和并发消失目录安全处理，不全量walk/sort。终态scan进度超过24小时分批删除≤200。

删除Game先收回Game及Save owner字节，再短事务清关系和从属行、标记purged。移除失败保留deleted和从属路径，下轮重试；退休单文件先复查当前active引用，引用存在保留字节。孤立扫描保护所有 active／deleted 文件记录所拥有的 payload、媒体及存档截图；deleted 文件只走按数据库 updated_at_ms 计算宽限的有界退休清理，不能因物理 mtime 很旧而绕过宽限、失败重试或每批数量限制。没有数据库归属的残留才按物理时间宽限回收；purged 行不继续占有字节。清理失败记录错误，不建立持久工作流事件或恢复计划。

历史原档按规范路径中的文件主键、Game ID 以及 `ext_info` 仍包含 `origin_info` 对象判断归属，仍持有 `origin_info` 的 active/deleted 拥有者受孤立清理保护；错配 Game、无主、已清除 `origin_info` 或 purged 拥有者按现有孤立宽限回收。文件退休时先移除主内容及该记录独占的附件目录，两者都成功后才标记 purged；失败保留 deleted 和元数据重试。删除整款游戏回收整个 Game owner，包含全部历史原档；不会跟随原档目录中的跨拥有者符号链接。外部替换不再为新记录生成原档，旧记录的既有原档随旧记录退休。

数据库迁移没有业务 seed；001 为完整基线，后续 migration 就地追加、不清空数据，标题字母序在启动时按版本回填排序键。新版本通过统一内容目录读取 FILES 和 ZIP_STORE 两种合法布局，既有散文件无需在启动时重打包。破坏性开发 reset 必须停止 exact PFB 并归档 data 与 postgres，保留 Provider/缓存/ID/URL。

升级后，管理员可在相同数据库、受管根及配套 runtime/Provider 环境执行：

```sh
retrom content pack-existing --dry-run --all
retrom content pack-existing --apply --game-id <UUID>
retrom content pack-existing --apply --all --limit 20
```

默认预览；--all 和 --game-id 二选一，每次默认最多处理 20 个项目，已完成或范围外的游戏不占限额。工具串行读取当前受管散文件并核验大小/SHA，不需要上传来源，不重新识别入口或生成配置。新包准备完成后锁定 Game 并复查版本/文件快照，原子切换文件布局、递增版本，保留 Game ID、状态、来源、配置、contentHash 及私人关系。失败保留原活动内容；已完成项目重跑跳过，提交结果不明先核实，空间不足停止后续转换。

旧文件继续按 24 小时宽限退休。只改变布局时若旧记录已有历史原档，将其校验并复制到新记录自己的附件目录，不复用旧路径；多个独立原档无法合并为单一拥有者时拒绝该次打包。已是项目包时重跑保留现有原档。批量迁移需累计预留所有尚未回收旧文件、旧原档、新包及新原档同时存在的空间，dry-run 的 AdditionalBytes 包含需要复制的原档。正式转换前备份同一时间点的数据库和受管内容；仅回滚应用镜像不会撤销新的存储布局。此命令不在启动或数据库 migration 中自动执行。

若需手动回收线上存量历史 KRKR 离线原档，可在相同数据库与受管根环境执行（无需 runtime 或 Provider）：

```sh
retrom content prune-origins --dry-run --all
retrom content prune-origins --dry-run --game-id <UUID>
retrom content prune-origins --apply --game-id <UUID>
retrom content prune-origins --apply --all --limit 20
```

默认预览；`--all` 与 `--game-id` 二选一，`--limit` 范围为 1..1000（默认 20），无历史原档的游戏不占限额。预览时仅校验受管原档路径（拒绝符号链接）并汇报每款游戏的原档数量、缺失数量和可释放字节，不修改数据库或磁盘。`--apply` 时先锁 Game 并复核活动文件快照，在短事务内清除 `game_file_tab.ext_info.conversion_info.origin_info`（不递增 Game 版本，保留主运行包、成员索引、内容身份与运行配置，以及非空 `fingerprint`），提交确认后再删除 `games/<game-id>/origins/<file-id>/original` 与空附件目录；事务结果不明先复核是否仍存在 `origin_info` 归属再决定是否删盘；删盘若中途失败会报错，已清除元数据的残留原档也可由后续孤立清理在宽限期后回收。此命令同样不在启动或数据库 migration 中自动执行。

### 备份冻结快照与完整性核验

因 `managed/` 下所有业务文件均遵循先写暂存、校验 fsync 再原子 rename 且发布后永不原地修改，管理员可通过内置 CLI 在不停写的情况下构造一致性硬链接快照并核验持久文件完整性：

```sh
retrom backup snapshot --phase=pin --output=/var/lib/retrom/backup-snapshot/current
# 此处执行 pg_dump -Fc 导出数据库到快照目录
retrom backup snapshot --phase=finalize --output=/var/lib/retrom/backup-snapshot/current

retrom backup verify
retrom backup verify --verify-sha256 --durable-dir=/var/lib/retrom/backup-snapshot/current/durable
```

`snapshot` 要求 `--output` 位于 `managed/` 同一文件系统且不与 `managed/`、`work/`、`cache/` 重叠；只按白名单硬链接 `managed/{games,saves,bios}`（拒绝符号链接、忽略并发消失的已退休文件），并在 `finalize` 阶段补齐窗口内新增文件与 `account-link.key`。`verify` 只读分页检查四张持久表中全部 `active` 记录（含历史 `origin_info` 与存档截图），默认校验存在性与字节大小，传入 `--verify-sha256` 逐文件流式校验摘要，发现缺失或损坏时输出 JSON 报告并返回非零退出码。
