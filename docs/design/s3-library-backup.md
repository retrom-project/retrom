# Retrom S3 旁路加密分块备份与一键重建设计方案

> 状态：已实施（Implemented & Verified）  
> 目标仓库：`retrom`（PFB 分支：`codex/s3-backup`）  
> 关联既有文档：[备份与恢复指南](../backup-and-restore.md) · [受管文件与数据库](../storage-and-database.md) · [数据模型](../data-model.md) · [账号、配置与部署](../backend-api-and-operations.md)

---

## 1. 背景与目标

### 1.1 现状痛点
Retrom 当前提供 `retrom backup snapshot`（两遍硬链接）+ `retrom backup verify` 离线 CLI，依赖宿主机自行编排 `flock`、`pg_dump`、Restic 与网盘/rclone 脚本。该模式适合强一致全库冷备，但在个人与朋友间自托管场景下维护成本偏高：
- 需要在宿主机维护外部定时脚本、互斥锁、跨容器命令与 Restic 仓库清理；
- 恢复时需先将 Restic 快照完整还原到临时目录再拷回 `managed/`，占用双倍磁盘空间；
- 未加密或按明文路径直传第三方对象存储存在内容误扫与版权清理风险。

### 1.2 本方案目标
新增一套**完全旁路、默认关闭、纯游戏库资产范围**的内建 S3 备份与恢复能力：
1. **零侵入主链路**：用户运行游戏、读取媒体、导入与替换内容仍 100% 读写本地 `managed/` 磁盘与 PostgreSQL，未配置 S3 环境变量时模块完全静默。
2. **仅保留公共游戏库资产**：覆盖游戏元数据、ROM/项目包、封面/视频媒体、游戏目录、核心列表、标签、BIOS 与译文；明确排除用户账号、会话、存档、收藏、最近游玩、联机房间、历史 KRKR 离线原档与 `account-link.key`。
3. **本地流式加密 + 分块上传**：默认 `128 MiB` 分块（可调）、信封加密 + AES-256-GCM 流式分帧加密、S3 随机匿名路径，兼顾断点续传、低内存占用与防远端扫描。
4. **周期性全量独立快照**：每份 `.retrom-snap` 快照都是 **100% 完整独立的全量清单**（非差分），默认每 **7 天**在有变动且文件全部同步完成后自动生成（支持配置周期及手动随时生成）。
5. **可视化运营与柔性容错恢复**：管理后台 `/admin/backup` 统一展示同步进度表、历史快照列表，支持：
   - **空实例重建**（空 PG + 空 `managed/` → `/setup` 建管理员 → 一键按游戏原子重建）；
   - **本地缺损修复**（PG 完好但 `managed/` 缺失/损坏 → 从 S3 拉回补齐，对不可恢复项支持重试、忽略或一键清理失效引用）。
6. **保留既有离线 CLI**：原有 `retrom backup snapshot` / `retrom backup verify` 继续保留，供需要全库含用户/存档冷备的部署使用。

---

## 2. 资产范围与表级边界

### 2.1 纳入备份的 10 张表与 4 类受管文件

| 分类 | 数据库表 | 纳入过滤条件 | 关联受管文件（`managed/`） |
| --- | --- | --- | --- |
| 游戏目录 | `platform_instance_tab`、`platform_instance_core_tab` | 全量 | 无 |
| 共享标签 | `tag_tab`、`game_tag_tab` | `tag_tab.status = 'active'` 及关联活跃游戏 | 无 |
| 运行依赖 | `bios_file_tab` | `status = 'active'` | `bios/<bios-file-id>/<uuid>` |
| 游戏主体 | `game_tab` | `status IN ('pending_review', 'published')` | 无 |
| 游戏文件 | `game_file_tab`、`game_file_member_tab` | `game_file_tab.status = 'active'`（归属活跃游戏） | `games/<game-id>/<uuid>` |
| 媒体资源 | `game_media_tab` | `status = 'active'`（归属活跃游戏） | `games/<game-id>/<uuid>` |
| 译文包 | `game_translation_tab` | `status = 'active'`（归属活跃游戏） | `games/<game-id>/<uuid>` |

说明：
- `game_file_tab.ext_info` 导出快照时自动剥离已下线的历史 `conversion_info.origin_info` 字段，不备份也不恢复历史 KRKR 离线原档。
- `tag_tab.created_by_user_id`、`tag_tab.updated_by_user_id`、`game_tag_tab.assigned_by_user_id`、`game_translation_tab.created_by_user_id` 均为纯审计文本列（无外键、无 `JOIN user_tab`）；重建写入空库时统一重写为当前执行恢复的管理员 `user_id`。

### 2.2 明确排除范围
- **12 张私人与运行态表**：`instance_state_tab`、`user_tab`、`user_credential_tab`、`auth_session_tab`、`account_link_tab`、`save_tab`、`recent_game_tab`、`favorite_tab`、`favorite_folder_tab`、`favorite_folder_game_tab`、`play_room_tab`、`scan_progress_tab`。
- **非目标文件**：`managed/saves/**`、历史 KRKR `origins/`、`account-link.key`、`work/`、`cache/`、`providers/`、Redis。

---

## 3. 配置项设计

全部通过 `RETROM_*` 环境变量注入；`RETROM_BACKUP_S3_BUCKET` 为空时备份能力保持关闭，不初始化 S3 客户端也不启动后台同步协程。

| 环境变量 | 必填 | 默认值 | 校验规则与说明 |
| --- | --- | --- | --- |
| `RETROM_BACKUP_S3_BUCKET` | 启用必填 | 空（禁用） | 目标 S3 Bucket 名称 |
| `RETROM_BACKUP_S3_ENDPOINT` | 否 | AWS 默认 | S3 兼容服务 URL（如 Cloudflare R2、MinIO、阿里云 OSS、Backblaze B2） |
| `RETROM_BACKUP_S3_REGION` | 否 | `auto` | Region（R2 常用 `auto`，AWS 填真实区域） |
| `RETROM_BACKUP_S3_ACCESS_KEY_ID` | 启用必填 | — | 访问凭据 ID |
| `RETROM_BACKUP_S3_SECRET_ACCESS_KEY` | 启用必填 | — | 访问凭据密钥 |
| `RETROM_BACKUP_S3_PREFIX` | 否 | `retrom` | 远端对象根前缀（去除首尾 `/`） |
| `RETROM_BACKUP_S3_FORCE_PATH_STYLE` | 否 | `false` | `true` 时使用 Path-Style（MinIO / 自建对象存储常用） |
| `RETROM_BACKUP_ENCRYPTION_KEY` | 启用必填 | — | 32 字节主加密密钥（64 位十六进制或 `base64:<44 chars>`）；**严禁写入数据库或日志** |
| `RETROM_BACKUP_CHUNK_SIZE_MIB` | 否 | `128` | 单块明文上限，合法范围 `16..512`（单位 MiB） |
| `RETROM_BACKUP_SYNC_INTERVAL_SECONDS` | 否 | `300` | 定时巡检周期，合法范围 `30..86400` 秒 |
| `RETROM_BACKUP_CONCURRENCY` | 否 | `2` | 文件/分块传输并发度，合法范围 `1..8` |
| `RETROM_BACKUP_SNAPSHOT_INTERVAL_DAYS` | 否 | `7` | 自动生成快照周期（天）；`0` 表示关闭自动快照，仅支持手动生成；最大 `365` |
| `RETROM_BACKUP_SNAPSHOT_KEEP` | 否 | `10` | S3 保留的最新历史快照份数，合法范围 `1..100` |
| `RETROM_BACKUP_GC_GRACE_DAYS` | 否 | `30` | 本地删除后远端 `blobs/` 额外保留宽限天数，合法范围 `0..365` |

> **启动校验**：只要配置了 `RETROM_BACKUP_S3_BUCKET`，启动时即强校验 `ACCESS_KEY_ID`、`SECRET_ACCESS_KEY`、`ENCRYPTION_KEY` 格式及数值范围，配置不合法直接拒绝启动（fail-fast）；但不因临时网络抖动阻断服务启动（S3 连通性按需探测并在后台页展示）。

---

## 4. S3 存储布局、分块策略与本地流式加密

### 4.1 S3 客户端选型
引入官方 `github.com/aws/aws-sdk-go-v2`（`config`、`credentials`、`service/s3`），在独立的 `internal/remotestore` 基础设施包内收口为极窄接口（仅暴露 `PutObject`、`GetObject`、`HeadObject`、`DeleteObject`、`ListObjects` 5 个方法），便于单元测试与集成测试直接注入内存 fake store。

### 4.2 S3 对象路径布局
```text
<prefix>/
├── blobs/
│   └── <h2>/<random-uuid>/
│       ├── 00000          # 分块 0（小文件仅此 1 个对象）
│       ├── 00001          # 分块 1
│       └── ...
└── snapshots/
    └── <16位零填充unix_ms>-<snapshot-uuid>.retrom-snap
```
- `<h2/>` 取 `<random-uuid>` 前 2 位十六进制字符用于对象前缀打散。
- 远端对象路径与名称**完全不包含**游戏标题、原文件名、扩展名、`storage_key` 或明文哈希。
- 快照文件名左补零毫秒时间戳（如 `0001798464000000-01941234-....retrom-snap`），`ListObjects` 返回的字典序即严格时间序。

### 4.3 分块切分策略
- 按每个对象首次登记时锁定的 `chunk_size_bytes`（默认 `128 MiB`）将本地文件顺序切分为 `ceil(size / chunk_size)` 个分块（0 字节文件固定 `1` 块，明文长度为 `0`）。
- 每个分块作为**独立的普通 S3 Object**（直接 `PutObject`），**不使用**跨进程 S3 Multipart Upload 状态机：
  - 单块传完即持久化一条 `backup_object_chunk_tab` 记录；
  - 进程中断或网络抖动重启后自动跳过已有分块，天然支持**块级断点续传**；
  - 调整 `RETROM_BACKUP_CHUNK_SIZE_MIB` 只影响之后新登记的对象，不影响既有对象的续传与恢复。

### 4.4 本地流式加密协议（`aes256gcm-stream-v1`）
使用 Go 标准库 `crypto/aes`、`crypto/cipher` 与 `crypto/hmac`（零新增密码学依赖）：

1. **主密钥指纹（`key_id`）**：
   - `key_id = hex(HMAC-SHA256(masterKey, "retrom-backup-key-id-v1"))[:16]`（16 位小写十六进制）。
   - 记录在 `backup_object_tab.key_id` 与每个快照文件头中，用于恢复预检时快速识别密钥是否匹配。
2. **信封加密（Envelope Encryption）**：
   - 每个 `storage_key`（及每个快照文件）生成独立随机 32 字节 `DEK`；
   - 使用 `masterKey` + 随机 12 字节 `wrapNonce` 进行 AES-256-GCM 封装（AAD 固定为 `"retrom-backup-dek-v1"`），得到 `wrapped_dek = wrapNonce(12B) || ciphertext(32B) || tag(16B)`（固定 60 字节）。
3. **分块流式分帧格式（`blob` 与 `snapshot` 共用核心流格式）**：
   - **Blob 分块流头（21 字节）**：
     - `Magic`（8 B）：`RTMENC01`
     - `Version`（1 B）：`0x01`
     - `FrameSize`（4 B，Big-Endian `uint32`）：固定 `65536`（64 KiB）
     - `NoncePrefix`（8 B）：每块独立 CSPRNG 随机值
   - **Snapshot 快照文件头（在 Blob 流头之前额外携带 77 字节信封头）**：
     - `SnapMagic`（8 B）：`RTMSNP01`
     - `SnapVersion`（1 B）：`0x01`
     - `KeyID`（8 B 原始字节，对应 16 位 hex）
     - `WrappedDEK`（60 B）
     - 紧随其后为标准 `RTMENC01` 流式加密体（内部为 gzip 压缩的 NDJSON）。
   - **数据帧序列**（第 `frameIdx` 帧，`uint32` 从 `0` 递增）：
     - 帧头：`PlainLen`（4 B，Big-Endian `uint32`，`0 <= PlainLen <= FrameSize`）+ `Flags`（1 B：`0x00` 普通帧，`0x01` 末帧）
     - `Nonce`（12 B）：`NoncePrefix(8B) || BigEndianUint32(frameIdx)`
     - `AAD`（13 B）：`BigEndianUint64(chunkIndex)(8B) || BigEndianUint32(frameIdx)(4B) || Flags(1B)`（快照流 `chunkIndex` 固定为 `0`）
     - 密文体：`AES-256-GCM(DEK, Nonce, plainFrame, AAD)`（长度为 `PlainLen + 16`）
   - **安全性与资源保证**：
     - AAD 绑定 `chunkIndex`、`frameIdx` 与 `isFinal`，杜绝分块调包、帧重排与末尾截断；
     - 上传/下载均通过 `io.Reader` / `io.Writer` 流式管道完成，**无需在本地磁盘落盘密文临时文件**，单路并发内存常驻 `< 1 MiB`；
     - 上传端利用已知的精确密文长度公式预计算 `Content-Length` 传给 S3 `PutObject`（无需先缓冲整个 128 MiB 分块）。

> **密文长度精确公式**（便于 `PutObject` 零缓冲流式传输）：  
> 设明文块长度为 $L$、帧大小 $F = 65536$：
> - 若 $L = 0$：帧数 $k = 1$（1 个空末帧），密文总长 $= 21 + (5 + 16) = 42$ 字节；
> - 若 $L > 0$：帧数 $k = \lceil L / F \rceil$，密文总长 $= 21 + L + k \times (5 + 16)$ 字节。

---

## 5. 数据库 Schema 变更（`migrations/008_backup.sql`）

严格遵守仓库全部数据模型红线（无外键、无 `CHECK`、无 `TRIGGER`、无 `VIEW`、无 partial index、无通用 Job/Event/Lease 表），仅新增 **2 张事实表**，并同步更新 `internal/persistence/schema_policy_integration_test.go` 表白名单与 `docs/data-model.md`：

```sql
CREATE TABLE backup_object_tab (
 storage_key TEXT PRIMARY KEY,
 source_table TEXT NOT NULL,
 owner_id TEXT NOT NULL,
 display_name TEXT NOT NULL,
 plain_size_bytes BIGINT NOT NULL,
 plain_sha256 TEXT NOT NULL,
 chunk_size_bytes BIGINT NOT NULL,
 chunk_count BIGINT NOT NULL,
 uploaded_chunks BIGINT NOT NULL,
 encryption_scheme TEXT NOT NULL,
 key_id TEXT NOT NULL,
 wrapped_dek BYTEA NOT NULL,
 remote_prefix TEXT NOT NULL,
 status TEXT NOT NULL,
 attempt_count BIGINT NOT NULL,
 next_retry_at_ms BIGINT NOT NULL,
 last_error TEXT NOT NULL,
 synced_at_ms BIGINT,
 deleted_at_ms BIGINT,
 created_at_ms BIGINT NOT NULL,
 updated_at_ms BIGINT NOT NULL
);
CREATE INDEX backup_object_status_idx ON backup_object_tab(status, next_retry_at_ms, updated_at_ms, storage_key);
CREATE INDEX backup_object_owner_idx ON backup_object_tab(source_table, owner_id);
CREATE INDEX backup_object_updated_idx ON backup_object_tab(updated_at_ms DESC, storage_key);

CREATE TABLE backup_object_chunk_tab (
 storage_key TEXT NOT NULL,
 chunk_index BIGINT NOT NULL,
 plain_offset BIGINT NOT NULL,
 plain_size_bytes BIGINT NOT NULL,
 plain_sha256 TEXT NOT NULL,
 cipher_size_bytes BIGINT NOT NULL,
 cipher_sha256 TEXT NOT NULL,
 remote_key TEXT NOT NULL,
 remote_etag TEXT NOT NULL,
 created_at_ms BIGINT NOT NULL,
 PRIMARY KEY(storage_key, chunk_index)
);
```

### 字段语义约束
- `status` 枚举：`pending`（待上传）｜`uploading`（上传中）｜`synced`（已完成）｜`failed`（上传失败待退避重试）｜`deleted`（4 张业务表均已不再引用，待宽限期后 GC）。
- 进程重启恢复：重启时若发现遗留 `status='uploading'` 记录，自动允许 Worker 接续扫描并基于 `backup_object_chunk_tab` 续传剩余分块。
- 不建 `backup_snapshot_tab`：历史快照列表直接由 S3 `ListObjects(prefix=".../snapshots/")` 发现（内存短缓存 60s，写快照后主动失效），确保空库重建与常规运行的快照发现完全一致。

---

## 6. 游戏库逻辑快照格式（`.retrom-snap`）

外层采用第 4.4 节定义的 `RTMSNP01` + `RTMENC01` 流式加密，解密后为 **gzip 压缩的 NDJSON（每行一条独立 JSON 对象）**，顺序固定：

### 6.1 行记录定义

1. **首行 `header`**（恰好 1 行）：
   ```json
   {
     "type": "header",
     "formatVersion": 1,
     "snapshotId": "<uuid>",
     "createdAtMs": 1798464000000,
     "keyId": "<16-hex>",
     "libraryFingerprint": "<sha256-hex>",
     "counts": {
       "directories": 12,
       "tags": 45,
       "bios": 18,
       "games": 320,
       "files": 1150,
       "totalBytes": 214748364800
     }
   }
   ```
2. **`directory` 行**（每个目录 1 行）：
   包含 `platform_instance_tab` 全列 + 该目录对应的 `platform_instance_core_tab` 有序列表。
3. **`tag` 行**（每个活跃标签 1 行）：
   包含 `tag_tab` 活跃行全列（`id`, `name`, `nameKey`, `nsfw`, `version`, `createdAtMs`, `updatedAtMs`）。
4. **`bios` 行**（每个活跃 BIOS 1 行）：
   包含 `bios_file_tab` 活跃行全列 + 关联的 `backup` 对象与完整 `chunks` 数组。
5. **`game` 行**（每款 `pending_review` / `published` 游戏 1 行）：
   包含：
   - `game`：`game_tab` 全列（含 `runtimeConfigJson`、排序键等）
   - `tagIds`：该游戏在 `game_tag_tab` 中关联的活跃标签 ID 列表
   - `files`：`game_file_tab` 活跃行列表（`ext_info` 剥离历史 `origin_info`）
   - `media`：`game_media_tab` 活跃行列表
   - `translations`：`game_translation_tab` 活跃行列表（含 `enabled` 标志）
   - `backups`：上述 `files`、`media`、`translations` 所引用全部 `storage_key` 对应的 `backup_object` 元信息（`wrappedDek` base64、`chunkSizeBytes`、`remotePrefix`、`plainSizeBytes`、`plainSha256`、`encryptionScheme`、`keyId`）及完整 `chunks` 数组
6. **`game_members` 行**（可选，紧跟在所属 `game` 行之后，每行最多 1000 条成员）：
   ```json
   {
     "type": "game_members",
     "gameId": "<game-uuid>",
     "gameFileId": "<file-uuid>",
     "members": [
       {"logicalPath": "...", "dataOffset": 64, "sizeBytes": 1234, "sha256": "...", "mediaType": "..."}
     ]
   }
   ```
7. **尾行 `trailer`**（恰好 1 行，防止被截断的快照被误当完整文件）：
   ```json
   {"type": "trailer", "recordCount": 420}
   ```

### 6.2 快照一致性保证
- 生成快照使用单个 `REPEATABLE READ READ ONLY` 数据库事务（符合 `AGENTS.md` 隔离上限）。
- 导出每一条 `bios` / `game` 引用时，在同一事务内查核 `backup_object_tab` 必须满足 `status = 'synced'` 且 `uploaded_chunks = chunk_count` 且 `plain_sha256` 一致；若任意活跃文件尚未同步完成：
  - 自动快照跳过本轮；
  - 手动快照直接返回 `409 Conflict`（提示先完成文件同步）。
- 结论：**每一份上传至 S3 的 `.retrom-snap` 均为自包含、零缺失引用的全量独立个体**。

---

## 7. 核心运行流程设计

### 7.1 后台旁路同步与周期快照 Worker
在 `cmd/retrom/server.go` 中仅当 S3 配置启用时启动单个后台守护协程 `backup.Service.Run(ctx)`：

1. **调度触发**：
   - 定时 ticker：`RETROM_BACKUP_SYNC_INTERVAL_SECONDS`（默认 300s）；
   - 非阻塞即时唤醒：`Notify()` channel（在游戏扫描/上传导入提交、游戏资料/媒体/内容替换/译文变更、BIOS 安装/删除成功后触发，业务主流程零阻塞）；
   - 管理员手动点击「立即同步」。
   - **互斥规则**：运行 Restore 或 Repair 任务期间自动暂停上传与自动快照循环。
2. **阶段一：巡检登记（Reconcile）**：
   - 分页扫描 4 张活跃文件表（每页 500 条），对照 `backup_object_tab`：
     - 缺失的 `storage_key` 批量插入 `status = 'pending'`（生成随机 `remote_prefix` 与 `wrapped_dek`，锁定当前 `chunk_size_bytes`）；
     - 之前被误标 `deleted` 但仍被活跃引用的记录恢复为 `pending` 或 `synced`（按已完成分块判断）。
   - 分页扫描 `backup_object_tab` 中 `status != 'deleted'` 记录，若 `OwnsFile` 在 4 张游戏库表均不再拥有（既非 `active` 也非 `deleted` 宽限中），更新为 `status = 'deleted', deleted_at_ms = now`。
3. **阶段二：分块加密上传（Upload）**：
   - 按 `RETROM_BACKUP_CONCURRENCY` 有界并发拉取 `status IN ('pending', 'uploading', 'failed') AND next_retry_at_ms <= now` 记录；
   - 置为 `uploading`，加载已完成分块集合 `backup_object_chunk_tab`；
   - 打开 `managed/<storage_key>`，若打开时报 `ENOENT` 且数据库已无活跃引用，则直接标记 `deleted` 并跳过；
   - 逐未上传分块流式读、算明文 SHA-256、流式加密算密文 SHA-256、S3 `PutObject`、落盘 `backup_object_chunk_tab` 并更新 `uploaded_chunks`；
   - 内存实时记录活跃传输对象的 `currentChunk`、`uploadedBytes`、`totalBytes`、`bytesPerSecond`；
   - 全部分块完成后，从头验证汇总字节数与业务表一致（单块校验已覆盖全部明文内容，或流式累积验证整文件 `plain_sha256` 匹配），标记 `status = 'synced', synced_at_ms = now, last_error = ''`；
   - 失败时记录 `last_error`、`attempt_count + 1`，按指数退避设置 `next_retry_at_ms`（1m → 2m → 4m → … 上限 1h），标记 `status = 'failed'`。
4. **阶段三：周期自动快照（Auto Snapshot）**：
   - 当 `RETROM_BACKUP_SNAPSHOT_INTERVAL_DAYS > 0` 且当前 `pending == 0 && uploading == 0 && failed == 0`：
     - 拉取 S3 现存最新快照的创建时间戳与 `libraryFingerprint`（首次启动从最新快照解密读取 `header`，之后缓存在内存）；
     - **首次基线**：若 S3 上尚无任何快照且至少有 1 个目录/标签/BIOS/游戏，立即生成第 1 份快照；
     - **周期触发**：若 `now - latestSnapshotCreatedAtMs >= intervalDays * 86400_000` **且** 当前游戏库状态指纹 `!= latestSnapshotFingerprint`，自动生成并上传新快照；
     - 上传完成后，按 `RETROM_BACKUP_SNAPSHOT_KEEP` 删除超出保留数的最旧快照文件。
5. **阶段四：远端过期对象 GC（手动触发，支持 Dry-Run 预检）**：
   - 为避免误伤历史快照，GC 严格按以下 3 步执行：
     1. 列出 S3 `snapshots/` 下**全部现存快照**，逐个流式解密读取其 `backups` 集合，汇总所有被任意保留快照引用的 `remote_prefix` 白名单（若任一快照读取/解密失败，**立刻中止 GC**，宁可不删绝不误删！）；
     2. 查询 `backup_object_tab` 中 `status = 'deleted'` 且 `deleted_at_ms <= now - graceDays * 86400_000` 的记录；
     3. 仅清理**不在白名单内**的对象：先删 S3 对应全部分块对象，全部成功后再删除 `backup_object_chunk_tab` 与 `backup_object_tab` 行。

---

### 7.2 场景 A：空实例一键重建游戏库（Restore）

适用场景：服务器重装 / 换机，启动全新空 PostgreSQL 与空 `data/`，通过 `/setup` 完成首个管理员初始化后进入 `/admin/backup`。

1. **选择来源 & 预检（Preview）**：
   - 来源二选一：选择 S3 列表中的任意 `snapshotId`，或从浏览器上传本地 `.retrom-snap`（流式暂存至 `work/temporary/`，上限 256 MiB）；
   - 解密校验 `RTMSNP01` 头部的 `key_id` 是否与当前 `RETROM_BACKUP_ENCRYPTION_KEY` 匹配（不匹配直接报错拒绝）；
   - 流式读取快照 `header`（与汇总校验），返回：
     - 快照时间、目录/标签/BIOS/游戏/文件数量、总下载字节数；
     - 当前本地磁盘剩余可用空间 vs 所需空间（含单最大文件暂存余量 + 1 GiB 缓冲）预警；
     - 当前库中已存在的同 ID 目录/标签/BIOS/游戏数（提示已存在项将被自动幂等跳过）。
2. **启动后台重建（Start）**：
   - 单实例排他互斥锁（进程内维护活跃恢复任务状态，同时暂停定时上传 Worker）；
   - 参数：`skipMissingAttachments`（bool，默认 `true`——允许跳过缺失/损坏的封面媒体或译文，确保游戏本体能干净入库）。
   - **执行顺序**：
     1. **目录与核心**：逐条检查 `id` 是否存在，不存在则插入；若 `slug` 冲突则记录异常跳过。
     2. **标签**：逐条检查 `id` 是否存在，不存在则插入（`created_by_user_id` / `updated_by_user_id` 写入当前管理员 ID）；若 `name_key` 与现有活跃标签冲突则建立 `snapshotTagId -> existingTagId` 映射以便后续游戏关联复用。
     3. **BIOS**：若同 `id` 或同 `requirement_key` 活跃记录已存在且本地文件完好则跳过；否则从 S3 分块下载流式解密至 `work/temporary/` → 校验每块 SHA-256 及整文件 `size` + `sha256` → 原子 `PublishAtKey` 到 `managed/bios/...` → 短事务写入 `bios_file_tab` + `backup_object_tab(status='synced')` + `backup_object_chunk_tab`。失败记入异常列表继续下一个。
     4. **逐款游戏原子恢复**：
        - 若 `game_tab` 已存在同 `id` 且 `status IN ('pending_review', 'published')` 则视为已完成直接跳过（支持断点续跑）；
        - 先将该游戏全部 `files`、`media`、`translations` 逐个下载解密校验到 `work/temporary/`：
          - 若任一主文件（`files`）下载失败/404/校验不通过：清理该游戏全部临时文件，**不入库**，将该游戏记入 `failedItems`（含具体缺失文件与错误原因），继续下一款游戏；
          - 若某个 `media` 或 `translation` 下载失败/校验不通过：
            - `skipMissingAttachments == true`：丢弃该条附属记录，记录到 `warningItems`，游戏其余完好资源照常入库（保证 DB 零悬空引用！）；
            - `skipMissingAttachments == false`：按整款游戏失败处理，清理临时文件不入库。
        - 该游戏所有待发布文件全部校验通过后：
          - 依次原子 `PublishAtKey` 到 `managed/games/<game-id>/<uuid>`；
          - 在**单个短事务**中写入 `game_tab`、`game_file_tab`、`game_file_member_tab`（分批 1000 行 / `CopyFrom`）、`game_media_tab`、`game_tag_tab`、`game_translation_tab`，以及对应的 `backup_object_tab(status='synced')` + `backup_object_chunk_tab`（确保恢复完成后不会触发重复上传！）；
          - 若事务提交失败，回滚并清理本次刚发布的本地文件。
     5. **收尾**：运行一次 `RefreshTitleOrder` 校准排序键；任务置为 `completed` / `completed_with_issues` / `cancelled`。
3. **柔性收尾与重试**：
   - 前端实时展示按类别分组的 `warningItems` 与 `failedItems`（游戏本体 / BIOS / 媒体 / 译文），管理员可针对失败项点击「重新执行恢复」（利用已入库幂等跳过特性，天然只重跑未成功的游戏与 BIOS）。

---

### 7.3 场景 B：PG 完好但 `managed/` 缺失或损坏修复（Repair）

适用场景：数据库仍在，但磁盘损坏、误删部分或全部 `managed/` 文件。

1. **校验扫描（Verify）**：
   - 扫描 4 张活跃游戏库表（`game_file_tab`、`game_media_tab`、`bios_file_tab`、`game_translation_tab`）对比本地 `managed/`（默认校验存在性与字节大小，可选勾选 `verifySha256` 深度校验）。
   - 返回正常数、缺失/损坏列表，以及每条在 `backup_object_tab` 中是否具备可恢复的 `synced` 分块映射。
2. **批量从 S3 修复（Repair Start）**：
   - 暂停定时备份上传；
   - 对所有具备 `synced` 映射的缺失/损坏文件，复用同一下载流式解密校验引擎拉回 `work/temporary/` → 校验通过后原子 `PublishAtKey` 覆盖修复到 `managed/<storage_key>`；
   - 对 S3 404 / 解密失败 / 导库时未 `synced` 的文件，记录到不可恢复明细（按 `game_file` / `bios` / `media` / `translation` 分类）。
3. **分类柔性处置（Resolve）**：
   管理员审阅不可恢复明细后，可任选：
   - **重试失败项**；
   - **忽略保留**（不动 DB，留待手工处理）；
   - **勾选清理失效 DB 引用**（调用 `POST /api/v1/admin/backup/repair/resolve`）：
     - `game_media_tab` / `game_translation_tab` / `bios_file_tab`：将选中记录标为 `status = 'deleted'`（同步清空 `active_slot` / `enabled_slot`）；
     - `game_file_tab`（游戏本体缺失）：支持对选中所属游戏执行 `withdraw`（退回 `pending_review` 避免前台报错）或 `delete`（标记 `game_tab.status = 'deleted'`）。

---

## 8. 代码架构与分层落点

严格遵守 `.golangci.yml` 的 `depguard` 单向依赖边界与行数阈值（Go 生产文件 `<= 1000` 行，Web 生产文件 `<= 600` 行）：

| 包 / 目录 | 职责 | 依赖规则 |
| --- | --- | --- |
| `migrations/008_backup.sql` | 新增 `backup_object_tab` 与 `backup_object_chunk_tab` | 无 FK / CHECK / partial index |
| `internal/model/backup.go` | 备份配置、对象/分块、快照头、任务进度与异常明细纯结构体及校验 | 纯数据，不依赖 DB/HTTP/Service |
| `internal/format/backupcrypto/` | `key_id` 派生、信封加解密、`RTMENC01` / `RTMSNP01` 流式加密解密器、精确密文长度计算 | 仅依赖标准库与 `model` |
| `internal/remotestore/` | 基于 `aws-sdk-go-v2/service/s3` 的对象存储客户端与内存 fake 实现 | 基础设施层，加入 `depguard.infrastructure` 禁止依赖 `service` |
| `internal/storage/publish.go` | 新增 `PublishAtKey(tempKey, targetKey)`（仅限 `games/`、`bios/`，原子 `rename` + `fsync`） | 基础设施层，复用现有 `os.Root` 安全边界 |
| `internal/persistence/backup_objects.go` & `backup_snapshot.go` | 备份对象/分块分页查询、Reconcile 读写、快照只读流式导出、按游戏原子重建写入与修复清理 | 仅依赖 `pgx` 与 `model` |
| `internal/service/backup/` | 拆分为 `service.go`（CLI 兼容 + 组装）、`worker.go`（巡检/上传/自动快照）、`snapshot.go`（快照导出/下载/GC）、`restore.go`（空库重建）、`repair.go`（本地缺损修复） | 协调 `persistence` / `storage` / `remotestore` / `backupcrypto` |
| `internal/httpapi/backup.go` | `/api/v1/admin/backup/*` HTTP 处理器（统一走 `authorized(..., true)` 管理员鉴权 + CSRF + OpenAPI 校验） | 仅调用 `service/backup` |
| `api/domains/backup.yaml` + `api/openapi.yaml` | 正式 OpenAPI 契约（生成 Go/TS 类型） | 单一契约源 |
| `web/app/admin/backup/page.tsx` & `web/features/backup/` | 管理后台「数据备份」页面（3 个 Tab，遵循既有设计系统与响应式规则） | 调用生成的强类型 API client |

---

## 9. HTTP API 契约总览

全部端点位于 `/api/v1/admin/backup/*`，要求管理员登录 + 同源 Origin + CSRF（GET 请求无需 CSRF）：

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/v1/admin/backup/status` | 返回配置启用状态、脱敏 S3 信息（Bucket/Endpoint/Prefix）、`keyId`、分块大小、自动快照周期、各状态对象汇总（数量/字节）、最新快照信息、以及当前实时传输/恢复/修复任务进度 |
| `GET /api/v1/admin/backup/objects` | 分页查询 `backup_object_tab`（参数：`status`、`sourceTable`、`q`、`limit`、`offset`） |
| `POST /api/v1/admin/backup/sync` | 立即触发一轮巡检与上传（可选 `retryFailed: true` 重置全部失败项退避时间） |
| `GET /api/v1/admin/backup/snapshots` | 列出 S3 `snapshots/` 下全部历史快照（`snapshotId`、`objectKey`、`createdAtMs`、`sizeBytes`） |
| `POST /api/v1/admin/backup/snapshots` | 手动立即生成并上传 1 份全量加密快照（若有未同步文件返回 `409`） |
| `GET /api/v1/admin/backup/snapshots/{snapshotId}/download` | 流式下载指定加密快照文件（`Content-Disposition: attachment`） |
| `POST /api/v1/admin/backup/gc` | 远端过期 `blobs/` 清理（`dryRun: true` 仅返回可释放对象数与字节数；`dryRun: false` 实际执行） |
| `POST /api/v1/admin/backup/restore/preview` | 预检指定 S3 `snapshotId`（JSON 请求）或上传的本地 `.retrom-snap` 文件（`multipart/form-data`，返回临时 `uploadToken`），核对密钥、资产数、已存在跳过数与磁盘空间 |
| `POST /api/v1/admin/backup/restore/start` | 启动后台重建任务（传入 `snapshotId` 或 `uploadToken` + `skipMissingAttachments`），立即返回 `202` |
| `POST /api/v1/admin/backup/repair/verify` | 扫描本地 `managed/` 与 4 张活跃表的完整度（可选 `verifySha256: true`），返回缺失/损坏列表与可修复统计 |
| `POST /api/v1/admin/backup/repair/start` | 启动后台本地文件修复任务，立即返回 `202` |
| `POST /api/v1/admin/backup/repair/resolve` | 对修复后不可恢复的项按操作批量处置（`action: "delete_ref" | "withdraw_game" | "delete_game"`） |
| `POST /api/v1/admin/backup/task/cancel` | 取消当前正在运行的恢复或修复任务 |

---

## 10. 管理后台页面结构（`/admin/backup`）

在 `AppShell` 管理员侧边栏加入「数据备份」入口，未配置 S3 时页面展示清晰的环境变量配置说明（不报错、不瘫痪）；启用后分为 3 个 Tab：

1. **同步状态（默认页）**
   - 顶部摘要卡：S3 目标信息、主密钥指纹 `keyId`、自动快照周期（如 `每 7 天`）与上次快照时间、汇总统计（已同步 / 同步中 / 待同步 / 失败 / 远端待清理的文件数与字节数）。
   - 操作栏：「立即同步」「重试失败项」「立即生成快照」。
   - 实时传输区（有活跃上传时显示）：当前上传文件名称、资源类型、分块进度（如 `14 / 32`）、百分比进度条、实时速度。
   - 同步明细表：支持按状态、类型（游戏文件/媒体/BIOS/译文）、关键词筛选，分页展示文件名、大小、分块进度、状态标签、最近同步时间与失败原因。
2. **快照与重建**
   - 远端快照列表：展示 S3 上全部独立全量快照（时间、大小），每行提供「下载加密备份」「预检并重建」。
   - 本地快照上传区：拖放或选择本地 `.retrom-snap` 执行预检重建。
   - 重建控制台：展示预检报告（密钥匹配、资产数量、磁盘余量）、`允许跳过缺失封面/译文` 开关、实时进度（已完成 X / Y 款游戏 + 当前下载文件进度 + 速率 + 取消按钮），以及按类别折叠的告警/失败明细与一键重试。
3. **本地校验与修复**
   - 本地盘一致性检查入口（快速大小核验 / 深度 SHA-256 核验）。
   - 一键「从 S3 修复缺失文件」与实时进度。
   - 不可恢复项柔性处置面板（分类勾选忽略或清理失效 DB 引用）。
   - 远端过期对象 GC 卡片（先点「预检可释放空间」再二次确认「执行清理」）。

---

## 11. 风险边界与测试验证计划

### 11.1 关键边界保护
- **单实例并发与退出安全**：服务停止（`SIGTERM`）通过 `ctx` 优雅取消上传/恢复/修复，已落盘的 `backup_object_chunk_tab` 与已提交的游戏全部保留，重启后零重复工作。
- **防误删双保险**：远端 GC 必须读通当前 S3 全部保留快照，任一快照不可读即中止；本地删除宽限默认 30 天。
- **单文件超大支持**：分块流式加解密与 `game_members` 分批流式读写，支持单个 64 GiB+ `ZIP_STORE` 项目包与 50,000 成员项目，进程内存占用保持平稳。
- **安全红线**：`RETROM_BACKUP_ENCRYPTION_KEY` 与 S3 `SECRET_ACCESS_KEY` 绝不出现在 API 响应、数据库、快照文件或结构化日志中。

### 11.2 分阶段实施与验证清单
| 阶段 | 交付内容 | 必须覆盖的验证 |
| --- | --- | --- |
| **Phase 1：底层基建** | `migrations/008_backup.sql`、`internal/format/backupcrypto`、`internal/remotestore`、`storage.PublishAtKey`、Schema 白名单更新 | 流式加密/解密边界测试（0 字节、恰好 64 KiB、跨帧、篡改任意字节/调换分块/截断均报校验失败）；真实 PG migration 与 `schema_policy` 集成测试 |
| **Phase 2：同步与快照引擎** | `persistence/backup_*`、`service/backup`（Reconcile / Upload / 断点续传 / 周期快照 / 保守 GC） | 集成测试：断点续传跳过已完成块、全同步后首次基线与 7 天周期触发条件、无变动不重复生成、GC 保护历史快照引用、任一快照损坏时中止 GC |
| **Phase 3：重建与修复引擎** | `service/backup/restore.go` & `repair.go` | 端到端集成测试（真实 PG + 内存 fake S3 + 真实本地 `managed/`）：完整空库重建、断电中断后续跑幂等、缺封面跳过零脏引用、缺游戏本体不入库、PG 完好空盘修复及不可恢复项清理 |
| **Phase 4：API、Web 与联调** | `api/domains/backup.yaml`、`httpapi/backup.go`、`/admin/backup` 前端页面、更新 `docs/data-model.md` / `docs/backup-and-restore.md` / `docs/backend-api-and-operations.md` | `make api-check`、`make backend-check`、`make web-check`、`make integration-test`，以及在 PFB 容器中结合真实 S3/MinIO 实跑完整“导入游戏 → 同步 → 快照 → 空库重建 → 进入游戏运行验证” |
