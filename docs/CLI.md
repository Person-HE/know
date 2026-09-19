# Know CLI 参考（kb）

面向**外部程序与 AI** 的完整命令面说明。CLI 是与桌面 UI 并列的第二表现层：零业务逻辑，全部经本地 HTTP 调用既有 Controller。

## 前置条件

| 项 | 说明 |
|----|------|
| 服务 | 桌面端或 `npm start` 的本地 Express 服务必须已启动 |
| 令牌 | `%APPDATA%/KnowledgeBase/.token`（两行：`port` / `token`），服务启动时写入 |
| 数据目录 | `%DATA%` = `KB_DATA_DIR` 或 `%APPDATA%/KnowledgeBase` |
| API 版本 | `v1`（CLI 与服务端握手校验） |
| 鉴权头 | `X-KB-Local-Token: <token>`（CLI 自动注入） |

未启动服务时退出码为 **3**。

## 机器可读目录（AI 入口）

```bash
kb commands --json
```

返回完整命令树：`id` / `path` / `aliases` / `group` / `summary` / `description` / `positionals` / `flags` / `http` / `examples`，以及全局 `exitCodes`。

单条命令详细帮助：

```bash
kb help
kb help doc list
kb help ask
kb <command> --help
```

## 退出码

| 码 | 含义 |
|----|------|
| 0 | 成功 |
| 1 | 通用失败 |
| 2 | 参数错误（缺参、枚举非法、资源未找到等） |
| 3 | 本地服务未启动 / 令牌缺失 |
| 4 | CLI 与服务端 API 版本不兼容 |
| 5 | 权限被拒（只读库写操作、鉴权失败） |
| 6 | 超时（AI 任务等） |

## 输出约定

- **外部程序/AI 请始终加 `--json`**，stdout 为服务端业务 `data` 字段的 JSON（非整包络）。
- 人类可读模式为 TSV 或简短键值行。
- 错误信息写 stderr，格式：`kb: [业务码] 提示`。

## 全局参数

多数命令支持：

| 参数 | 说明 |
|------|------|
| `--json` | 输出完整 JSON |
| `--kb-name <库名>` | 按名称定位知识库 |
| `--kb-id <id>` | 按 id 定位知识库 |
| `--help` / `-h` | 当前命令帮助 |

---

## 1. system — 系统

### `kb system health`（别名 `kb health` / `kb doctor`）

本地服务健康检查。

- **HTTP**: `GET /internal/health`
- **参数**: `--json`
- **输出字段**: `status` `apiVersion` `appVersion` `db` `vectorDb` `diskFreeBytes` `diskWarning` `runningTasks` `queuedTasks` `uptimeSeconds` `checkedAt`

```bash
kb system health --json
```

### `kb system disk`

磁盘剩余空间与预警。

- **HTTP**: `GET /api/v1/system/disk`

### `kb system ollama`

Ollama 嵌入模型状态（`running` / `noModel` / `notRunning`）。

- **HTTP**: `GET /internal/ollama-status`

### `kb system settings get`

读取应用设置（敏感项脱敏）。

- **HTTP**: `GET /api/v1/system/settings`
- **参数**: `--key <配置项>` 可选过滤

### `kb system settings set`

写入设置。

- **HTTP**: `PUT /api/v1/system/settings`
- **参数**:
  - `--key <key>` + `--value <value>`（成对）
  - `--item key=value`（可重复，适合批量）

**合法 key 白名单与类型**：

| key | 类型 | 说明 / 约束 |
|-----|------|-------------|
| `ai.provider` | string | 仅 `openai-compat` |
| `ai.embeddingProvider` | string | `local` \| `api` |
| `ai.baseUrl` | string | `http(s)://...` |
| `ai.apiKey` | string | 敏感，AES-GCM 加密，不可回读明文 |
| `ai.chatModel` | string | 对话模型名 |
| `ai.embeddingModel` | string | 向量模型名 |
| `ai.embeddingBaseUrl` | string | 独立向量服务地址 |
| `ai.timeoutMs` | number | 1000–600000，默认 180000 |
| `app.maxConcurrentTasks` | number | 1–2，默认 2 |
| `app.diskWarnThresholdBytes` | number | 100MB–10GB，默认 500MB |
| `app.logLevel` | string | `debug`\|`info`\|`warn`\|`error` |
| `profile.onboardingRounds` | number | 1–10，默认 5 |

```bash
kb system settings set --key ai.chatModel --value qwen2.5:7b
kb system settings set --item ai.baseUrl=http://127.0.0.1:11434/v1 --item ai.timeoutMs=180000 --json
```

### `kb system settings delete`

删除配置项（服务端传 `null`，幂等）。

- **参数**: `--key <key>`（可重复）

---

## 2. kb — 知识库

| 命令 | HTTP | 说明 |
|------|------|------|
| `kb kb create <名称> [--desc <描述>]` | `POST /knowledge-bases` | 创建；目录 `%DATA%/<名称>`；名称≤100，描述≤200 |
| `kb kb list`（别名 `kb ls`） | `GET /knowledge-bases` | 列表：kbId/name/readonly/docCount/size |
| `kb kb get --kb-name X` | `GET /knowledge-bases/:kbId` | 详情 |
| `kb kb update --kb-name X [--name NEW] [--desc D]` | `PUT /knowledge-bases/:kbId` | 至少一项 |
| `kb kb remove --kb-name X --yes` | `DELETE /knowledge-bases/:kbId` | 删除；无 `--yes` 只预览不执行 |
| `kb kb readonly --kb-name X --on\|--off` | `PUT .../readonly` | 只读库拒绝导入/AI 写等 |

```bash
kb kb create 论文库 --desc "LLM papers" --json
kb kb readonly --kb-name 论文库 --on
```

> 兼容：`kb ls --kb-name X` 会路由到文档列表；`kb ls` 列知识库。

---

## 3. doc — 文档

### `kb doc list`

- **HTTP**: `GET /api/v1/knowledge-bases/:kbId/documents`
- **参数**:

| 参数 | 类型 | 默认 | 说明 |
|------|------|------|------|
| `--kb-name` / `--kb-id` | string | 必填其一 | 知识库 |
| `--page` | number | 1 | 页码 |
| `--page-size` | number | 20 | 1–200 |
| `--sort` | enum | `filename` | `filename`\|`changed`\|`created` |
| `--dir` | string | - | 目录前缀 |
| `--ext` | 列表 | - | 扩展名（无点小写），逗号或重复 |
| `--title` | string | - | 标题/文件名模糊 |
| `--status` | 列表 | - | `pending`\|`parsing`\|`indexed`\|`failed` |
| `--changed-from` / `--changed-until` | date | - | `YYYY-MM-DD` |
| `--created-from` / `--created-until` | date | - | `YYYY-MM-DD` |
| `--tag` | string | - | 标签 |
| `--resolved` | boolean | false | 返回 title/summary/keywords/tags |

```bash
kb doc list --kb-name 论文库 --ext md,pdf --status indexed --resolved --json
```

### 其它文档命令

| 命令 | HTTP | 关键参数 |
|------|------|----------|
| `kb doc tree` | `GET .../tree` | `--files` `--depth N`；别名 `kb tree` |
| `kb doc scan` | `POST .../scan` | `--dir` 默认 `/` |
| `kb doc create` | `POST .../documents` | `--dir` `--name`（自动补 `.md`） |
| `kb doc get <id\|path>` | `GET /documents/:docId` | 路径需 `--kb-name` |
| `kb doc delete <id\|path>` | `DELETE /documents/:docId` | `--yes` |
| `kb doc preview <id\|path>` | `GET /documents/:docId/preview` | |
| `kb doc read <id\|path>` | `GET /documents/:docId/content` | 输出原文 |
| `kb doc write <id\|path>` | `PUT /documents/:docId/content` | `--file` \| `--content`；`--expected-sha256` 乐观锁 |
| `kb doc import` | `POST .../imports` | 位置参数或 `--target` 默认 `/`；`--no-recursive`；别名 `kb add` |
| `kb doc distill` | `POST .../distill` | `--path`；`--mode summary\|curator`；`--max-chars` 100–500000 默认 12000 |
| `kb doc reindex` | `POST .../reindex` | `--force` |
| `kb doc open` | 本机 explorer | `--path`；别名 `kb open` |

**可编辑扩展名**（`doc write`）：`md` `markdown` `mdown` `mkd` `txt` `log` `csv` `tsv` `json` `jsonl` `xml` `yml` `yaml` `toml` `ini` `conf`。单次写回 ≤ 2MB 字符。

```bash
kb doc import --kb-name 论文库 /
kb doc distill --kb-name 论文库 --path papers/llm.md --mode curator --json
kb doc write --kb-name 论文库 --path notes/a.md --file ./draft.md
```

---

## 4. ai / ask / chat — 问答与会话

### `kb ask "<问题>"`（别名 `kb query`）

- **HTTP**: `POST /api/v1/knowledge-bases/:kbId/ask`
- **参数**:

| 参数 | 类型 | 默认 | 说明 |
|------|------|------|------|
| 位置参数 | string | 必填 | 问题，≤4000 字 |
| `--top-k` | number | 5 | 1–50，引用条数 |
| `--temperature` | number | 0.7 | 0–2 |
| `--max-tokens` | number | - | 1–16384 |
| `--session-id` | string | - | 续写会话；服务端可做查询改写 |

### 聊天会话

| 命令 | HTTP | 参数 |
|------|------|------|
| `kb chat session create` | `POST .../chat/sessions` | `--kb-name` |
| `kb chat session list` | `GET .../chat/sessions` | `--page` `--page-size` |
| `kb chat session clear` | `POST .../chat/sessions` body `{sessionId,action:"clear"}` | `--session-id` |
| `kb chat history` | `GET .../chat/sessions/:id/messages` | `--session-id` `--limit` `--offset` |

### `kb ai cost-estimate`

- **HTTP**: `POST /api/v1/ai/cost-estimate`
- **参数**: `--text` \| `--file`；`--task-type distill\|chat\|embed` 必填；`--model` 可选

---

## 5. graph — 知识图谱

关系类型：`cites` `extends` `contrasts` `supports` `prerequisite` `same_topic` `data_source` `related`  
边来源：`ai` `manual`

| 命令 | HTTP | 参数 |
|------|------|------|
| `kb graph generate` | `POST .../graph` | `--full-rebuild`；`--top-m` 1–500 默认 50；`--sim-threshold` 0–1 默认 0.3；`--min-confidence` 0–1 默认 0.5 |
| `kb graph data` | `GET .../graph` | `--min-confidence` 默认 0 |
| `kb graph export` | `GET .../graph/export` | `--format json\|dot\|csv`；`--min-confidence`；`--output-file` |
| `kb graph edge add` | `PATCH .../graph/edges` | `--source` `--target` `--relation` 必填；`--desc` `--confidence` `--origin` |
| `kb graph edge update` | `PATCH .../graph/edges` | `--edge-id` 必填；`--relation` `--desc` `--confidence` 至少一项 |
| `kb graph edge delete` | `DELETE .../graph/edges/:edgeId` | `--edge-id` |
| `kb graph edge batch` | `PATCH .../graph/edges` | `--file ops.json`，数组或 `{operations:[]}`，≤100 条 |

批量操作单条形态：

```json
{"op":"add","sourceDocId":"DOC1","targetDocId":"DOC2","relationType":"cites","relationDesc":"方法借鉴","confidence":0.9,"origin":"manual"}
{"op":"update","edgeId":"E1","relationType":"extends"}
{"op":"delete","edgeId":"E2"}
```

```bash
kb graph generate --kb-name 论文库 --full-rebuild --json
kb graph export --kb-name 论文库 --format dot --output-file ./g.dot
```

---

## 6. task — 任务

任务类型：`import` `parse` `distill_file` `distill_folder` `graph` `index`  
状态：`pending` `running` `paused` `completed` `failed` `cancelled`  
taskId 为 **UUID**。

| 命令 | HTTP | 参数 |
|------|------|------|
| `kb task list` | `GET /tasks` | `--status` `--type` `--kb-name`/`--kb-id` `--page` `--page-size` |
| `kb task get <taskId>` | `GET /tasks/:taskId` | |
| `kb task progress <taskId>` | `GET /tasks/progress/:taskId` | `--watch` 每秒轮询至终态 |
| `kb task pause <taskId>` | `POST .../pause` | 返回 checkpoint |
| `kb task resume <taskId>` | `POST .../resume` | |
| `kb task cancel <taskId>` | `POST .../cancel` | |

```bash
kb doc import --kb-name 论文库 / --json
kb task progress <taskId> --watch
```

---

## 7. draft — AI 草稿

草稿状态：`pending` `confirmed` `confirmed_sidecar` `rejected`

| 命令 | HTTP | 参数 |
|------|------|------|
| `kb draft create` | `POST /drafts` | `--kb-name` `--doc <id\|path>` `--instruction` 必填（≤4000） |
| `kb draft list` | `GET /drafts` | `--status` `--kb-name` `--page` `--page-size` |
| `kb draft pending-count` | `GET /drafts/pending-count` | |
| `kb draft get <draftId>` | `GET /drafts/:id` | |
| `kb draft confirm <draftId>` | `POST /drafts/:id/confirm` | |
| `kb draft reject <draftId>` | `POST /drafts/:id/reject` | |
| `kb draft diff <draftId>` | `GET /drafts/:id/diff` | |
| `kb draft inline <draftId> --hunk N` | `GET /drafts/:id/diff/:n/inline` | hunk 从 0 起 |

---

## 8. profile / topic — 画像与主题

| 命令 | HTTP | 参数 |
|------|------|------|
| `kb profile get` | `GET /profile` | |
| `kb profile tags set` | `PUT /profile/tags` | `--tag` 重复 / `--tags a,b` / `--file tags.json`（覆盖式） |
| `kb profile onboarding start` | `POST /profile/onboarding/start` | `--max-rounds` 1–20 |
| `kb profile onboarding round` | `POST /profile/onboarding/round` | `--answer` ≤2000 |
| `kb profile onboarding finalize` | `POST /profile/onboarding/finalize` | |
| `kb profile onboarding reset` | `POST /profile/onboarding/reset` | |
| `kb profile coverage` | `GET /profile/coverage` | 认知覆盖矩阵 |
| `kb profile answer` | `POST /profile/cognitions/:cogId/answer` | `--cog-id` `--answer` |
| `kb topic list` | `GET /profile/topics` | `--status open\|consolidated` `--page` `--page-size` |
| `kb topic create <标题>` | `POST /profile/topics` | ≤120 字 |
| `kb topic merge <topicId>` | `POST /profile/topics/:id/merge` | `--cog-ids a,b`（1–100） |

---

## 9. cog — 个人认知（M9）

来源：`manual` `conversation` `document` `feedback` `cross_app` `capture`  
细化目标：`boundary` `evidence` `phrasing` `done`  
层次：`experience` `method` `viewpoint` `reasoning` `summary`  
领域：`tech` `work` `study` `creation` `life` `social` `health` `finance` `self` `ai`

| 命令 | HTTP | 参数 |
|------|------|------|
| `kb cog create` | `POST /cognitions` | `--content` ≤10000 |
| `kb cog list` | `GET /cognitions` | `--page` `--page-size` |
| `kb cog delete <cogId>` | `DELETE /cognitions/:id` | `--yes` |
| `kb cog capture` | `POST /cognitions/capture` | `--clue` ≤4000；`--source` |
| `kb cog refine` | `POST /cognitions/refine` | `--cog-id` `--answer` `--goal` |
| `kb cog draft <cogId>` | `POST /cognitions/draft/:id` | 生成提炼草稿 |
| `kb cog confirm <cogId>` | `POST /cognitions/draft/:id/confirm` | |
| `kb cog reject <cogId>` | `POST /cognitions/draft/:id/reject` | `--reason` |
| `kb cog cluster` | `POST /cognitions/cluster` | 缺口聚类 |

```bash
kb cog capture --clue "检索分块策略怎么选" --source conversation --json
kb cog refine --cog-id COG1 --answer "512/50 overlap" --goal evidence --json
kb cog draft COG1 --json
kb cog confirm COG1 --json
```

---

## 10. personal — 个人经验蒸馏

落点固定为「个人知识库」KB。

| 命令 | HTTP | 参数 |
|------|------|------|
| `kb personal scan` | `POST /personal-distill/scan` | `--sources dir1,dir2`（缺省用服务端白名单） |
| `kb personal distill` | `POST /personal-distill/distill` | `--sources` `--files`；预览 markdown，不落盘 |
| `kb personal import` | `POST /personal-distill/import` | `--markdown` \| `--markdown-file` \| `--sources` \| `--files` |

---

## 外部程序调用建议

1. **先探活**：`kb system health --json`，失败码 3 则先启动服务。
2. **发现能力**：`kb commands --json`，按 `id`/`flags` 生成调用计划。
3. **一律 `--json`**，解析 stdout 的业务对象。
4. **长任务**：发起后拿 `taskId`，用 `kb task progress <id> --watch` 或轮询。
5. **破坏性操作**：`kb kb remove` / `kb doc delete` / `kb cog delete` 必须显式 `--yes`。
6. **只读库**：写路径会返回退出码 5（`KBA001`）。
7. **知识库定位**：优先 `--kb-name`；批量脚本可先 `kb kb list --json` 缓存 id。

### 典型流水线

```bash
# 1. 建库并导入
kb kb create 论文库 --desc demo --json
kb doc import --kb-name 论文库 / --json
kb task list --status running --json

# 2. 索引/图谱
kb doc reindex --kb-name 论文库 --json
kb graph generate --kb-name 论文库 --json

# 3. 问答
kb ask "这个库的主题是什么" --kb-name 论文库 --top-k 8 --json

# 4. 蒸馏并确认草稿
kb doc distill --kb-name 论文库 --path papers/a.md --json
kb draft create --kb-name 论文库 --doc papers/a.md --instruction "压缩为摘要" --json
kb draft list --status pending --json
```

## 构建与安装

```bash
cd kb-tool
npm run build:cli
npm run cli -- --help
npm run cli -- commands --json
# 或全局 bin：kb
```

## 与文档同源

- 命令实现：`src/cli/commands/*.ts`
- 命令元数据（帮助/目录）：每个 CommandDef 内的 `summary/flags/http/examples`
- 契约测试：`src/cli/catalog.test.ts`（路由覆盖 + 帮助完整性）
- 参数解析：`src/cli/args.ts`

新增服务端路由时：在对应 `commands/*.ts` 增加 `CommandDef`，并在 `catalog.test.ts` 的 `ROUTE_COVERAGE` 登记，即可保证 CLI 不再漏项。
