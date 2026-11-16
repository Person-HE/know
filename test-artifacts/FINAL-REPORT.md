# Know 桌面端 · 真实 Electron 窗口最终验证报告

生成时间：2026-11-12（本机 Windows）
原始数据：`report-real-backend.json`、`e2e-final.log`、`stage4-final.log` / `stage5-final.log` / `stage6-final.log`
本文件只复述上述真实产物里的数字与事件，不含推测、占位或模拟结果。

---

## 1. 结论

| 项目 | 结果 |
|---|---|
| 真实 Electron 桌面全交互 | **38 pass / 0 fail / 0 warn** |
| 控制台异常 | **0** |
| 服务端 5xx | **0** |
| 真实失败请求（剔除 reload 中止） | **0** |
| `realFailures` | `[]` |
| 后端 HTTP 回归 | `STAGE4=0 STAGE5=0 STAGE6=0`，三份 `=== FAILS === []` |
| 桌面测试耗时 | 144.487 s |
| 退出码 | `E2E_EXIT=0` |

唯一残留的非通过类记录是 1 条 `net::ERR_ABORTED`：页面执行 `location.reload()` 时在途请求被浏览器主动取消，不是 4xx/5xx，也不计入缺陷。

---

## 2. 验证环境（真身证据）

- 窗口目标：`file:///D:/projects/SystemSOP/Know/dist/client/index.html`，`electron.exe` 可见窗口，**无 `--headless`**。
- 后端：`know_rag.api.main:app` 真 Python FastAPI，`/internal/health` 返回
  `{"version":"1.0.0-v1","services":{"api":"up","embedding":"bge-m3","llm":"ollama"}}`。
- 模型：Ollama 本地 `bge-m3:latest`、`qwen2.5:7b`、`nomic-embed-text:latest`；`bge-m3/1024` 为活跃嵌入档。
- 交互方式：点击 = 向**真实 DOM 元素**派发浏览器原生 MouseEvent 序列（React 合成事件、真实发请求、真实渲染）；键盘 = CDP 原生按键事件；截图 = CDP。不是 API 直调冒充点击。
- 本机 Windows DPI 缩放会让 CDP 物理坐标整体偏移，故点击统一走元素级原生事件（`hitDiagnostics` 有实测偏移记录）。
- CDP 接管的 Electron 页面默认 `visibilityState=hidden`，测试开启 `Emulation.setFocusEmulationEnabled` 并用 `fromSurface:false` 抓 CPU 合成视图。

---

## 3. 本轮修掉的真实问题（按根因分类）

### 3.1 测试工具手工摘掉 React 管理的 DOM → 整窗白屏（最严重）

`e2e-desktop.cjs` 原来为了清掉遮挡层，直接执行：

```js
document.querySelectorAll('[data-command-palette="open"]').forEach(e => { var p=e.parentElement; p.remove(); });
document.querySelectorAll('[data-sonner-toast]').forEach(e => e.remove());
```

React fiber 仍在，后续 sonner 的异步 `flushSync` 提交触发
`NotFoundError: Failed to execute 'insertBefore' on 'Node' ... is not a child of this node`，
整棵 React 树被卸载，`kb-created.png` / `kb-deleted.png` / `kb-settings.png` 三张截图均为同一张 9821 字节黑屏，
后半程「知识库删除 / 设置 / 草稿拒绝」全部 `NO_EL`。

**对照证据（同一脚本、同一窗口、只差这一步）**：

| 运行 | blockers（被手工 remove 的节点数） | consoleErrors | 结果 |
|---|---|---|---|
| 阶段 6 后第 3 轮 | 0 | 0 | 37 pass / 0 fail / 1 warn |
| 本轮第 1 次 | **1** | **2** | 34 pass / 1 fail / 3 warn（白屏） |

修复：改为真人式关闭 —— `Escape` 关命令面板（面板自身有 window capture 监听）、点 toast 自带 `[data-close-button]`、再等 sonner 默认 4 s 自动 dismiss；**不再碰 DOM 结构**。

### 3.2 合成 PointerEvent 点 toast → `setPointerCapture` 异常

改成点 toast 关闭按钮后，出现
`NotFoundError: Failed to execute 'setPointerCapture' on 'Element': No active pointer with the given id`。
sonner 在 `pointerdown` 里调 `setPointerCapture`，而测试派发的合成 `PointerEvent` 没有真实活跃指针。
修复：关闭 toast 时只派发 `mousedown → mouseup → click` 的 MouseEvent 序列（React `onClick` 真实触发），不派发 PointerEvent。
真人点击不存在该问题。

### 3.3 产品缺陷：前端 axios 30 s 超时 vs 后端真实 LLM 耗时

后端 `know_rag/config.py` 的 `ai_timeout_ms = 180000`，前端 `client.ts` 却是全局 `timeout: 30_000`。
真实 `request.done elapsed_ms` 实测：

| 调用 | 耗时 |
|---|---|
| `GET /api/v1/system-nodes/conflicts`（本轮首次） | 54 112.6 ms |
| `GET /api/v1/system-nodes/conflicts`（本轮第 2 次） | 41 117.2 ms |
| `GET /api/v1/system-nodes/conflicts`（最终轮） | **45 852 ms** |
| `POST /api/v1/system-nodes/generate` | 19 734.2 ms |
| `POST /api/v1/drafts` | 18 971.4 ms |

旧的 30 s 会把这些真实本地 7B 生成请求提前 abort，服务端仍跑完，前端只得到「请求超时」。
修复：`src/client/shared/api/client.ts` 新增 `AI_TIMEOUT_MS = 180_000`（与后端对齐）与 `LLM_BACKED_PATHS` 白名单；请求拦截器按去 query 后的路径匹配，只对确实走 LLM 的接口放宽超时，普通读写仍保持 30 s 快速失败。
产物校验：`dist/client/assets/index-CNU0vTuR.js` 中 `_M=18e4` 与 `NM=[/\/ask$/,/\/drafts$/,/\/system-nodes\/generate$/,...]` 均已打包。最终轮 45.8 s 的 conflicts 调用完整返回。

### 3.4 拒绝链路判据失真 + 超时重试重复落库

- 旧判据用局部变量 `rejId` 去 `GET /drafts/{id}`；而 `httpJson` 8 s 超时 + 3 次重试，在 `POST /drafts` 真 LLM 慢生成（实测 10~19 s）下必然拿不到 id，于是 `draftId=null / statusNow=null`，且**每次重试都会再落一条真实草稿**（库中一度积累 30 条 `E2E-*` 草稿）。
- 修复：`httpJson` 支持可配超时且**非幂等写请求一律单次不重试**；`POST /drafts` 用 90 s 单次超时；拒绝校验改为从**真实打开的路由 hash** 取 `clickedId`，验证 `pending → rejected` 状态迁移，并要求窗口 Network 证据里确实存在 `POST /api/v1/drafts/{clickedId}/reject`。
- 最终轮证据：
  `createdId=draft-700ca77df2 clickedId=draft-700ca77df2 sameAsCreated=true statusBefore=pending statusAfter=rejected uiRejectRequest=true rejectClick=OK[BUTTON:拒绝]`。

---

## 4. 后端 HTTP 回归（真实 Ollama + 真实 SQLite）

```
=== SUMMARY STAGE4=0 STAGE5=0 STAGE6=0 ===
stage4: === FAILS === []
stage5: === FAILS === []
stage6: === FAILS === []
```

决定性判据（阶段 6 真多轮）：

```
PASS 【决定性】第2轮答出只在历史中出现、材料里没有的代号（真多轮） | {"answer": "Zephyr-42"}
PASS 【决定性】第2轮 promptTokens 大于第1轮（历史真的进了 messages） | {"round1": 353, "round2": 489}
```

阶段 5 真实 usage：
`{"promptTokens":678,"completionTokens":25,"totalTokens":703,"measured":true,"method":"ollama./api/generate.prompt_eval_count+eval_count","model":"qwen2.5:7b"}`。

---

## 5. 最终桌面 38 项 pass/fail 矩阵

| # | 状态 | 用例 |
|---|---|---|
| 01 | PASS | 后端真身校验（非 mock，真实 know-rag /api/v1） |
| 02 | PASS | 真实窗口可见性 / 渲染循环（非后台冻结页） |
| 03 | PASS | 真实窗口首屏（Electron file:// 生产产物） |
| 04 | PASS | 选择知识库（真鼠标点击，验证进入 /workspace） |
| 05 | PASS | 工作台·文件树展开 + 点击文件 + 真实 Markdown 预览 |
| 06 | PASS | 工作台·文件过滤框真实键盘输入 |
| 07 | PASS | 工作台·侧栏折叠/展开（真键盘 Ctrl+B） |
| 08 | PASS | 图谱·真实渲染（非空白像素 + cytoscape 实例 + 整页截图） |
| 09 | PASS | 图谱·节点点击（检查面板） |
| 10 | PASS | 图谱·生成/导出按钮真实点击 |
| 11–18 | PASS | 导航·工作台 / 图谱 / 问答 / 草稿 / 蒸馏 / 认知体系 / 设置 / 个人画像 |
| 19 | PASS | 问答·真实输入 + 发送 + 后端真检索回答 |
| 20 | PASS | 问答·新建会话 |
| 21 | PASS | 向量 RAG 满血·真实后端 /ask 路由=vector（真嵌入+KNN，非 BM25 降级） |
| 22 | PASS | 蒸馏·三步向导（扫描来源/全选/开始蒸馏/沉淀入库） |
| 23 | PASS | 草稿·真实数据准备（经 know-rag 落库，非 mock） |
| 24 | PASS | 草稿·打开首条（动态 ID，非 mock 硬编码） |
| 25 | PASS | 草稿·确认覆盖真实写盘校验（并还原文件） |
| 26 | PASS | 草稿·返回列表 |
| 27 | PASS | 认知体系·生成候选/确认/图谱/刷新 |
| 28 | PASS | 设置·真实键盘输入 + 保存 + 服务端持久化校验 |
| 29 | PASS | 个人画像·四Tab/标签/主题册/认知录入/重采样真实交互 |
| 30 | PASS | 命令面板（真键盘 Ctrl+K） |
| 31 | PASS | 命令面板·关闭（遮罩不残留） |
| 32 | PASS | 知识库·真实新建（UI → SQLite 落库校验） |
| 33 | PASS | 知识库·真实删除（hover → 确认 → SQLite 校验） |
| 34 | PASS | 知识库·设置真实保存名称 + 封冻开关（PUT 两条） |
| 35 | PASS | 草稿·真实拒绝（POST /drafts/{}/reject） |
| 36 | PASS | 真实桌面交互 API 契约覆盖率统计 |
| 37 | PASS | 输入事件通道统计（浏览器原生 MouseEvent / CDP 原生按键） |
| 38 | PASS | 运行期错误汇总（控制台异常 / 4xx / 5xx） |

截图证据：`test-artifacts/*.png` 共 45 张（`00-initial.png` … `kb-settings.png`、`draft-rejected.png` 等）。

---

## 6. 网络 / 控制台证据

```
SUMMARY {"pass":38,"fail":0,"warn":0}
FATAL null
CONSOLE_ERRORS []
SERVER_ERRORS []
REAL_FAILURES []
ABORTED 1            // location.reload() 取消在途请求
DRAFT_LATENCY_MS     // 最终轮 POST /drafts 实测 9 337 ms / 11 133 ms
BLOCKERS 0, toastClosed 1
```

API 契约覆盖率（启发式归一化比对）：`expected=77 / hit=35 / miss=42 / uniqueActual=36`。
未命中项代表**本脚本的交互剧本没有触达**，不等于后端缺失；阶段 6 专属端点的深度校验由 `test_stage6_chat.py` 的真实 HTTP 完成。

---

## 7. 本轮文件变更清单

| 文件 | 变更 |
|---|---|
| `e2e-desktop.cjs` | `httpJson` 可配超时 + 写请求不重试；真实 ID 的草稿拒绝判据 + 状态迁移 + 窗口请求证据；不再手工 `remove()` React 节点；toast 关闭改 MouseEvent-only；记录 `draftCreateLatencyMs` / `testDraftIds` / `toastClosed` |
| `src/client/shared/api/client.ts` | 新增 `AI_TIMEOUT_MS=180000` 与 `LLM_BACKED_PATHS`，请求拦截器按路径放宽 LLM 调用超时；保留 `tokenReady` 引导逻辑 |
| `dist/client/` | `vite build` 重建（`VITE_EXIT=0`），新逻辑已进 `index-CNU0vTuR.js` |
| `test-artifacts/report-real-backend.json` | 最终真实报告（38/0/0） |
| `test-artifacts/FINAL-REPORT.md` | 本文件 |

历史备份：`report-before-stage6.json`、`report-before-final.json`、`report-before-harness-fix.json`、`report-before-pointer-fix.json`、`dist/client.bak`、`know_v1.before-e2e-cleanup.db`。

---

## 8. 测试数据清理（可回滚）

- 备份真实库到 `test-artifacts/know_v1.before-e2e-cleanup.db`（27 860 992 字节）后，删除 30 条 `instruction LIKE 'E2E-%'` 的测试草稿，剩余 9 条（均为非 E2E 历史数据）。
- 经真实 `DELETE /api/v1/knowledge-bases/{id}`（带级联计数）清除 5 个测试知识库：`25 / 26 / 29 / 34 / 35`，复查 `remaining test KBs []`。
- 孤立测试 vault 目录 `kb-data/E2E真实写入-213147`（仅含测试 README.md）先备份到 `test-artifacts/E2E真实写入-213147.bak`，再清除。

---

## 9. 诚实保留的边界 / 未解决事项

1. **API 覆盖率 35/77**：本桌面剧本未逐字段覆盖阶段 6 全部表单；阶段 6 端点由真实 HTTP 回归覆盖，但不宣称「桌面 UI 每个字段都被点过」。
2. **历史 `tsc -p tsconfig.client.json` 类型错误**：集中在 `CommandPalette.tsx`、`WorkspacePage.tsx`、`PersonalDistillPage.tsx`、`shared/api/index.ts` 等历史遗留；该 tsconfig 是 `noEmit`，生产产物由 Vite/esbuild 生成。本轮未为掩盖错误去改无关业务，如实在案。
3. **死代码重复文件**：`src/client/app/lazyPages.tsx` 是旧 axios client 的重复副本；Vite 的解析顺序 `.ts` 优先，实际生效的是 `lazyPages.ts`。该 `.tsx` 未被引用，本轮未删除，仅如实记录。
4. **本地 LLM 延迟**：`system-nodes/conflicts` 实测 41~54 s、`POST /drafts` 9~19 s，属本机 7B 串行推理的真实耗时；前端超时已对齐，但交互等待仍然存在，需后续做异步任务化才能从机制上消除。
5. **sonner 1.7.4 的异步 `flushSync`**：实测 2.0.8 仍保留该实现（源码注释 `Prevent batching, temp solution`）。本轮崩溃的根因是测试工具手工摘 DOM，不是 sonner 单独触发；未做依赖升级，避免把未验证的升级当作修复。
6. **桌面端未加根级 ErrorBoundary**：任何未捕获的渲染异常仍可能导致整窗空白。本轮没有把它当作「修好崩溃」的替代方案，也未实现；如后续需要可作为独立加固项。
7. 1 条 `net::ERR_ABORTED` 是 reload 中止，非服务端错误。

---

## 10. 复现方式（同一条命令内保活，不能拆开执行）

```bash
# 1) 真实模型 + 后端 + 阶段 4/5/6 回归
#    ollama serve → 等 /api/tags → uvicorn know_rag.api.main:app → 三份回归脚本
# 2) 真实桌面窗口
ollama serve &                       # 本机 OLLAMA_MODELS=E:\env-cache\Ollama_Models
env -u ELECTRON_RUN_AS_NODE node e2e-desktop.cjs
# 产物：test-artifacts/report-real-backend.json + e2e-final.log + *.png
```

注意：Bash 工具的后台进程不跨命令存活，Ollama / uvicorn 必须与测试放在同一条命令内启动；
`ELECTRON_RUN_AS_NODE` 必须从 Electron 子进程环境里删掉，否则会以纯 Node 模式秒退。
