# Know 重构架构说明

> 本文档是重构后的唯一架构真源。目标：高内聚、低耦合、模块边界清晰、可独立替换。

## 1. 产品定位（不变）

本地 AI 知识库桌面工具：多格式导入解析 → 蒸馏摘要 → 图谱 → RAG 问答 → 草稿确认 → 画像沉淀。

## 2. 进程与运行时

```
┌─────────────────────────────────────────────────────────┐
│ Electron Main (src/main)                                │
│  · 单实例锁 / 窗口 / 对话框 / 子进程编排                 │
│  · spawn 后端 Node 进程 + preload 暴露 kbBridge          │
└──────────────────────┬──────────────────────────────────┘
                       │ localhost HTTP + LocalToken
┌──────────────────────▼──────────────────────────────────┐
│ Local Server (src/server)  Express :3800                │
│  · 模块化单体：core + modules/*                          │
│  · SQLite knowledge.db + vectors.db                     │
└─────────────────────────────────────────────────────────┘
                       ▲
                       │ HTTP (同源代理 / file:// 经 token)
┌──────────────────────┴──────────────────────────────────┐
│ Renderer (src/client)  React 18 + Vite                  │
│  · 纯展示层：features/* + design system                  │
└─────────────────────────────────────────────────────────┘
```

## 3. 顶层目录

```
kb-tool/
  electron/                 # 配置与图标（build/ 保留）
  docs/
  src/
    shared/                 # 主/渲染/服务端共享契约（IPC 常量等）
    main/                   # Electron 主进程
    preload/                # contextBridge
    server/                 # 本地 HTTP 服务
    client/                 # React 渲染层（原 renderer）
    cli/                    # kb 命令行
  index.html
  package.json
  vite.config.ts
  tailwind.config.ts
  tsconfig*.json
```

**清理原则**：根目录禁止业务日志、probe 脚本、临时截图；`nm_probe_dst/`、`*.log`、`*_probe.js` 等一律移出或删除。

## 4. 后端分层

```
src/server/
  core/                     # 平台能力（无业务）
    config/                 # 路径、端口、环境
    db/                     # sequelize、vectorDb、migrator、BaseRepository
    errors/                 # AppError 族 + 错误码
    http/                   # 中间件装配
    security/               # LocalToken、SecretStore、hash
    observability/          # logger
    events/                 # EventBus
    cache/                  # LRU
    fs/                     # safePath、backup、diskGuard
  modules/
    system/                 # 健康检查、设置、磁盘
    kb/                     # 知识库 CRUD、只读开关
    documents/              # 文档、导入、预览、抽取器
    tasks/                  # 调度、runner、checkpoint
    ai/                     # LLM/Embedding、chunk、检索、对话
    graph/                  # 关系抽取、图谱序列化
    drafts/                 # AI 草稿、diff、确认 Saga
    profile/                # 画像、认知日志
  app.ts                    # Express 装配
  bootstrap.ts              # 模块安装 + 启动
```

### 4.1 模块标准形态

每个 `modules/<name>/`：

```
index.ts            # installXxxModule 唯一出口
routes.ts           # 路由工厂
controller.ts       # HTTP 适配（薄）
service.ts          # 业务规则（无 req/res）
repository.ts       # 数据访问
models.ts           # Sequelize 模型
dto.ts              # Zod + 响应形状
constants.ts
runners/            # （可选）任务 runner
```

### 4.2 依赖纪律

- `core` 不得 import 任何 `modules/*`
- 模块之间禁止相互 import 实现细节；跨模块只经：
  1. 安装时构造注入的 Service 接口
  2. `core/providers` IoC 注册表
  3. `EventBus` 领域事件
- 依赖图必须是 DAG

### 4.3 中间件顺序（固化）

`jsonBody → requestLog → originGuard → localToken → rateLimit → routes → notFound → errorHandler`

`/internal/*` 单独 router，豁免 origin/token/rateLimit。

## 5. 前端分层

```
src/client/
  main.tsx
  App.tsx
  app/                      # 壳
    providers.tsx           # Query / Theme / Toast
    router.tsx
    layout/
      AppShell.tsx          # 导航轨 + 命令条 + 状态栏 + 舞台
      NavRail.tsx
      CommandBar.tsx
      StatusBar.tsx
      Stage.tsx             # 左右可调面板舞台
  design/
    tokens.css              # OKLCH 设计令牌
    base.css                # reset + 中文排版
    utilities.css           # grain / seam / focus
  ui/                       # 无业务、无 API
    Button/ Input/ Modal/ Badge/ Spinner/ ProgressBar/
    EmptyState/ Dialog/ Tooltip/ ScrollArea/ Kbd/
  features/                 # 按业务域聚合
    workspace/
    graph/
    chat/
    drafts/
    profile/
    libraries/              # 知识库管理
    settings/
  shared/
    api/                    # client + 按域 API + queryKeys
    hooks/
    stores/
    types/
    utils/
```

### 5.1 前端规则

| 规则 | 说明 |
|------|------|
| UI 组件零业务 | 不 import api/store/feature |
| Feature 内聚 | 页面、子组件、hooks、api 封装同目录 |
| 数据获取在 feature hooks | 组件只消费 hooks 结果 |
| 状态：服务端 TanStack Query / 客户端 Zustand | 禁止双写权威源 |
| 设计令牌 | 颜色/间距/字号只引用 CSS 变量，禁止魔法色 |
| 写操作统一 `useKbWritable` | 页面不自行判断 isReadonly |

## 6. 共享层

`src/shared/ipc.ts`：channel 名、kbBridge 类型。
前后端 DTO 尽量用 Zod schema 放在 server dto 并由 client 复用类型（或复制到 `client/shared/types` 保持同名）。

## 7. 构建

| 命令 | 作用 |
|------|------|
| `npm run build:server` | tsc → dist/server |
| `npm run build:main` | tsc → dist/main |
| `npm run build:cli` | tsc → dist/cli |
| `npm run build:client` | vite → dist/client |
| `npm run build:all` | 全部 |
| `npm run typecheck` | 全量 tsc --noEmit |
| `npm run start` | 起本地服务 |
| `npm run desktop` | 构建 + Electron |

路径别名：
- client：`@/` → `src/client`
- shared：`@shared/` → `src/shared`

## 8. 迁移对照

| 旧 | 新 |
|----|----|
| `src/renderer` | `src/client` |
| `src/renderer/pages/*` | `src/client/features/*` |
| `src/renderer/api/*` | `src/client/shared/api/*` + feature 本地 hooks |
| `src/server/common` | `src/server/core` + `modules/system` |
| `src/server/kb-doc` | `modules/kb` + `modules/documents` |
| `src/server/ai-engine` | `modules/ai` |
| `src/server/draft-profile` | `modules/drafts` + `modules/profile` |
| `src/server/graph` | `modules/graph` |
| `src/server/task` | `modules/tasks` |

## 9. 验收清单

- [ ] `npm run typecheck` 通过
- [ ] `npm run build:all` 通过
- [ ] 后端 `/internal/health` 200
- [ ] 前端 10 条路由可加载
- [ ] 根目录无 probe/log 垃圾
- [ ] UI 单一设计概念（见 DESIGN.md）
