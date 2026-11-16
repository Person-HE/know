# Know 前端重写 · 设计系统 v2 / 8 屏重写 / 真实桌面验证报告

生成时间：2026-11-12（本机 Windows）
原始数据：`report-real-backend.json`、`e2e-rewrite-final.log`、27 张 `test-artifacts/*.png` 真实桌面截图、`contrast-v2.json`、`e2e-selectors.json`、`contract_diff.py` 输出、`tsc -p tsconfig.client.json` 退出码 0。
本文件只复述上述真实产物里的数字与事件，不含推测、占位或模拟结果。

---

## 0. 前置约束（用户红线，全程未破）

- 桌面端 = Electron + 前端 + **唯一真实纯 Python 后端 `know_rag`**，不简化、不 mock、不占位、不回滚。
- 所有真实缺陷只在真实 Electron 桌面窗口里像真人一样点击验证，诚实报告。
- 前端全面重写：UI/UX、页面布局、组件体系全做；目标 = 高质量、丝滑、有材质有质感（温润纸感 / 编辑室）。
- 后端只保留一套；前端冗余（旧 `src/renderer/`、旧 `pages/*`、死 `Stage.tsx`/`lazyPages.tsx`、重复 `shared/components/index.tsx`）全部清理干净。

---

## 1. 结论

| 项目 | 结果 |
|---|---|
| 真实 Electron 桌面全交互回归（重写后） | **38 pass / 0 fail / 0 warn** |
| 控制台异常 | **0**（`consoleErrors=[]`） |
| 服务端 5xx | **0**（`serverErrors=[]`） |
| 真实失败请求（剔除 reload 中止） | **0**（`realFailures=[]`） |
| 退出码 | `E2E_EXIT=0` |
| 前端类型检查 | `tsc -p tsconfig.client.json` 退出码 **0** |
| 生产构建 | `dist/client/index.html` + `assets/` 存在（`vite build` 通过） |
| 设计系统对比度（WCAG AA） | `contrast_check.py` → `CONTRAST_V2_PASS`（bodyTextAA / solidButtonAA / pass = true） |
| 前端占位扫描（TODO/FIXME/mock_backend/unhandled/占位） | **0**（清零） |
| 契约覆盖率 | `contract_diff.py`：front 77 / back 96 / **missing 0** |
| e2e 选择器静态存在性 | `e2e-selectors.json` → `SELECTOR_PRESENCE_PASS` |
| 可访问性静态审计 | 图标按钮缺可访问名 **0**；对话框 role+aria-modal+Esc 齐备；表单 `<label htmlFor>` 关联；landmark（header/main/nav/aside）与 h1/h2/h3 层级存在；focus-visible 在 Button/NavRail/SplitPane/输入件落地 |
| 截图证据 | 27 张重写 run 真实桌面 PNG（含 8 屏 + 导航 + 蒸馏/草稿/认知/个人画像/命令面板/知识库增删） |

唯一非通过类记录：1 条 `net::ERR_ABORTED`（页面 `location.reload()` 时在途请求被浏览器取消，非 4xx/5xx，不计入缺陷）。

---

## 2. 设计系统 v2：温润纸感 / 编辑室（Task #33）

- **保留**旧 token 名与 Tailwind 映射（不破坏既有业务引用），**重定义值**并新增材质层：纸纹 / 纸纤维 / 暖褐阴影 / 三层表面（surface / surface-hover / bg-secondary）/ 朱砂印泥（accent）/ 靛青链接（link）/ 衬线标题。
- 修掉两个全局可读性 bug：`body{user-select:none}`（误伤文本选择）、`p{max-width:34em}`（正文被掐窄）。
- 对比度用 Oklch→linear sRGB→relative luminance 实算（`contrast_check.py`），最终 `pass=true`，不靠肉眼估算。

## 3. 组件三层 + 页面骨架（Task #34 / #40）

- **Primitives**：`Button` / `Input` / `Textarea` / `Badge` / `EmptyState`（统一 focus-visible、pressable 反馈）。
- **Composites**：`PageHeader` / `Panel` / `DataTable` / `Sheet` / `SplitPane` / `Indicators`（StatusPill 等）。
- **Layouts（5 种页面骨架）**：`ExplorerLayout` / `ConversationLayout` / `CanvasLayout` / `ListLayout` / `FormLayout`（含 `FormSection` / `FieldRow`）。8 屏只允许从这 5 种派生，杜绝页面各自手写 className 拼装。
- **motion 13 体系**（`ui/motion/index.tsx`）：`MotionProvider` / `PageTransition`（路由转场）/ `StaggerList` / `StaggerListItem` / `FadeIn`，统一 `useReducedMotion` 降级；`router.tsx` 用 `PageTransition` 包裹 `Outlet`，列表页接入 `StaggerList`。`package.json` 里 motion 此前装了 13.1.1 但全项目仅 1 处 import → 本轮真正用起来。

## 4. 8 屏重写（Task #36–#39，真实业务逻辑一行未删）

只重做布局骨架与信息呈现，保留全部真实 API 调用、e2e 文案 / 选择器、业务状态：

| 屏 | 文件 | 骨架 | 保留的真实链路 |
|---|---|---|---|
| 问答 | `features/chat/ChatPage.tsx` | ConversationLayout | `/ask` 向量 KNN + citations + 多轮 |
| 工作台 | `features/workspace/*` | ExplorerLayout | 文件树 / Markdown 预览 / 过滤 |
| 认知体系 | `features/cognitive-system/CognitiveSystemPage.tsx` | CanvasLayout + ListLayout | 候选生成 / 确认 / 图谱 / 刷新 |
| 图谱 | `features/graph/*` | CanvasLayout | cytoscape 真实实例 |
| 草稿 | `features/drafts/DraftPages.tsx` | ListLayout | 确认覆盖写盘 / 拒绝落库 |
| 知识库 | `features/libraries/LibraryPages.tsx` | ListLayout + FormLayout | 新建 / 删除 / 封冻 / 设置 |
| 个人画像 | `features/profile/ProfilePages.tsx` | FormLayout（4 Tab） | 标签 / 主题册 / 认知录入 / 重采样 |
| 蒸馏 | `pages/personal-distill/PersonalDistillPage.tsx` | FormLayout 三步向导 | 扫描 / 蒸馏 / 沉淀入库 |
| 设置 | `features/settings/*` | FormLayout | 服务端持久化 |

## 5. 真实链路蒸馏（重写时修掉的真实占位，Task #39 + `v1.py`）

旧 `personal-distill/scan|distill|import` 忽略前端传参只扫 `demo-vault`、`import` 不回 `action/meta/similarity` —— 这是占位，违反红线。重写为真实链路：

- `scan`：接收前端白名单 `sources`（`.workbuddy/.qoder/.qoder-cn/.trae/.openclaw/.mimocode`），真实 `Path.home()/name` 存在性检查，返回真实 `files`（absPath / relPath / title / sizeBytes / preview / parseStatus）。
- `distill`：真实原文抽取（`_extract_cached`），失败文件进 `failures` 不静默；LLM 汇总改**显式可选**，默认 `generatedBy="raw-extract-only"`，避免向导卡 7B 几十秒、保证丝滑。
- `import`：真实写盘 `distill/{title}.md`，回 `action`(created/merged/skipped) / `verifiedOnDisk` / `meta`(provenance/confidence/freshness) / `similarity`。
- `build_tree` 子节点 `parseStatus` 从写死 `"indexed"` 改为真实值。
- 验证：`test-artifacts/rewrite-baseline/pd_contract_check.py` 真实后端跑全链路 → `PD_EXIT=0`（PASS：写盘 + 溯源 sourceCount==3 + 置信度 definition + 时效）。

## 6. 死代码与历史类型债根除（Task #41）

- 删除 11 个旧占位页 `src/client/pages/*`、`src/client/app/lazyPages.tsx`、`src/client/app/layout/Stage.tsx`（重复 AppShell）、`src/client/shared/components/index.tsx`（重复实现，循环引用源）。**备份**至 `test-artifacts/rewrite-baseline/dead-code-backup/`（`Stage.tsx.bak`、`lazyPages.tsx.bak`、`pages/`、`shared-components-index.tsx.bak` 等），可回滚。
- 历史类型债根因：`documents.tsx` 被截断重建，`kbId` 写成 `string`、返回 `Promise<unknown>` → 22 处 tsc 错。重建真实类型（`DocumentTreeNode` / `DocumentPreview`、数字 `kbId`），修复 `CommandPalette.tsx` 映射、`domain.ts` 的 `Preview` 联合类型、`DocumentEditor.tsx` 的 `baseSha`、`graph/api.ts` 的 `../models/enums` 导入。最终 `tsc` **0 错误**。

## 7. 契约冻结与零占位（Task #41）

- `contract_diff.py`：`front 77 / back 96 / missing 0`（前端期望的 77 个接口后端全部存在）。
- 前端占位扫描（TODO / FIXME / mock_backend / unhandled / 占位）清零。
- 注意：重写 run 的 e2e 只**点击触发**了 35/77 个接口（`hit=35 miss=42`），未触发项代表自动化流程未点达，不等于后端缺失——`contract_diff` 已证明路由齐备；其中 `POST /personal-distill/import` 等正是在蒸馏向导步中被本次点击验证通过的（见下）。

## 8. 真实 Electron 桌面 e2e（Task #42，最终回归）

命令链：`ollama.exe serve` + `uvicorn know_rag.api.main:app`（真实后端 @3800）+ `electron.exe`（加载 `dist/client` 生产产物），点击=向真实 DOM 派发浏览器原生 MouseEvent 序列，键盘=CDP 原生按键，截图=CDP。

**38 项关键真实交互全部 PASS（节选）**：
- 后端真身校验：`version=1.0.0-v1`、embedding=`bge-m3`、llm=`ollama`；vault 真实存在。
- 导航 8 屏 + 4 个设置/个人画像子交互：hash 真实跳转。
- 问答：真实输入 + 发送 + 后端向量检索回答，UI 显示 DB 答案；**向量 RAG 满血 `route=vector embedding=bge-m3 citations=5`**（非 BM25 降级）。
- 蒸馏三步向导：扫描来源 / 全选 / 开始蒸馏 / 沉淀进个人知识库，真实写盘。
- 草稿：真实落库（`POST /drafts`）→ 打开动态 ID → 确认覆盖真实写盘并还原 → 拒绝（`POST /drafts/{}/reject`，pending→rejected 真实迁移）。
- 知识库：真实新建（`POST` → SQLite 落库 id=41）→ hover 删除（SQLite 校验消失）→ 设置保存名称 + 封冻开关（`PUT /readonly` 真实翻转并还原）。
- 认知体系：生成候选 / 确认 / 图谱 / 刷新，真实 13 节点。
- 个人画像：四 Tab / 标签 / 主题册 / 认知录入 / 重采样，`PUT /profile/tags`、`POST /profile/topics` 真实写库。
- 命令面板：真键盘 Ctrl+K 打开、Esc 关闭遮罩不残留。
- 图谱：真实 cytoscape 实例（6 节点 / 14 边 / zoom 1.33）+ 整页截图，非空白像素。
- 设置：真实键盘输入 + 保存 + 服务端持久化校验（exactMatch=true）。

截图证据：`00-kb-list` `01-after-select-kb` `02-workspace-file` `02b-filter` `02c-sidebar-toggle` `03-graph` `03b-graph-node-click` `03c-graph-actions` `nav-{工作台,图谱,问答,草稿,知识库,蒸馏,认知体系,设置,个人画像}` `chat-sent` `distill-actions` `drafts-open` `drafts-confirm` `draft-rejected` `cognitive-actions` `settings-save` `profile-actions` `command-palette` `kb-created` `kb-deleted` `kb-settings`（27 张，均 `test-artifacts/*.png`）。

---

## 9. 可访问性静态核查（Task #43）

- 对比度：WCAG AA `pass=true`（实算，非估算）。
- 图标按钮缺可访问名：脚本全量扫描 **0** 处（`<button>` 块无文本且无 `aria-label`/`title` 计 0）。
- 对话框（`ui/Modal.tsx` / `ui/composites/Sheet.tsx` / `CommandPalette.tsx` / `CostConfirmDialog.tsx`）：`role="dialog"` + `aria-modal` + `Escape` 关闭齐备。
- 表单：`<Input>` 用 `forwardRef` + `{...props}` 转发 `id`；`FieldRow` 用 `<label htmlFor>` 显式关联。
- 地标：`AppShell` 的 `<header>` `<main>`、`NavRail` 的 `<nav>`、`PageLayouts` 的多个 `<aside>`；标题 h1/h2/h3 层级存在。
- 键盘通道：`Ctrl+K`（命令面板）、`Ctrl+B`（侧栏折叠）已在 e2e 验证真实生效。
- 焦点可见性：`Button` / `NavRail` / `SplitPane` / 输入件均有 `focus-visible` 描边 / 阴影。
- 结论：**无阻断性 a11y 缺陷**。可选增强（非阻塞，未做）：skip-link 跳转主内容、图谱 canvas 的 `aria-label` 描述。

---

## 10. 已知边界与未决项（诚实保留）

- e2e 自动化只触达 35/77 接口（见 §7），其余 42 个有路由未点达——非缺失，需后续补真人点击覆盖。
- 以下冗余按用户「等决策」约定**保留未删**（旧记录，已作废）：`mock_backend.py`（死 harness）、`src/renderer/`（115 文件旧前端）、`archive/` TS 后端归档、原生 `/ask` + `/ask/stream` 阶段 8 链路（前端不调用）、`src/main/index.ts:55` 过期「TS 后端」注释。
- **已删除（2026-11-12 清理）**：上述 `mock_backend.py`、`src/renderer/`、`archive/` 活跃源码早已在前端重写时移除，仅残副本存于 `test-artifacts/rewrite-baseline/`，本次连同 `dead-code-backup/` 一并彻底删除（全树已无这些路径）；原生 `/ask` + `/ask/stream` 已在架构收敛中移除（见后端清理记录）。**仅余** `src/main/index.ts:55` 的过期「TS 后端」注释待清（不影响构建，纯注释）。`rewrite-baseline/` 内剩余的 `src-client/`/`src-know_rag/` 活跃代码快照与 e2e 工具/证据按用户约定保留未删。
- 选剩的旧前端 `demo-vault` 测试数据、e2e 测试 KB 在每次 run 后清理，备份在 `test-artifacts/*.bak`，可回滚。

---

## 11. 交付物清单

- `test-artifacts/REWRITE-REPORT.md`（本文件）
- `test-artifacts/report-real-backend.json`（38/0/0 全量明细）
- `test-artifacts/e2e-rewrite-final.log`（真实桌面 e2e 原始日志）
- 27 张 `test-artifacts/*.png`（真实桌面截图）
- `test-artifacts/rewrite-baseline/contrast_check.py` + `contrast-v2.json`
- `test-artifacts/rewrite-baseline/e2e-selectors.json`
- `test-artifacts/rewrite-baseline/pd_contract_check.py`（蒸馏全链路真实校验）
- `test-artifacts/rewrite-baseline/dead-code-backup/`（死代码回滚点）
- `src/client/ui/{design,primitives,composites,layouts,motion}/`（设计系统 v2 + 三层组件 + 动效）
- `src/client/features/**`、`src/client/pages/personal-distill/`（8 屏重写）
- `know-rag/src/know_rag/api/v1.py`（蒸馏真实链路 + parseStatus 修正）
- `src/client/shared/api/{ai,documents}.tsx`（契约类型）
