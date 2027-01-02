# Retrom 混合检索（多字段检索 + AI 语义搜索）与相似游戏推荐设计方案

> **状态**：已实施（PFB: hybrid-semantic-search，已验收）  
> **目标仓库**：`project/retrom`（单 PFB 一次性交付，正式文档同步落盘至 `docs/design/hybrid-semantic-search.md`）  
> **关联文档**：[retrom-product-architecture.md](../retrom-product-architecture.md) · [data-model.md](../data-model.md) · [s3-library-backup.md](s3-library-backup.md) · [project-acceptance.md](../project-acceptance.md)

---

## 1. 背景、线上基线与设计目标

### 1.1 线上数据库实测基线

基于当前线上 `retrom-postgres` 只读统计，Retrom 已进入**超万款精编游戏库**阶段：

| 维度 | 线上实测值 | 对检索设计的影响 |
| --- | --- | --- |
| 已发布游戏 / 启用目录 | **14,730 款** / **127 个目录** | 靠手动翻目录与记忆游戏名已无法有效发现内容 |
| 活跃用户 | **6 人**（总计 34 收藏 / 303 最近游玩） | 查询 QPS 极低，读多写少，非常适合进程内轻量常驻索引 |
| 简体中文简介覆盖率 | **100.0%**（平均 **187.2 字**，中位数 **162 字**，80.8% ≥ 80 字） | 高质量语义语料已就绪，无需额外前置刮削 |
| 结构化元数据完整度 | 类型 **88.4%** / 开发商 **77.3%** / 人数 **76.5%** / 年份 **70.7%** / 发行商 **67.1%** | 已有丰富结构化字段，但目前全部未参与搜索 |
| 共享标签覆盖率 | **95.1%**（46 个标签，平均 **3.03 个/款**） | 大类粒度偏粗（`动作` 4,361 款），需多标签交集与语义细粒度补足 |
| `Hack` 改版占比 | 全库 **2,000 款**（`拳皇` 72%、`合金弹头` 73%、`街头霸王` 63%） | 缺乏相关度排序与排除标签时，原版被大量改版淹没 |
| 全库文本总量 | 标题 + 简介 + 厂商 + 类型合计 **312 万字符**（约 2.5–3.5M tokens） | 走 Cloudflare Workers AI `@cf/baai/bge-m3` 约消耗 3,000–3,800 Neurons，**单日免费额度（10,000 Neurons/天）内即可免费完成全库首次建库** |
| PG 堆表与扩展环境 | `game_tab` 堆大小 **15 MB**；内置 `pg_trgm`，**无 `pgvector`** | 20,000 款验收上限内，纯 Go 内存检索与精确余弦扫描比外置向量库更简、更快 |

### 1.2 现状痛点拆解

当前搜索链路（[games.go](../../internal/persistence/games.go#L86-L102)）仅对标题执行单串 `g.title ILIKE '%' || $n || '%'`：

1. **基础确定性检索过窄**：搜 `Capcom` 仅中 11 款（多字段 812 款）、`Konami` 仅中 1 款（多字段 555 款）、`恶魔城 月下` 中 **0** 款（不支持空格拆词）、`双人` 仅中 8 款（多字段 1,060 款），且不支持繁简互通与拼音首字母。
2. **筛选与排序不足**：仅支持单标签过滤、无法排除标签（如一键隐藏 `Hack`），搜索结果固定按标题字母序排列而非相关度，导致热门系列原版被改版淹没。
3. **跨语言与模糊探索能力缺失**：规范要求将外文原名放入简介而非标题，导致 `Metal Slug` / `Street Fighter` / `Castlevania` 标题命中全为 **0**；同时无法按玩法、题材、氛围或改版特性探索库存，详情页也缺少「相似游戏」推荐入口。

### 1.3 设计目标与架构红线

1. **单 PFB 端到端完整交付**：一次性补齐多字段确定性检索、多标签/排除标签筛选、Opt-in AI 语义混合检索、详情页相似游戏与 `/admin/search` 管理台。
2. **统一 OpenAI 兼容协议，首选适配 Cloudflare Workers AI `@cf/baai/bge-m3`**：通过标准 `POST {baseUrl}/embeddings` 统一对接云端（Cloudflare Workers AI / OpenAI / 硅基流动 / 百炼）与本地自建（Ollama / vLLM），后台切换配置即可平滑迁移，无厂商绑定代码。
3. **零新增部署组件，零 `pgvector` 依赖**：保持标准官方 `postgres:18.3-bookworm` 镜像与 `CGO_ENABLED=0` 静态 Go 构建，完全遵守 [schema_policy_integration_test.go](../../internal/persistence/schema_policy_integration_test.go#L15-L47)（无扩展、无自定义函数/Trigger/View/Partial Index/FK/CHECK）。
4. **召回层与权威数据组装严格分离**：检索/向量引擎只负责推荐有序候选 `game_id`，最终结果组装统一回查 PostgreSQL 执行权威可见性过滤（已发布状态、启用目录、NSFW 开关、收藏/标签实时约束），并配**最多连续 3 轮空页捞取保护**；同时保持事件驱动实时增量更新，确保索引新鲜度。
5. **AI 严格 Opt-in，未配置或故障自动降级**：未配置 Embedding 时全部基础检索与标签相似推荐 100% 离线可用；配置后若上游超时/限流/报错，自动降级为本地多字段词法结果。

---

## 2. 总体架构与数据流

```mermaid
flowchart TB
    subgraph Client["前端 Web / PWA"]
        UI_Lib["游戏库工具栏<br/>渐进式混合搜索：打字即时字面过滤<br/>回车 / 按钮 / 零结果自动接力 AI 混合<br/>多标签 + 排除标签 + 隐藏 Hack"]
        UI_Det["游戏详情页<br/>相似游戏横向 Rail"]
        UI_Adm["管理后台 /admin/search<br/>配置测活 / 索引进度 / 召回对比调试台"]
    end

    subgraph Backend["Retrom Go 后端 (单实例)"]
        HTTP["internal/httpapi<br/>鉴权 / OpenAPI 校验 / 路由"]
        SearchSvc["internal/service/search<br/>编排 / RRF 融合 / 降级 / 权威水合与3轮空页保护"]
        MemIdx["CatalogSnapshot (atomic.Pointer)<br/>已发布游戏归一化文本 + 拼音 + 标签位图<br/>+ 单位化 float32 向量矩阵 (~66 MiB)"]
        Worker["Embedding Worker<br/>全量发布库事件监听 + 增量/全量回填 + 清理"]
        EmbedCli["internal/embedclient<br/>统一 OpenAI 兼容 /embeddings 客户端"]
        Norm["internal/format/searchnorm<br/>NFKC / 繁简 / 拼音 / 模板与摘要"]
    end

    subgraph Infra["基础设施 (零新增容器)"]
        PG["PostgreSQL 18.3<br/>game_tab / tag_tab / app_kv_tab<br/>+ game_embedding_tab (BYTEA)"]
        Redis["Redis 8.2<br/>查询向量短缓存 (TTL 10m)<br/>+ 语义查询作用域限流"]
        ExtAPI["OpenAI 兼容 Embedding 服务<br/>首选 Cloudflare Workers AI @cf/baai/bge-m3<br/>亦支持 Ollama / vLLM / 其他云端 API"]
    end

    UI_Lib --> HTTP
    UI_Det --> HTTP
    UI_Adm --> HTTP
    HTTP --> SearchSvc

    SearchSvc -->|"q==空 常规浏览"| PG
    SearchSvc -->|"1. 候选召回与排序"| MemIdx
    SearchSvc -->|"2. 权威过滤与数据组装 (最多续捞3轮)"| PG
    SearchSvc -->|"查询向量缓存与限流"| Redis
    SearchSvc -->|"缓存未命中"| EmbedCli
    EmbedCli --> ExtAPI

    Worker --> Norm
    Worker --> EmbedCli
    Worker --> PG
    Worker -->|"事件驱动实时刷新快照"| MemIdx
```

### 按场景分流策略

| 场景 | 执行路径 | 说明 |
| --- | --- | --- |
| 普通浏览（`q == ""`） | **现有 PostgreSQL 索引路径** | 扩展 `tagIds`、`excludeTagIds` SQL；保留 `game_list_idx`、字母索引 `GameLetters` 与首页 `random` 发现 |
| 已发布游戏即时词法搜索（`q != ""`，`searchMode=lexical`） | **Go 内存候选排序 → PG 权威过滤组装** | 2–6ms 响应，支持多词、多字段、繁简、拼音与相关度排序，零外部请求 |
| 已发布游戏语义/混合搜索（`q != ""`，`searchMode=hybrid\|semantic`） | **查 Redis 缓存 / 调统一 Embedding API → Go 内存精确余弦 + RRF 候选排序 → PG 权威过滤组装** | 回车/按钮/零结果自动接力触发；异常自动降级 `lexical` |
| 详情页相似游戏（`GET /games/{id}/similar`） | **Go 内存精确余弦（有向量）或标签/厂商相似度（降级）→ PG 权威过滤组装** | 全程本地内存计算（< 5ms），零外部 API 调用 |
| 待审核队列搜索（`/admin/reviews`） | **PostgreSQL 多词多字段 SQL** | 待审数据不进入公共 `CatalogSnapshot` 和 `game_embedding_tab`，严守 T30 边界 |

---

## 3. 核心检索算法与权威组装设计

### 3.1 文本归一化与拼音索引（`internal/format/searchnorm`）

纯 Go、无 CGO、无外部词典文件依赖：

1. **Unicode NFKC + 大小写归一化**：利用现有依赖 `golang.org/x/text/unicode/norm` 将全角字母/数字/标点转为半角、统一小写并折叠连续空白。
2. **常用繁简映射**：内置静态常用繁简映射表（约 3,500 字，~30 KB），实现 `薩爾達` / `惡魔城` / `馬力歐` 与简体互通。
3. **标题拼音与首字母**：内置静态 CJK 常用汉字拼音表（约 6,700 字，支持常见多音字主次读音，~180 KB），仅对 `title` 和 `title_sort_name` 生成无空格全拼与首字母串（如 `合金弹头` → `hejindantou`、`hjdt`）。
4. **多词切分**：查询串归一化后按空白切分，去重并限制最多 **8 个词元**。

### 3.2 多字段加权评分（`lexical` 引擎）

采用 **多词 AND** 语义（所有词元均须在至少一个字段中命中），单个词元取其命中字段的最高基础分：

| 命中字段与方式 | 基础分 | 备注 |
| --- | ---: | --- |
| `title` 完全等于查询串 / 词元 | `100` | 精确命中置顶 |
| `title` 前缀命中 | `65` | 如搜 `合金弹头` 优先匹配系列正作 |
| `title` 子串命中 | `45` | |
| `developer` / `publisher` 精确或整词命中 | `34` | 高于拼音首字母，确保搜 `SNK`/`Capcom` 时厂商正作排在拼音巧合命中之前 |
| `title` 拼音全拼或首字母匹配 | `30` | 仅限纯 ASCII 字母且长度 ≥ 2，避免单字母误报 |
| `title_sort_name` / 共享标签名命中 | `28` | 如 `清版过关`、`AI翻译`、`多人合作` |
| `developer` / `publisher` / `directoryName` 子串命中 | `25` | 覆盖 `GBA`、部分厂商名等 |
| `genre` / `release_year`（4 位年份精确）命中 | `20` | 如 `1995`、`Beat-'Em-Up` |
| `description` 子串命中 | `12` | 覆盖外文原名、剧情、改版 `【主要改动】`；频次加成封顶 `+4` |

- **`Hack` 温和降权**：仅在 `sort=relevance` 且未显式排除 `Hack` 时生效；若游戏带有名为 `Hack`（忽略大小写）的活动标签，且查询词不含改版意图词（`hack`、`改版`、`修改`、`无敌`、`无限`、`简化`、`加强`、`作弊`、`全人物`），词法分乘以 **`0.72`**。
- **确定性平局打破**：`score DESC → isHack ASC → title_sort_key ASC → id ASC`。

### 3.3 Embedding 文档构造、统一协议适配与向量存储

#### 全量已发布游戏向量化（不跳过 NSFW）
- **覆盖范围**：所有 `status = 'published'` 且所属目录启用的游戏（含 553 款 `成人向` 作品）均统一生成向量，不在建库阶段按 NSFW 做差异跳过。
- **文档模板**（空字段整段省略）：
  ```text
  标题：{title}
  平台：{directoryName} ({platformId})
  类型：{genre}
  标签：{tag1}、{tag2}、{tag3}
  开发商：{developer}｜发行商：{publisher}｜年份：{releaseYear}｜人数：{players}
  简介：{description_trimmed}
  ```
- 对 `v1\n` + 上述最终送入模型的文本计算 `SHA-256` 存入 `source_hash`；仅当上述文本字段、目录名或活动标签变化导致最终送模文本改变时才重算（修改运行配置、封面、存档、收藏不触发重算）。

#### 超长 `description` 处理策略（兼顾召回质量、模型上下文与内存边界）

线上实测 14,730 款已发布游戏的 `description` 分布为：**P95 = 465 字、P99 = 821 字、> 1,000 字仅 77 款（0.5%）、> 2,000 字仅 6 款、当前最长 2,302 字**（字段校验上限为 20,000 runes）。抽查最长的 15 条发现，开头 500–1,000 字集中了原名、类型与核心玩法，而末尾多为攻略心得、杂谈甚至引用的其他游戏名（例如《皇家骑士团2》末尾提到《最终幻想12》，《圣龙战记》末尾提到《最后生还者》）。因此**不建议将单款游戏拆分为多条 chunk 向量入库**（会放大噪声且破坏 1:1 简洁结构），而是采用**分层有界裁剪 + 批级自适应保护**：

1. **Embedding 输入裁剪（默认 `maxInputRunes = 1400`，后台可按模型调整）**：
   - **高信号头部永不截断**：标题、平台、类型、标签、厂商/年份/人数完整保留（通常 40–120 runes），剩余预算（默认约 **1,200+ runes**）全部分配给 `description`——覆盖线上 **99.6%+** 游戏一字不丢。
   - **纯通用前 N 字符截断（不假设正文格式）**：不对 `description` 内文做任何特定模板/标题标记假设，超预算时直接取前 N 个字符（优先在末尾小窗口内回退到换行或句末标点 `。！？.!?`，否则直接按 rune 截断），跨语言、无格式耦合，也不强拼末尾杂谈。
2. **批请求与上游上下文超限双防线**：
   - **批总字符预算**：除 `batchSize`（默认 32，上限 100）外，单次 `/embeddings` 请求附加 `batchMaxRunes = 24,000` 软上限，超额即提前拆批，防止多条长文叠加触发网关体长或超时错误。
   - **4xx 上下文超限自适应降级**：若未来切换至小上下文模型（如 512 token 的本地模型）且上游返回上下文超限错误，Worker 自动拆批定位单条并按半折叠截断重试（如 `1400 → 700 → 350 runes`，最多 2 次），同时在 `app_log_tab`（`catalog = "search"`）记录告警提示管理员调小 `maxInputRunes`，杜绝单条超长文案阻塞整个队列。
3. **内存词法索引（`CatalogSnapshot`）边界**：
   - 词法检索对单条归一化 `descNorm` 采用更宽松的 **4,096 runes** 安全上限（当前线上最长 2,302 字 **100% 全文保留**，不丢后半段关键词），同时把未来极端 20,000 字长文在 20,000 款规模下的内存最坏上界锁死在可控区间内。

#### 统一 OpenAI 兼容协议（重点兼容 Cloudflare Workers AI `@cf/baai/bge-m3`）
`internal/embedclient` 使用纯 Go `net/http` 调用标准 OpenAI Embeddings 协议：`POST {trimRight(baseUrl, "/")}/embeddings`。

针对 Cloudflare Workers AI 及主流兼容端（Ollama / vLLM / OpenAI / 硅基流动 / 百炼）的关键兼容细节：
- **Cloudflare Workers AI 接入格式**：
  - `baseUrl`：`https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1`
  - `model`：`@cf/baai/bge-m3`（原生输出 **1,024 维**，多语言包含中/日/英混合强召回）
  - `Authorization: Bearer {apiKey}`
- **`dimensions` 参数按需透传（`omitempty`）**：当配置 `dimensions == 0`（默认推荐，适配 `bge-m3` 等固定维度模型）时，请求 JSON **不发送 `dimensions` 字段**，防止部分兼容端因不识别或不支持 MRL 维度裁切而报错；响应后自动校验同批次所有向量维度一致，并在测活阶段自动回显探测到的实际维度（如 `1024`）。
- **批次上限约束**：`batchSize` 允许范围 `1..100`（默认 `32`），契合 Cloudflare Workers AI `bge-m3` 单请求最多 100 条输入及网关 body 体积约束。
- **顺序与数值安全**：严格按响应 `data[i].index` 归位，校验 `len(data) == len(inputs)` 且不包含 `NaN`/`Inf`。

#### 向量量化存储与内存矩阵
- 从上游获取 `[]float32` 后执行 **L2 单位归一化**（$\|\mathbf{v}\|_2 = 1$），以 **IEEE-754 `float16` 小端序** 存入 `game_embedding_tab.vector`（`BYTEA`，1,024 维 = 2,048 字节/游戏）。
- 启动时加载至 `CatalogSnapshot` 连续平铺 `[]float32` 矩阵；余弦相似度等价于纯点积 $\operatorname{sim}(\mathbf{q}, \mathbf{d}_i) = \sum_{k=0}^{D-1} q_k \cdot d_{i,k}$。
- 相比 `pgvector` HNSW：无需换官方 PG 镜像、零扩展红线冲突、过滤越窄算得越快、100% 精确召回无 HNSW post-filter 召回坍塌。

### 3.4 混合检索融合（Hybrid RRF）

1. **内存粗筛 + 双路召回**：
   - 在 `CatalogSnapshot` 中按当前请求的目录、平台、多标签、排除标签、NSFW、收藏/收藏夹条件预筛出候选集合 $C$（内存预筛保证绝大多数召回直接有效，减少下游无谓回捞）。
   - **词法路**：对 $C$ 执行多字段评分，取 Top $K_L = 200$，得排名 $r_L(g)$。
   - **语义路**：获取归一化查询向量 $\mathbf{q}$（优先查 Redis 缓存），对 $C$ 计算点积，先按绝对下限 $\operatorname{sim}(\mathbf{q}, \mathbf{d}_g) \ge \tau_{\min}$（默认 `0.38`，兼顾中文自然语言与跨语言/区域译名召回）取 Top $K_S = 200$，再按相对 Top-1 截断 $\text{effectiveFloor} = \max(\tau_{\min},\ \text{top1Sim} - 0.12)$ 剪除尾部低分噪声，得排名 $r_S(g)$。
2. **词法加权 RRF 融合**：
   $$S_{\text{hybrid}}(g) = \frac{1.5}{60 + r_L(g)} + \frac{1.0}{60 + r_S(g)}$$
   - 词法权重 `1.5` 高于语义权重 `1.0`，并在 RRF 分数打平时优先保留词法命中条目，避免拼音首字母等短查询被弱语义噪声抢占前排，同时保留双路叠加增益；
   - 若某**非改版**游戏（或改版意图查询下任意游戏）的 `title` 精确等于归一化查询串，附加精确锚定分确保其稳居首位（非改版意图查询时不对 `Hack` 条目加精确标题锚定分）；
   - 对非改版意图查询的 `Hack` 游戏施加温和降权（`×0.85`）；
   - 输出有序候选 `candidateIDs` 交由第 3.5 节权威组装层处理。
3. **超时与自动降级**：
   - 在线调 Embedding API 默认超时 **3,000 ms**，受 Redis 作用域限流保护（默认 30 次/分钟/用户，命中缓存不计配额）。
   - 上游超时/429/5xx 或模型未就绪时自动回落 `lexical`，响应 `searchMeta` 标明 `effectiveMode: "lexical", degraded: true`。

### 3.5 两段式权威过滤组装与「连续 3 轮空页保护」

遵循**“召回引擎只推荐 ID，PostgreSQL 是唯一权威事实源”**原则：

1. **有序候选切片与权威水合**：
   - 召回层返回按相关性排好序的候选 ID 列表 `candidateIDs`。
   - 从目标起始游标按批（每批窗口大小 `window = max(limit, 32)`）向 PostgreSQL 发起权威组装查询：
     ```sql
     SELECT g.id, <gameJSON>
     FROM game_tab g
     JOIN platform_instance_tab d ON d.id = g.platform_instance_id
     WHERE g.id = ANY($2)
       AND g.status = 'published'
       AND d.enabled
       <authoritative NSFW / directory / platform / tagIds / excludeTagIds / favorite / folder predicates>
     ```
   - 返回行严格按传入 `candidateIDs` 切片顺序重排。
   - 即使在极短时间窗口内某游戏刚被撤回审核、软删除、禁用目录或刚被补标 `成人向` 而内存快照尚未切换，**PG 权威层也会将其安全拦截**，杜绝越权与脏数据透出。
2. **连续空页回捞与硬边界保护**：
   - 若本轮权威过滤后结果不足 `limit`（例如部分候选在并发中被删除或因 NSFW 开关被剔除）且 `candidateIDs` 仍有后续候选，则继续向后切片捞取下一批补齐；
   - 维护计数器 `consecutiveEmptyRounds`：若某轮 PG 过滤后返回 **0 条**有效游戏，计数 `+1`；一旦捞到 ≥ 1 条有效游戏则清零；
   - **当 `consecutiveEmptyRounds == 3` 时立即中止后续捞取**，直接返回当前已拼装结果（若全为空则返回空列表），杜绝极端偏移/全过滤场景下无限扫描或放大 DB 查询。
   - 同时为单次分页请求设置总水合轮次硬上限（如最多 5 轮），确保延迟有界。
3. **不放松实时更新**：
   - 两段式权威过滤是安全底线，**不替代实时索引维护**；游戏发布/编辑/撤回/删除、标签变更与目录启停仍实时触发 `CatalogSnapshot` 增量刷新与 `Embedding Worker` 异步同步/清理。

### 3.6 详情页「相似游戏」推荐

- **语义模式（有有效向量时）**：直接读取目标游戏在 `CatalogSnapshot` 中的单位向量，对全库可见候选做精确点积（1–3ms，零外部请求），按系列主干规范化前缀（自动剥离括号后缀、冒号/破折号副标题、CJK 词干后的空格副标题/数字序号/英文版本后缀，如 `恶魔城 苍月的十字架` → `恶魔城`、`合金弹头3加强版` → `合金弹头`）做多样性限额（同一系列主干最多取 2 款，避免同作移植或改版霸屏），再经第 3.5 节 PG 权威组装返回 Top `limit`（默认 12）。
- **元数据降级模式（未配置 AI 或该游戏尚未建好向量时）**：基于 IDF 加权共享标签 Jaccard + 同开发商（`+0.15`）+ 同类型（`+0.10`）+ 同平台（`+0.05`）召回候选，经同一 PG 权威组装返回。

---

## 4. 数据库 Schema 与 `app_kv_tab` 配置设计

### 4.1 数据库迁移（`migrations/012_search_embeddings.sql`）

仅新增 **1 张 `_tab` 事实表**，完全符合 `schema_policy_integration_test.go`：

```sql
CREATE TABLE game_embedding_tab (
 game_id TEXT PRIMARY KEY,
 model TEXT NOT NULL,
 dimensions INTEGER NOT NULL,
 encoding TEXT NOT NULL,
 source_hash TEXT NOT NULL,
 vector BYTEA NOT NULL,
 status TEXT NOT NULL,
 attempt_count BIGINT NOT NULL,
 next_retry_at_ms BIGINT NOT NULL,
 last_error TEXT NOT NULL,
 created_at_ms BIGINT NOT NULL,
 updated_at_ms BIGINT NOT NULL
);
CREATE INDEX game_embedding_status_idx ON game_embedding_tab(status, next_retry_at_ms, updated_at_ms, game_id);
CREATE INDEX game_embedding_model_idx ON game_embedding_tab(model, dimensions, status);
```

- `encoding`：固定 `"f16le"`（`octet_length(vector) == dimensions * 2`）。
- `status`：`"ready"`｜`"failed"`（待建库条目无需预插占位行，由 Worker 通过 `game_tab LEFT JOIN game_embedding_tab` 发现缺失或 `source_hash`/`model`/`dimensions` 不匹配行）。
- 同步更新 [schema_policy_integration_test.go](../../internal/persistence/schema_policy_integration_test.go) 表白名单与 [data-model.md](../data-model.md)。
- **明确不纳入 S3 `.retrom-snap` 快照**：属于可再生派生索引，空库从 S3 恢复后由 Worker 自动分批补齐。

### 4.2 `app_kv_tab` 强类型配置

沿用 [kv.go](../../internal/model/kv.go) 的 `KVSpec[T]` 泛型结构体编解码（不纳入 S3 备份）：

| `kv_key` | Go 结构体 | 字段说明 |
| --- | --- | --- |
| `search.embedding_config` | `model.EmbeddingProviderConfig` | `enabled`、`baseUrl`、`apiKey`（响应脱敏）、`model`、`dimensions`（`0` 表示跟随模型原生输出，如 `bge-m3` 的 `1024`，亦可填 `128..3072`）、`maxInputRunes`（`200..6000`，默认 `1400`）、`batchSize`（`1..100`，默认 `32`）、`concurrency`（`1..4`，默认 `2`）、`queryTimeoutMs`（`500..15000`，默认 `3000`）、`minSimilarity`（`0.1..0.9`，默认 `0.38`） |
| `search.embedding_control` | `model.EmbeddingControlConfig` | `indexingEnabled`（后台自动增量/全量构建开关）、`pausedAtMs`、`generation`（强制全量重建代际号） |

---

## 5. 后端模块划分与生命周期

| 目录/包 | 职责 | 约束 |
| --- | --- | --- |
| `internal/format/searchnorm` | NFKC、繁简映射、标题拼音/首字母、多词分词、Embedding 文本模板与 `source_hash` | 纯函数，零 IO/DB 依赖 |
| `internal/embedclient` | 统一 OpenAI 兼容 `POST /embeddings` 客户端（兼容 CF `bge-m3` / Ollama / OpenAI）、重试与校验 | 仅用标准库 `net/http` |
| `internal/model/search.go` | 配置、控制状态、`SearchMeta`、`SimilarGames`、调试响应等结构体与纯验证 | 零业务/IO 依赖 |
| `internal/persistence/embeddings.go` | `game_embedding_tab` 批量 upsert、查询缺口/过期批次、清理非 published 孤立行、加载发布库索引投影 | 仅 SQL 与短事务 |
| `internal/persistence/games.go` | 扩展 `tagIds`、`excludeTagIds`、待审多词多字段 SQL、`GamesByIDsFiltered` 权威组装方法 | 不破坏现有浏览索引 |
| `internal/service/search` | `CatalogSnapshot`（`atomic.Pointer` 无锁读）、词法/混合/相似推荐编排、3 轮空页保护、Redis 查询向量缓存与限流、后台 `Worker` | 不反向依赖 `httpapi` |
| `internal/httpapi/search.go` | 公开能力接口、相似游戏接口、管理员配置/测活/索引控制/对比调试台接口 | 仅认证、校验与响应 |

### 实时联动与 Worker 生命周期
- **启动加载（`cmd/retrom/server.go`）**：完成 DB 迁移与 `RefreshTitleOrder` 后，一次性分页加载已发布游戏与匹配向量构建初始 `CatalogSnapshot`（14,730 款约 300–600ms）。
- **变更实时触达**：`library.Service`（`Approve`/`Withdraw`/`Update`/`Delete`）、`tags.Service`（`Update`/`Delete`）、`directory.Service`（`Update`）、`backup.Manager`（恢复完成）均触发 `search.Manager.Notify(gameIDs...)`：
  - 单游戏变更即时做写时复制（Copy-on-Write）更新内存快照并唤醒 Worker 增量更新/清理向量；
  - 标签/目录全局变更触发内存快照异步刷新，Worker 顺带更新受影响游戏的 `source_hash` 与向量。
- **查询向量缓存（Redis）**：`search:qvec:<model>:<dim>:<sha256(normQuery)>`，存 `float16` 字节，TTL **10 分钟**；同一查询词翻页、切目录、切标签、开关隐藏 Hack 全程命中缓存，不重复调 CF API。

---

## 6. HTTP / OpenAPI 契约设计

在 `api/domains/library.yaml` 扩展检索参数，新增 `api/domains/search.yaml`，经 `oapi-codegen` 与前端 `schema.d.ts` 生成全链路强类型契约。

### 6.1 公共读取接口

1. **游戏列表接口扩展**（`GET /api/v1/games`、`/games/letters`、`/favorites`、`/favorites/letters`、`/admin/games`、`/admin/reviews`）：
   - 新增可选 Query 参数：
     - `tagIds`：最多 5 个活动标签 UUID（交集 AND；与既有 `tagId` 自动合并去重，向后兼容）
     - `excludeTagIds`：最多 5 个活动标签 UUID（排除 NOT）
     - `searchMode`：`lexical`（默认）｜`hybrid`｜`semantic`（仅公开游戏库与收藏支持 `hybrid`/`semantic`）
     - `sort`：新增 `relevance`（有 `q` 且未显式指定 `sort` 时默认按 `relevance`）
   - `GamePage` 新增可选 `searchMeta`：`{ requestedMode, effectiveMode, degraded, tookMs }`。
2. **`GET /api/v1/search/capabilities`**（已登录用户可读）：
   - 返回：`{ semanticAvailable: bool, indexedCount: int, totalPublished: int }`（不泄露模型名、URL 或密钥）。
3. **`GET /api/v1/games/{gameId}/similar?limit=12&excludeHack=true`**：
   - 遵循当前用户 `AllowNSFW` 与目标游戏发布态边界；返回 `{ source: "semantic" | "metadata", items: Game[] }`。

### 6.2 管理端接口（全部 `admin: true`）

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/v1/admin/search/status` | 返回脱敏配置、控制状态、索引统计（`totalPublished`/`ready`/`stale`/`pending`/`failed`）、实测维度与内存占用；后台向量构建失败、上下文裁剪告警与 Worker 异常统一持久化至系统日志 `app_log_tab`（`catalog = "search"`），由 `/admin/logs?catalog=search` 集中排查 |
| `POST /api/v1/admin/search/embedding/test` | 发一条中文探针文本测试 `/embeddings` 连通性、返回实测维度与延迟；已配置且 `baseUrl` 一致时，空 `apiKey` 自动复用已保存密钥 |
| `PUT /api/v1/admin/search/embedding/config` | 校验并保存配置（空 `apiKey` 保留既有密钥）。未配置时可自由设置全部字段；**已配置后仅允许修改运行参数**（`enabled`、`baseUrl`、`apiKey`、`batchSize`、`concurrency`、`queryTimeoutMs`、`minSimilarity`），不触发全量重建。若尝试修改 `model`、`dimensions` 或 `maxInputRunes`，返回 `409 Conflict`（`EMBEDDING_CONFIG_IMMUTABLE`），要求先执行 `DELETE` 后重新配置 |
| `DELETE /api/v1/admin/search/embedding/config` | 清空配置并重置为未配置态（`configured: false`、`semanticAvailable: false`），释放内存向量并允许后续 `PUT` 自由重新配置（保留 `game_embedding_tab` 行避免误删） |
| `PATCH /api/v1/admin/search/embedding/control` | 开启/暂停后台向量同步 |
| `POST /api/v1/admin/search/embedding/reindex` | 触发增量补齐（`force: false`）或强制全量重建（`force: true`） |
| `POST /api/v1/admin/search/embedding/purge` | 清空 `game_embedding_tab` 并释放内存向量矩阵 |
| `POST /api/v1/admin/search/debug` | 召回对比调试台：输入测试语与过滤条件，并排返回 `lexical` / `semantic` / `hybrid` Top-10 及得分明细 |

---

## 7. 前端 UI 与交互设计（推荐：渐进式混合搜索）

### 7.1 搜索框交互推荐方案：零开关“渐进式混合搜索”

相较于让用户手动切换「精准 / AI 语义」开关（容易忘切、增加移动端工具栏拥挤度），或每次 220ms 打字都调外部 API（导致中文输入法拼词时结果跳动），推荐采用**渐进式混合搜索**：

1. **打字阶段（220ms 防抖，零网络成本）**：
   - 始终立即执行本地多字段词法检索（`searchMode=lexical`，2–6ms 响应）。
   - 搜已知标题/拼音/厂商（如 `合金弹头`、`hjdt`、`Capcom`、`恶魔城 月下`）打字即秒出，结果稳定不抖动。
2. **语义增强的两种自然触发方式**（仅当 `semanticAvailable === true` 时生效）：
   - **触发 A — 显式回车 / 点击搜索触发**：用户在输入框按 `Enter`（含手机键盘 `搜索` 键）或点击输入框右侧的 ✨ 语义搜索图标按钮，发起 `searchMode=hybrid` 请求（词法 + `bge-m3` RRF 融合）。
   - **触发 B — 零结果自动接力（Auto-Fallback）**：若用户输入长度 ≥ 2 字符且停顿 600ms 后，本地词法命中为 **0 条**（例如输了 `Metal Slug`、`催泪雪城短篇`、`类似俄罗斯方块的古代消除`），前端自动无缝接力一次 `searchMode=hybrid`，把语义匹配结果直接呈现出来，无需用户记忆任何操作开关。
3. **清晰可控的结果反馈**：
   - 当结果处于语义混合态时，工具栏下方 chips 区展示一个轻量可切换标签：`✨ 已启用 AI 语义扩展（点击切回仅关键词）`；
   - 若因网络超时自动降级（`searchMeta.degraded === true`），显示轻量提示条：“语义服务暂不可用，当前展示多字段关键词结果”。
4. **URL 状态可分享**：`searchMode=hybrid` 同步至 URL Query，复制链接或后退返回详情页时保持原搜索模式与滚动位置恢复。

### 7.2 筛选与排序升级

- **多标签 + 排除标签**：筛选栏与移动端筛选抽屉支持多选标签（AND）与排除标签（NOT），并在 `LibraryActiveChips` 展示已选/已排除 chip 可一键移除。
- **快捷“隐藏 Hack”开关**：动态匹配线上名称为 `Hack` 的活动标签写入 `excludeTagIds`，一步清理热门系列 70% 的改版噪音。
- **相关度排序与字母索引联动**：输入 `q` 时默认切换 `sort=relevance` 并隐藏 A–Z 字母索引条；清空 `q` 或切回 `sort=title` 时自动恢复字母索引。

### 7.3 详情页「相似游戏」与后台 `/admin/search`（语义检索）

- **详情页**：在 `DetailOverview` 与 `DetailSaves` 之后异步渲染 `<DetailSimilarGames />`（桌面 5:7 横向封面 Rail、手机两列网格，附「隐藏/包含改版」切换，仅用户详情页展示）。
- **管理后台「语义检索」（`/admin/search`）**：沿用 `/admin/backup` 的双标签页 + 弹窗配置交互模式：
  - **标签页 1「接口配置」**：
    - 未配置时展示未配置状态摘要卡与「配置接口」主按钮，打开配置弹窗自由填写全部字段（含 Cloudflare Workers AI `@cf/baai/bge-m3` / Ollama / OpenAI 快速预设与「测试连接」）；
    - 已配置时展示只读配置摘要卡片及「修改配置」「删除配置（二次确认）」操作；进入「修改配置」弹窗后仅允许编辑不触发全量向量失效的运行参数（`enabled`、`baseUrl`、`apiKey` 留空沿用、`batchSize`、`concurrency`、`queryTimeoutMs`、`minSimilarity` 及测活），`model`、`dimensions`、`maxInputRunes` 置为只读禁用并提示如需调整须先删除配置后重新配置（服务端同步强制校验，越权修改返回 `409 EMBEDDING_CONFIG_IMMUTABLE`）。
  - **标签页 2「数据管理」**：
    - 页头复用 `CatalogLogAlert`（`catalog = "search"`），与 `/admin/backup` 一致：近 1 小时存在语义检索异常日志时在页头展示轻量提醒入口直达 `/admin/logs?catalog=search`；
    - 未配置接口时展示空态引导卡与「前往接口配置」跳转按钮；
    - 已配置接口时展示「向量同步状态」（覆盖进度条、计数、内存统计、页头合并操作按钮含开启/暂停同步与增量补齐/全量重建/清空向量菜单；当 `stats.failedCount > 0` 时展示紧凑错误提示横幅并引导前往 `/admin/logs?catalog=search` 排查，无失败时不额外占位）及「召回测试」（并排对比 `Lexical` / `Semantic` / `Hybrid` Top-10 与余弦分，辅助实测微调 `minSimilarity`）。

---

## 8. 容量、性能与费用预算（CF `bge-m3` 实测测算）

| 指标 | 当前线上（14,730 款） | 验收上限（20,000 款） | 备注 |
| --- | --- | --- | --- |
| 词法 + 拼音 + 元数据内存 | ~9 MiB | ~12 MiB | 仅收录已发布游戏 |
| `bge-m3` 1024 维向量内存（`float32`） | **57.5 MiB** | **78.1 MiB** | 进程总增内存约 66–90 MiB |
| PG `game_embedding_tab` 体积（`float16`） | **~31 MiB** | **~42 MiB** | 相对 569 MB 总库增量 < 6% |
| 即时词法搜索延迟（P95） | **2–6 ms** | **3–8 ms** | 内存评分 + 单次 PG 主键水合 |
| 内存余弦点积延迟（全库无过滤） | **1–2 ms** | **2–3 ms** | 前置过滤越窄越快 |
| 详情页相似游戏总延迟（P95） | **< 5 ms** | **< 8 ms** | 全程本地内存，零外部调用 |
| 首次全量建库请求量（32 条/批） | 461 批（2 并发约 2–4 分钟） | 625 批（约 3–5 分钟） | 断点续建，支持暂停 |
| **Cloudflare `bge-m3` 首次建库成本** | **~3,000–3,800 Neurons（免费额度内 ¥0）** | **~4,500–5,200 Neurons（免费额度内 ¥0）** | CF 免费额度 10,000 Neurons/天，超出按 \$0.011 / 1,000 Neurons |
| 日常在线查询消耗（6 人） | < 30 Neurons / 天 | — | 叠加 Redis 10 分钟查询向量缓存 |

---

## 9. 单 PFB 实施顺序与验收清单

建议创建命名 PFB（例如 `hybrid-semantic-search`），按以下增量提交顺序推进，每个提交独立验证：

1. **Commit 1（基础检索核心与词法归一化）**：`internal/format/searchnorm` + 繁简/拼音/模板/多词全套单测。
2. **Commit 2（Schema、KV 与 Embedding 客户端）**：`migrations/012_search_embeddings.sql`、`schema_policy_integration_test.go`、`docs/data-model.md`、`internal/model/search.go`、`internal/model/kv.go`、`internal/embedclient`（含 CF/OpenAI 格式与异常单测）。
3. **Commit 3（持久化层扩展）**：`internal/persistence/embeddings.go`、`games.go`（多标签、排除标签、待审多词多字段 SQL、`GamesByIDsFiltered` 权威过滤组装）及 PG 集成测试。
4. **Commit 4（统一检索服务与 Worker）**：`internal/service/search`（`CatalogSnapshot`、词法/Hybrid RRF/相似推荐、连续 3 轮空页保护、Redis 查询缓存与限流、后台 Worker、事件联动接入 `cmd/retrom/server.go`）及 20,000 规模基准测试。
5. **Commit 5（OpenAPI 契约与 HTTP 路由）**：`api/domains/library.yaml`、`api/domains/search.yaml`、生成产物、`internal/httpapi/search.go` 及鉴权/T30/NSFW/降级集成测试。
6. **Commit 6（前端游戏库、详情页与 `/admin/search`）**：工具栏渐进式混合搜索、多标签与隐藏 Hack、详情页相似游戏、`/admin/search` 配置与对比调试台、Vitest 单测与 Playwright 桌面/移动 E2E 验收。
7. **Commit 7（文档与全量门禁收口）**：`docs/design/hybrid-semantic-search.md`、`docs/README.md`、`make migration-check`、Go/Web 全量 lint 与测试验收。
