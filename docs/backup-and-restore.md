# 数据备份与恢复指南（SOP）

Retrom 将数据目录按生命周期拆分为持久区（`managed/`）、暂存区（`work/`）和缓存区（`cache/`），并内置 `retrom backup snapshot` 与 `retrom backup verify` 工具。本文说明**该备什么、什么时候执行什么命令、应当避免哪些操作，以及标准的备份与恢复 SOP**，适用于将本地数据通过 Restic、rclone、rsync 或第三方云盘同步工具归档到远端存储的自托管环境。

---

## 1. 备份范围：该备什么、不该备什么

| 资产 | 典型宿主机路径 | 是否必须备份 | 说明 |
| --- | --- | --- | --- |
| **PostgreSQL 数据库** | `pg_dump -Fc` 导出文件 | **必须** | 业务事实唯一权威（游戏、文件索引、媒体、存档元数据、BIOS、目录、标签、用户） |
| **受管持久文件** | `data/managed/`（仅含 `games/`、`saves/`、`bios/`） | **必须** | 不可变的业务正文文件（ROM/项目包、封面视频、存档与截图、BIOS），通过 `retrom backup snapshot` 冻结后读取 |
| **账号链接签名密钥** | `data/account-link.key`（32 B，`0600`） | **必须** | 保护邀请与密码重置链接签名，`snapshot --phase=finalize` 会自动一并复制 |
| **部署配置与凭据** | `.env`、`docker-compose.yml`、Nginx 配置与 HTTPS 证书 | **建议单独保管** | 重建部署环境所需，注意加密保管，切勿明文提交 Git |
| 暂存工作区 | `data/work/`（`temporary/`、`runs/`、`uploads/`） | **不要备份** | 导入中/上传中/运行中的临时文件；必须在 `managed/` 同一文件系统 |
| 缓存区 | `data/cache/`（`thumbnails/`） | **不要备份** | 惰性生成的 WebP 封面缩略图缓存，恢复后按需自动再生 |
| 运行时 Provider | `data/providers/` | **不要备份** | 启动时自动按版本清单下载与校验，可随时重建 |
| Redis | Redis 内存/容器 | **不要备份** | 仅存短时效运行上下文与限流状态，不影响持久业务数据 |

> **关键原则**：**PostgreSQL 与 `data/managed/` 必须配对备份、配对恢复。** 单独备份其中一侧，或拿不同时间点的数据库与文件拼在一起，都会导致索引缺失或损坏。

---

## 2. 为什么不能直接同步活目录

直接让同步/网盘工具扫描正在运行的 `data/managed/` 会遇到两类一致性问题：

1. **数据库与文件时间点错位**：先传文件再 `pg_dump`，窗口内新入库的游戏或新保存的存档在 DB 里已有记录、备份文件里却没有；先 `pg_dump` 再传文件，窗口内被删除或覆写的旧文件可能在读取前就被后台清理删掉。
2. **浪费带宽与污染远端**：若直接同步整个 `data/`，会把 `work/`、`cache/`、`providers/` 中高频变化的半成品、大体积运行包与缩略图反复传到远端。

Retrom 通过以下机制支持**不停机一致性备份**：

- `data/managed/` 中所有文件都是先在 `work/temporary/` 写完校验再原子 `rename` 发布，**发布后永不原地修改**，不会出现“写了一半的半截 ROM”。
- 文件替换、存档覆写和删除均有 **24 小时退休宽限期**，不会在备份窗口内瞬间消失。
- `retrom backup snapshot` 通过**两遍同盘硬链接**把 `pg_dump` 夹在中间：
  - **T0（`pin`）**：硬链接钉住当前所有持久文件，防止导出期间旧文件被删除；
  - **T1（`pg_dump`）**：PostgreSQL 以单事务拍出一致性逻辑快照；
  - **T2（`finalize`）**：补齐 T0～T1 窗口内新提交的文件，并复制 `account-link.key`。

完成后得到的 `<SNAP>` 目录就是一个**时间点完全自洽、完全静止的冻结副本**（同盘硬链接几乎不占额外磁盘空间），第三方备份工具从容读取 `<SNAP>` 上传即可，上传耗时再长也不会被线上写入干扰。

---

## 3. 标准日常备份 SOP（不停机推荐方案）

### 3.1 前置条件

1. 宿主机快照输出目录（如 `$DEPLOY_DIR/data/backup-snapshot/current`）**必须与 `data/managed/` 在同一文件系统**，且在容器内可见（默认挂载 `./data:/var/lib/retrom` 时，容器内路径为 `/var/lib/retrom/backup-snapshot/current`）。
2. 快照目录**不能**与 `RETROM_DATA_DIR` 根目录或 `managed/`、`work/`、`cache/` 重叠（例如不能设为 `/var/lib/retrom` 或 `/var/lib/retrom/managed/snap`），否则 CLI 会直接拒绝。
3. 确认容器进程用户（默认 UID/GID `1000:1000`）对快照父目录有写权限。
4. 定时调度必须使用 `flock` 文件锁，保证上一轮上传尚未结束时不会启动新一轮备份。

### 3.2 执行顺序（什么时候执行什么命令）

| 阶段 | 执行时机 | 命令 / 动作 | 目的 |
| --- | --- | --- | --- |
| **0. 抢锁与清场** | 任务启动时 | `flock -n` 加排他锁；`rm -rf "$SNAP_HOST"` | 防止并发重叠；清理上次异常中断遗留的旧快照 |
| **1. T0 预钉住** | `pg_dump` **之前** | `retrom backup snapshot --phase=pin --output="$SNAP_CONT"` | 仅按白名单硬链接 `managed/{games,saves,bios}` 到 `durable/`，锁定现有 inode |
| **2. T1 导库** | `pin` 成功**之后** | `pg_dump -U retrom -Fc retrom > ...retrom.dump.tmp && mv ...` | 获取 PostgreSQL 单事务一致快照，写完再原子重命名 |
| **3. T2 补齐收口** | `pg_dump` 成功**之后** | `retrom backup snapshot --phase=finalize --output="$SNAP_CONT"` | 补齐 T0～T1 新发布文件，并原子复制 `account-link.key` |
| **4. 归档可读性检查** | 上传前（推荐） | `pg_restore --list "$SNAP_HOST/database/retrom.dump" >/dev/null` | 确认本次数据库 dump 归档完整可读，避免把截断文件传到远端 |
| **5. 增量上传** | `finalize` 成功**之后** | `restic backup --ignore-ctime "$SNAP_HOST"` 等第三方工具 | 从冻结目录去重、加密、增量上传到远端/云盘 |
| **6. 清理快照** | 上传结束（无论成败） | `trap 'rm -rf "$SNAP_HOST"' EXIT` | 解除硬链接引用，避免已退役大文件长期占盘 |

### 3.3 生产备份脚本模板

以下脚本可直接作为宿主机定时任务入口（按实际部署目录、Compose 服务名与远端仓库调整变量）：

```bash
#!/usr/bin/env bash
set -euo pipefail

# 0. 互斥锁：如果上一轮上传还没结束，直接跳过，避免任务重叠冲突
exec 9>/var/lock/retrom-backup.lock
flock -n 9 || { echo "[$(date -Is)] previous backup still running, skip"; exit 0; }

DEPLOY_DIR="/path/to/retrom-deploy"
COMPOSE=(docker compose --env-file "$DEPLOY_DIR/.env")
PG_SERVICE="postgres"        # 按你的 docker-compose.yml 实际服务名调整
PG_USER="retrom"
PG_DB="retrom"

SNAP_HOST="$DEPLOY_DIR/data/backup-snapshot/current"
SNAP_CONT="/var/lib/retrom/backup-snapshot/current"

# 无论成功或失败，退出时清理临时硬链接快照，防止长期钉住已删除文件
cleanup() {
  rm -rf "$SNAP_HOST"
}
trap cleanup EXIT

cd "$DEPLOY_DIR"
rm -rf "$SNAP_HOST"

# 1. T0: 预硬链接钉住现有持久文件
"${COMPOSE[@]}" exec -T retrom \
  retrom backup snapshot --phase=pin --output="$SNAP_CONT"

# 2. T1: PostgreSQL 单事务一致性导出（先写临时文件再原子改名）
mkdir -p "$SNAP_HOST/database"
"${COMPOSE[@]}" exec -T "$PG_SERVICE" \
  pg_dump -U "$PG_USER" -Fc "$PG_DB" > "$SNAP_HOST/database/retrom.dump.tmp"
mv "$SNAP_HOST/database/retrom.dump.tmp" "$SNAP_HOST/database/retrom.dump"

# 3. T2: 补齐窗口内新增文件与 account-link.key
"${COMPOSE[@]}" exec -T retrom \
  retrom backup snapshot --phase=finalize --output="$SNAP_CONT"

# 4. 校验本次 PostgreSQL 归档可读（避免导出异常被静默上传）
"${COMPOSE[@]}" exec -T "$PG_SERVICE" \
  pg_restore --list < "$SNAP_HOST/database/retrom.dump" >/dev/null

# 5. 上传冻结快照（三选一，见下文 3.4 节）
restic -r rclone:gdrive:retrom-backup backup --ignore-ctime "$SNAP_HOST"
```

配合 `cron` 每日低峰调度（日志独立落盘，切勿把密码写进 crontab）：

```cron
0 3 * * * /usr/local/bin/retrom-backup.sh >> /var/log/retrom-backup.log 2>&1
```

### 3.4 第三方上传工具接入建议

#### 方案 A：Restic 直传云盘（Google Drive / OneDrive / rclone 支持的远端）

```bash
# 必须加 --ignore-ctime：硬链接增减会改写 ctime，不加会导致每次重读全盘算哈希
restic -r rclone:gdrive:retrom-backup backup --ignore-ctime "$SNAP_HOST"
```

- **保留策略清理**：`restic forget --keep-daily 7 --keep-weekly 4 --keep-monthly 6 --prune` **必须放在同一把 `flock` 锁内**（例如在 `backup` 之后、同一脚本里按周执行），不要另起一个无锁定时任务并发跑 `prune`。
- **上传耗时超过备份周期怎么办**：得益于 `flock -n`，上一轮没传完时新周期会直接跳过，不会破坏仓库或生成重叠快照。

#### 方案 B：本地 Restic 仓库 + 异步同步到慢速网盘（大库 / 115 等无原生 API 网盘推荐）

当游戏库达到数百 GB～数 TB、远端上传可能持续数小时甚至数天时，推荐两段解耦：

1. **阶段一（本地秒级/分钟级完成）**：在上述脚本第 5 步把 `$SNAP_HOST` 备份到**本地或局域网 NAS 的 Restic 仓库**（`restic -r /backup/restic-repo backup --ignore-ctime "$SNAP_HOST"`），随后立刻释放 `$SNAP_HOST` 快照。
2. **阶段二（后台异步同步）**：用另一套 `flock` 保护的传输任务（`rclone sync` 或第三方网盘客户端）将本地 Restic 仓库同步到 Google Drive / 115 网盘。
   - **重要**：执行 `rclone sync` 同步本地 Restic 仓库期间，不要与本地 `restic backup` / `restic prune` 并发写入同一仓库（共用一把仓库锁，或同步只读的 LVM/ZFS/Btrfs 快照）。

#### 方案 C：rsync / rclone 直接同步镜像（无历史版本去重）

若只需维护一份远端镜像（如离线硬盘或单份镜像目录）：

```bash
rsync -aH --delete --delay-updates "$SNAP_HOST/" /mnt/usb-backup/retrom/
```

> 仅保留单份镜像时，若本地发生误删且未及时发现，下一次 `--delete` 会同步覆盖远端；重要数据仍建议优先使用支持多版本快照的 Restic。

---

## 4. 停机冷备 SOP（版本大升级 / 整机迁移前）

执行重大升级、数据库维护或服务器迁移前，建议做一次**停写窗口冷备**：

```bash
cd "$DEPLOY_DIR"

# 1. 仅停止应用层，保持 PostgreSQL 运行以导出数据库
docker compose --env-file .env stop retrom retrom-web

# 2. 导出数据库并校验归档可读
BACKUP_DIR="/data/backups/before-upgrade-$(date +%Y%m%dT%H%M%S)"
mkdir -p "$BACKUP_DIR"
docker compose --env-file .env exec -T postgres \
  pg_dump -U retrom -Fc retrom > "$BACKUP_DIR/database.dump"
docker compose --env-file .env exec -T postgres \
  pg_restore --list < "$BACKUP_DIR/database.dump" | grep -c 'TABLE DATA'

# 3. 拷贝持久目录与密钥（XFS/Btrfs 同盘支持 --reflink=always 零拷贝独立 inode；其余文件系统用 cp -a）
cp -a --reflink=auto data/managed "$BACKUP_DIR/managed"
[ -f data/account-link.key ] && cp -a data/account-link.key "$BACKUP_DIR/account-link.key"
cp -a docker-compose.yml .env "$BACKUP_DIR/"
sync
```

> **提示**：切勿在常规停服时执行 `docker compose down --volumes`，否则会删除 PostgreSQL 命名卷。

---

## 5. 应当避免的操作（红线清单）

| 应避免的操作 | 会导致什么问题 | 正确做法 |
| --- | --- | --- |
| **直接同步活目录 `data/` 或 `data/managed/`** | 产生 DB 与文件时间点不一致，并把 `work/`、`cache/`、`providers/` 大量无用临时数据传到云盘 | 始终通过 `pin → pg_dump → finalize` 生成冻结快照后，只上传快照目录 |
| **颠倒顺序或省略 `finalize`** | 先 `pg_dump` 再 `pin` 可能丢掉刚退休的文件；只跑 `pin` 省略 `finalize` 会漏掉 `pg_dump` 期间新提交的 ROM/存档以及 `account-link.key` | 严格按 `pin` → `pg_dump` → `finalize` 三步顺序执行 |
| **跨分区指定 `--output`，或把 `--output` 放进 `managed/`、`work/`、`cache/` 内** | 跨文件系统无法创建硬链接（报跨设备错误）；放进业务分区内会污染数据或导致递归链接（CLI 会拒绝） | 将快照目录放在 `RETROM_DATA_DIR` 下独立的同盘兄弟目录，如 `/var/lib/retrom/backup-snapshot/current` |
| **长期保留临时快照目录不删除** | 硬链接会一直钉住已删除游戏或被替换旧存档的 inode，导致 Retrom 回收后宿主机磁盘空间依然不释放 | 始终在脚本里用 `trap 'rm -rf "$SNAP_HOST"' EXIT` 清理本次快照 |
| **不加锁并发跑多个备份任务，或与 `restic prune` 并发** | 第二轮可能覆盖/删除第一轮正在读的快照目录，或触发 Restic 仓库锁冲突 | 所有备份与 `prune` 共享同一 `flock` 互斥锁 |
| **Restic 不加 `--ignore-ctime`** | 创建和删除硬链接会刷新原文件 `ctime`，Restic 会误判文件改动从而每次全盘重读计算哈希（TB 级库会拖慢数小时） | 始终传 `--ignore-ctime`（硬链接不会修改文件 `size` 与 `mtime`） |
| **只备文件不备库，或漏备 `account-link.key`** | 缺数据库无法重建游戏库关系与元数据；缺 `account-link.key` 会使已有邀请与密码重置链接失效 | 每次备份必须同时包含 `database/retrom.dump`、`durable/{games,saves,bios}` 与 `durable/account-link.key` |
| **使用网盘客户端双向同步挂载 `data/managed/`** | 网盘客户端改写权限、重命名冲突副本或写入非受管文件，会破坏原子发布与只读契约 | 备份链路严格单向只读（快照 → 远端），禁止任何外部工具直接写 `data/managed/` |
| **服务运行中直接覆盖恢复文件或数据库** | 正在运行的 `retrom` 与内存/Redis 会话会覆盖或读到撕裂状态 | 恢复前必须先停止 `retrom` 与 `retrom-web` |

---

## 6. 标准恢复与灾备验证 SOP

当需要整机灾备恢复或在测试机演练恢复时，按以下步骤执行：

### 6.1 恢复步骤

```bash
cd "$DEPLOY_DIR"

# 1. 停止应用层（保留或先启动 postgres）
docker compose --env-file .env stop retrom retrom-web
docker compose --env-file .env up -d postgres

# 2. 先从远端把目标快照还原到临时目录（示例为 restic）
RESTORE_TMP="/tmp/retrom-restore"
rm -rf "$RESTORE_TMP"
restic -r rclone:gdrive:retrom-backup restore latest --target "$RESTORE_TMP"
# 假设快照根目录还原后位于 $RESTORE_SRC（含 database/retrom.dump 与 durable/）
RESTORE_SRC="$(find "$RESTORE_TMP" -maxdepth 4 -type d -name durable -printf '%h\n' | head -n 1)"

# 3. 恢复 PostgreSQL（清空并重建空库后导入，避免残留旧表冲突）
docker compose --env-file .env exec -T postgres \
  psql -U retrom -d postgres -c "DROP DATABASE IF EXISTS retrom;"
docker compose --env-file .env exec -T postgres \
  psql -U retrom -d postgres -c "CREATE DATABASE retrom OWNER retrom;"
docker compose --env-file .env exec -T postgres \
  pg_restore -U retrom -d retrom --no-owner --no-privileges < "$RESTORE_SRC/database/retrom.dump"

# 4. 恢复持久文件与 account-link.key（旧目录建议先移走留底，确认无误再删）
mkdir -p data/managed data/work data/cache data/providers
for sub in games saves bios; do
  rm -rf "data/managed/$sub"
  if [ -d "$RESTORE_SRC/durable/$sub" ]; then
    cp -a "$RESTORE_SRC/durable/$sub" "data/managed/$sub"
  else
    mkdir -p "data/managed/$sub"
  fi
done
if [ -f "$RESTORE_SRC/durable/account-link.key" ]; then
  cp -a "$RESTORE_SRC/durable/account-link.key" data/account-link.key
  chmod 600 data/account-link.key
fi

# 5. 修复宿主机目录属主（容器运行用户默认 UID/GID 1000:1000）
chown -R 1000:1000 data/managed data/work data/cache data/providers
[ -f data/account-link.key ] && chown 1000:1000 data/account-link.key

# 6. 恢复后执行全量完整性校验（含 SHA-256 流式校验）
docker compose --env-file .env run --rm --no-deps retrom \
  retrom backup verify --verify-sha256

# 7. 校验通过后启动完整服务（providers 自动校验补齐，cache 缩略图按需再生）
docker compose --env-file .env up -d
docker compose --env-file .env ps
```

### 6.2 理解 `retrom backup verify` 与巡检建议

`retrom backup verify` 会分页遍历 PostgreSQL 五张持久业务表（`game_file_tab`、`game_media_tab`、`bios_file_tab`、`save_tab`、`game_translation_tab`，含历史 `origin_info` 与存档截图）的所有活动记录，校验持久文件完整性并输出 JSON 报告；发现任何异常时返回**非零退出码**。

| 校验模式 | 命令 | 校验内容 | 推荐执行频率 |
| --- | --- | --- | --- |
| **快速巡检（默认）** | `retrom backup verify` | 文件存在性、普通文件检查（拒绝符号链接）、精确字节大小 | 每周例行巡检活库，或将快照 `retrom.dump` 导入临时库后配合 `--durable-dir=<SNAP>/durable` 做离线演练 |
| **全量内容校验** | `retrom backup verify --verify-sha256` | 在快速巡检基础上，对有摘要记录的文件流式重算 SHA-256（发现静默位翻转/截断） | **每次灾备恢复后必跑**，平时建议每月或每季度低峰期执行一次 |

> **注意**：不要在有并发写入时拿**线上活数据库**直接配合 `--durable-dir=<SNAP>/durable` 去核对旧快照——在 `finalize` 之后新提交的游戏或存档已写入活库、但不会出现在已冻结的快照里，会产生误报。校验单个冻结快照时，应将快照内的 `database/retrom.dump` 还原到临时库后再运行 `retrom backup verify --durable-dir=<SNAP>/durable`。

关键返回字段与处置建议：

- `ok: true`：全部活动记录均完好，总检查文件数见 `checkedFiles`，总校验字节数见 `verifiedBytes`。
- `missingFiles > 0`（`reason: "missing"`）：数据库有活动记录但磁盘缺文件。说明备份不完整或磁盘文件被误删，需从最近完整快照中核对补齐，切勿继续覆盖正常备份。
- `invalidFiles > 0`（`reason: "invalid_key"` / `"non_regular"`）：路径非法或出现符号链接等非普通文件，检查恢复过程是否引入异常链接或损坏映射。
- `corruptedFiles > 0`（`reason: "size_mismatch"` / `"sha256_mismatch"`）：文件大小或内容哈希与数据库记录不符（常见于磁盘静默损坏、传输中断或异常覆写），应从历史完好备份恢复对应文件并排查存储介质健康状态。
- `issues` 最多输出前 100 条明细，超出时 `truncatedIssues` 为 `true`。

---

## 7. 旧目录布局迁移提示

如果实例最初部署于三区拆分之前的版本，`data/managed/` 下可能遗留 `thumbnails/`、`runs/`、`temporary/`，或 `data/` 下遗留 `uploads/`。旧数据完全兼容，只需在停机窗口把这些非持久目录移出 `data/managed/`（`games/`、`saves/`、`bios/` 保持原地不动）：

```bash
docker compose --env-file .env stop retrom retrom-web
mkdir -p data/cache data/work
[ -d data/managed/thumbnails ] && mv data/managed/thumbnails data/cache/thumbnails
rm -rf data/managed/runs data/managed/temporary data/uploads
docker compose --env-file .env up -d retrom retrom-web
```

迁移完成后确认 `data/managed/` 下只剩 `bios/`、`games/`、`saves/`，即可按本文第 3 节启用不停机一致性备份流程。

---

## 8. 内建 S3 旁路加密分块备份与一键重建（纯游戏库资产）

如果希望免去宿主机外部 `cron` / Restic / `pg_dump` 运维脚本，且灾备场景只需保留**公共游戏库资产**（目录、核心列表、共享标签、BIOS、游戏元数据、ROM/项目包、封面/视频媒体与译文；不含用户账号、会话、存档、收藏、最近游玩及联机房间），可启用内建 S3 旁路备份：

- **零侵入主链路与页面热配置**：不再依赖环境变量或重启容器，管理员在 `/admin/backup` 的「存储与配置」Tab 先填写并测试远程存储 S3 连接（保存至 `app_kv_tab` key `storage.s3`），再配置 32 字节主加密密钥与分块/并发/快照/GC 策略（`backup.config`）；默认保持同步暂停（`backup.control.syncEnabled=false`），方便先核对或直接执行空库重建。
- **本地流式分块加密**：按配置的分块上限（默认 `128 MiB`）切块，采用信封加密 + AES-256-GCM 64 KiB 分帧流式加密后上传至匿名随机路径（`<prefix>/blobs/<ab>/<uuid>/<chunk>`），零本地密文临时文件、支持块级断点续传并防远端误扫。
- **周期性独立全量快照**：所有活跃游戏库文件同步完成后，后端按配置的自动快照周期（默认 `7` 天；首次同步完成立即拍首份基线；`0` 为仅手动）将 9 张游戏库事实表与分块映射导出为加密 `.retrom-snap` 全量清单上传至 `<prefix>/snapshots/`（默认保留最近 `10` 份；`project_package` 的派生索引表 `game_file_member_tab` 不写入快照，而是在恢复落盘 ZIP 时本地自动重建）。**每份快照都是 100% 完整独立个体**，恢复时任选一份即可重建。
- **管理后台 `/admin/backup`**：
  - **存储与配置**：首次配置需先填写 S3 参数并通过连通性测试后才允许保存，保存后只读锁定禁止直接修改（防止误改桶或前缀触发大规模重传）；如需更换存储须先暂停同步并显式删除旧配置（清空本地索引且不删远端文件）；主加密密钥在存在已同步文件时自动锁定，分块大小仅对后续新同步文件生效，所有 API 响应对密钥严格脱敏；
  - **同步状态**：支持随时手动开启/暂停后台同步（暂停立即中止在途分块并将状态回退为待同步、保留已完成分块断点，重启后保持暂停状态）、毫秒级热调节上传总限速（默认 `1 MiB/s`，支持不限速或自定义），实时展示同步状态机阶段、5 秒滑动窗口聚合上传速率、精确剩余待传字节、ETA、单文件当前分块进度与最新 `2,000` 条同步明细表；
  - **快照与重建**：完成 S3 配置即可列出并下载加密快照留底；配置主加密密钥后即可在全新空库一键预检（按尚未入库的剩余体积校验磁盘空间）并**按游戏原子重建**（支持勾选跳过缺失封面/译文，不留悬空脏引用），同时提供受全量保留快照保护的保守远端 GC；
  - **TB 级长任务断点续传与重启自动续跑**：重建任务在 `app_kv_tab`（key `backup.restore_task`）持久化状态并在 `work/backup-restore/<jobId>/` 保存加密快照副本与按分块位图记录的 `WriteAt` 断点文件（并发分块下载 + 瞬时网络错误自动退避重试，无需 2 倍合并空间）。关闭浏览器不影响后台运行；后端优雅重启或容器重建后会自动从上次已完成的分块继续恢复，无需重下已完成数据。任务结束后可在页面点击「关闭提示」清除终态面板；
  - **持久化异常日志与轻提示**：后台同步、分块上传、快照生成、远端 GC 及重建任务失败均自动持久化记录到 `app_log_tab`（`catalog=backup`，10 分钟内同类异常自动折叠计数，7 天后自动清理）。当近 1 小时存在备份异常日志时，`/admin/backup` 页头展示轻量提示入口，点击直达 `/admin/logs?catalog=backup` 查看完整原始错误。

切记妥善离线保管 **S3 凭据** 与 **32 字节主加密密钥**（后台保存后不再明文回显；主密钥丢失将无法解密远端数据）。
