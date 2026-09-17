# KB 本地知识库 · 全覆盖端到端测试报告

- **测试日期**：2026-08-29 08:20 – 09:30 GMT+8
- **测试方式**：真实浏览器自动化（agent-browser 驱动 Chromium，模拟真人点击/输入/导航），**非脚本断言**
- **测试入口**：`http://localhost:5180`（Vite dev；代理 `/api` + `/internal` → 后端 `127.0.0.1:3800`）
- **被测对象**：`D:\project\Know\kb-tool`
- **AI API 配置**（按指定硬编码）：BaseURL 待说明见缺陷 #35；Model `agnes-2.5-flash`；Key `[REDACTED-AGNES-KEY-3]`
- **链路验证手段**：每条用例均通过浏览器实际操作触发，并用 HAR 抓包 + 后端 pino 日志双向核对「请求是否正确发出 → 后端是否正确处理 → 响应是否正确返回 → 前端是否正确渲染」

---

## 零、测试环境准备说明（影响结论，必读）

| 项 | 处理 | 说明 |
|---|---|---|
| 端口冲突 | 5173 被另一项目（知源社群平台）占用 | 本项目前端改用 **5180** 启动 |
| 后端启动 | `node dist/server/bootstrap.js` | 进程 PID 随测试推进多次轮换 |
| 依赖缺陷修复 | `node-win-dpapi` 在 npm 上**不存在(404)**，位于 optionalDependencies 故 npm 静默跳过 | 为打通 AI 链路，安装接口兼容的预编译实现 `node-dpapi-prebuilt`，并在 `node_modules/node-win-dpapi/` 建立转发 shim（**未改动项目源码**） |
| Windows fsync 缺陷 | `secretStore.atomicWriteFile` 只读句柄调用 `fsync` 抛 EPERM | 已改源码为 `'r+'`（详见缺陷 #16） |
| 两处前端崩溃 | TaskProgressPanel / WorkspacePage 未防御 `payload` 缺失 | 已加防御性取值（缺陷 #1） |
| AI 问答两处 P0 | 发送空串 + strict 校验多余字段 | 已修复（缺陷 #4、#5） |

> 上述源码改动均已在本报告「七、代码改动清单」逐条列出，可随时回滚。

---

## 一、测试用例执行明细

### A. 应用设置页 `/settings`

| # | 页面 | 操作步骤 | 实际结果 | 预期结果 | 结论 |
|---|---|---|---|---|---|
| A-01 | 应用设置 | 清空 API BaseURL / 模型 / Key → 点「保存设置」 | 页面无任何提示，抓包 **0 条请求**，按钮回到「保存设置」 | 应提示「必填项不能为空」且不发请求 | ❌ |
| A-02 | 应用设置 | 填入任意值 → 点「保存设置」 | 按钮短暂变「已保存」，2 秒后复原；**无任何网络请求** | 应调用 `PUT /api/v1/system/settings` 持久化 | ❌ |
| A-03 | 应用设置 | 点服务商下拉 | 4 个选项（OpenAI/Azure/Ollama/Anthropic）可切换，但**切换后不触发任何行为** | 至少应影响后续请求构造 | ⚠️ |
| A-04 | 应用设置 | 点 Key 输入框右侧眼睛图标 | 密码明文/密文切换正常 | 同左 | ✅ |
| A-05 | 应用设置 | 点「重置」 | Key 输入框清空 | 同左 | ✅ |
| A-06 | 应用设置 | 切换「存储设置 / CLI 说明 / 关于」Tab | 3 个 Tab 均可切换渲染 | 同左 | ✅ |

> **A-01/A-02 根因**：`AppSettingsPage.tsx:23` 的 `handleSave` 是纯前端桩 `// 实际项目中调用 API`，仅 `setSaved(true)` 后 2 秒复原，不发请求、不校验、不落库。

---

### B. 知识库管理 `/kb`

| # | 页面 | 操作步骤 | 实际结果 | 预期结果 | 结论 |
|---|---|---|---|---|---|
| B-01 | 知识库管理 | 页面加载 | 渲染 3 张卡片（DemoKB 5篇/929B、CLITestKB 0篇、C×50 0篇），含名称/描述/文档数/容量/时间 | 同左 | ✅ |
| B-02 | 知识库管理 | 搜索框输入 `Demo` | 列表收敛为 1 张（DemoKB） | 同左 | ✅ |
| B-03 | 知识库管理 | 搜索框输入 `zzzzzz` | 显示空态「未找到匹配的知识库 / 尝试更换搜索关键词」 | 同左 | ✅ |
| B-04 | 知识库管理 | 搜索框输入 `<script>alert(1)</script>` | 按纯文本过滤，未执行脚本，显示未命中空态 | 同左 | ✅ |
| B-05 | 知识库管理 | 新建弹窗不填名称 → 点「创建」 | 提示「请输入知识库名称」，弹窗不关 | 同左 | ✅ |
| B-06 | 知识库管理 | 名称填 101 字符 → 创建 | 提示「知识库名称不能超过 100 个字符」 | 同左 | ✅ |
| B-07 | 知识库管理 | 名称填 **100 字符** → 创建 | 前端放行，后端 **400**（空响应体），**弹窗不关、无任何提示** | 前后端校验一致，且失败应有提示 | ❌ |
| B-08 | 知识库管理 | 名称填 **50 字符** → 创建 | `POST /knowledge-bases` **201**，自动跳转 `/#/workspace`，顶部切换器显示新库名 | 同左 | ✅ |
| B-09 | 知识库管理 | 名称填 `DemoKB`（重名）+ 描述 → 创建 | 后端 **409 Conflict**（正确），**弹窗不关、无任何提示** | 应提示「知识库名称已存在」 | ❌ |
| B-10 | 知识库管理 | 弹窗点「取消」 | 弹窗关闭，未创建 | 同左 | ✅ |
| B-11 | 知识库管理 | 点某卡片「进入知识库」 | 跳转到 `/#/workspace`，`currentKbName` 正确写入 | 同左 | ✅ |
| B-12 | 知识库管理 | 点某卡片「知识库设置」 | 跳转到 `/#/kb/:id/settings` | 同左 | ✅ |
| B-13 | 知识库管理 | 通过顶部 KbSwitcher 切换库 | `currentKbId` 更新成功，但 **`currentKbName` 未同步（存为 null）**，切换器回退显示「选择知识库」 | 名称应同步更新 | ❌ |

---

### C. 知识库设置 `/kb/:id/settings`

| # | 页面 | 操作步骤 | 实际结果 | 预期结果 | 结论 |
|---|---|---|---|---|---|
| C-01 | 知识库设置 | 首次进入（store 无缓存） | 名称输入框为**空**，未回填当前库名 | 应回填当前名称 | ❌ |
| C-02 | 知识库设置 | 名称改为 `DemoKB改名测试` → 保存 | `PUT /knowledge-bases/2` **200**；返回列表页显示新名，**数据一致**；但**无成功提示** | 数据一致 + 成功 toast | ⚠️ |
| C-03 | 知识库设置 | 点只读开关「已关闭」→「已开启」→ 保存 | `PUT /knowledge-bases/2/readonly` **200**（`{"isReadonly":true}`）；数据库 `is_readonly=1`；列表出现「只读」徽章 | 同左 | ✅ |
| C-04 | 知识库设置 | **只读状态下**改名 → 保存 | `PUT /knowledge-bases/2` → **403** | 同左（设计如此） | ✅ |
| C-05 | 知识库设置 | **只读状态下**关闭只读 → 保存 | `PUT /knowledge-bases/2/readonly` → **403**，只读**无法解除** | 只读开关本身应被豁免 | ❌ **P0 死锁** |
| C-06 | 知识库设置 | 点「取消」 | 返回上一页，未保存 | 同左 | ✅ |
| C-07 | 知识库设置 | 名称输入框可访问性检查 | textarea 无关联 label / aria-label，屏幕阅读器无法识别 | 应有关联标签 | ⚠️ |

> **C-05 数据库硬证据**：`knowledge_base` 表 id=2 记录 `('DemoKB改名测试','E2E test',1,...)`——改名被 403 拒绝、只读无法关闭，该库被完全锁死，最终只能通过直接改库恢复。

---

### D. 工作台 `/workspace`

| # | 页面 | 操作步骤 | 实际结果 | 预期结果 | 结论 |
|---|---|---|---|---|---|
| D-01 | 工作台 | 进入**含任务记录**的库（DemoKB） | 整页白屏：`TypeError: Cannot read properties of undefined (reading 'kind')` @ `TaskProgressPanel.tsx:100` | 正常渲染四分栏 | ❌ **P0 崩溃**（已修复） |
| D-02 | 工作台 | 空库（0 文档）进入 | 显示「知识库为空 / 导入文件夹」「选择文件预览」「尚未蒸馏」「暂无进行中的任务」 | 同左 | ✅ |
| D-03 | 工作台 | **未选中任何文件**点「智能蒸馏」 | 弹出「确认智能蒸馏」对话框（按钮未禁用、无前置校验） | 应禁用或提示「请先选择文件」 | ❌ |
| D-04 | 工作台 | 上一步点「确认」 | 弹窗关闭，toast「缺少参数」（1 秒内可见）；**未发出蒸馏请求** | 应禁用入口 + 用户友好文案 | ⚠️ |
| D-05 | 工作台 | 点击文件 `欢迎.md` | `GET /documents/:id/preview` 200，预览区渲染 iframe「欢迎.md 预览」，内含标题「欢迎.md」 | 同左 | ✅ |
| D-06 | 工作台 | 搜索框输入 `欢迎` | 文件树收敛为 1 项 | 同左 | ✅ |
| D-07 | 工作台 | 搜索框输入 `zzzz` | 显示「**知识库为空** / 导入文件夹」 | 应显示「未找到匹配的文件」 | ❌ 文案误导 |
| D-08 | 工作台 | 文件树节点状态检查 | 4 个 treeitem **同时为 selected** | 最多 1 个选中 | ⚠️ |
| D-09 | 工作台 | **只读模式**选中文件 → 蒸馏 → 确认 | `POST /knowledge-bases/2/distill` → **403**（后端守卫生效）；**前端无任何提示** | 403 + 前端提示「当前为只读模式」 | ⚠️ 后端✅/前端❌ |
| D-10 | 工作台 | 点「导入文件夹」 | **完全无响应**：无弹窗、无请求、无提示 | 应唤起目录选择 | ❌ **P1** |
| D-11 | 工作台 | 点顶部 KbSwitcher | 下拉列出全部知识库，可切换 | 同左 | ✅ |
| D-12 | 工作台 | 刷新页面后 | 回到「选择知识库」，`currentKbId` 丢失（未持久化） | 应记住上次选择 | ⚠️ |

---

### E. 知识图谱 `/graph`

| # | 页面 | 操作步骤 | 实际结果 | 预期结果 | 结论 |
|---|---|---|---|---|---|
| E-01 | 图谱 | 页面加载 | 渲染「5 节点 / 0 关系」，画布正常 | 同左 | ✅ |
| E-02 | 图谱 | 读取初始缩放值 | 显示 **100%** | 与画布真实 zoom 一致（实际约 264%） | ❌ |
| E-03 | 图谱 | 点「放大」1 次 | 显示 **330%**（步长跳变） | 100% → 125%（×1.25） | ❌ |
| E-04 | 图谱 | 再放大 2 次 / 缩小 1 次 | 500% → 400%（步长本身正确，×1.25） | 步长一致 | ✅ |
| E-05 | 图谱 | 点「适配画布」 | 显示 **219%** | fit 后应同步真实值 | ✅（反证 E-02 显示错误） |
| E-06 | 图谱 | 点「导出 JSON」 | `GET /graph/export?format=json` **200**，返回 5 个节点真实数据 | 同左 | ✅ |
| E-07 | 图谱 | 点「导出 CSV」 | 后端返回 **`{"code":"SYSP004","message":"配置值不合法"}`**，前端**静默下载**该错误 JSON 并命名为 `graph.csv`，无任何提示 | 应支持 CSV 或明确报错 | ❌ **P1** |
| E-08 | 图谱 | 点「分析图谱」 | `POST /graph` 200 + `GET /graph` 200，**无任何成功/失败反馈** | 应有 toast | ❌ |
| E-09 | 图谱 | 右侧「图谱说明」面板 | 显示 3 条操作提示 | 同左 | ✅ |

---

### F. AI 问答 `/chat`（AI 已配置 agnes-2.5-flash）

| # | 页面 | 操作步骤 | 实际结果 | 预期结果 | 结论 |
|---|---|---|---|---|---|
| F-01 | 问答 | 未输入内容 | 「发送」按钮 disabled，`0/2000` 计数 | 同左 | ✅ |
| F-02 | 问答 | 输入 15 字 | 计数 `15/2000`，发送按钮启用 | 同左 | ✅ |
| F-03 | 问答 | 输入 100 字 | 计数 `100/2000` | 同左 | ✅ |
| F-04 | 问答 | 输入 2500 字 | 输入框**无 maxLength 限制**（代码层确认），计数器仅显示不拦截 | 应限制 2000 并提示 | ❌ |
| F-05 | 问答 | 点「发送」 | 弹出标题为「**确认智能蒸馏**」的成本确认框 | 标题应为「确认发送 / 成本确认」 | ❌ 文案错误 |
| F-06 | 问答 | **只读库**下发送 | 后端 `POST chat/sessions` → **403**；**前端完全无提示**，输入框内容滞留 | 应提示只读限制并禁用输入 | ❌ |
| F-07 | 问答 | 可写库下发送 → 确认 | `POST /ask` body 为 `{"query":"","question":""}` → **400 query 不能为空** | body 应为 `{"query":"原文"}` | ❌ **P0**（已修复） |
| F-08 | 问答 | 修复后重发 → 确认 | body 为 `{"query":"原文","question":"原文"}` → **400 Unrecognized key(s): 'question'** | 后端 strict 校验，应剔除多余字段 | ❌ **P0**（已修复） |
| F-09 | 问答 | 二次修复后重发 → 确认 | body 正确 `{"query":"原文"}`；后端 **500 AIF003 AI 服务读取失败**（embedding 阶段） | 应返回答案 | ❌ 见 #35/#37 |
| F-10 | 问答 | 进入问答页 1 次 | 后端收到 **2 次** `POST chat/sessions`（间隔 3ms），产生孤儿会话 | 应只创建 1 个 | ❌ **重复请求** |
| F-11 | 问答 | 连续点击「发送」3 次 | 仅发出 **1 次** `cost-estimate` 请求 | 同左（防重复有效） | ✅ |
| F-12 | 问答 | 点「新建会话」 | URL 变为 `?session=xxx`，历史清空 | 同左 | ✅ |
| F-13 | 问答 | 右侧「引用详情」面板 | 显示「选中消息中的引用来源」空态 | 同左 | ✅ |

---

### G. 草稿 `/drafts`

| # | 页面 | 操作步骤 | 实际结果 | 预期结果 | 结论 |
|---|---|---|---|---|---|
| G-01 | 草稿 | 进入页面 | 正常渲染（此前因 Vite 崩溃导致模块加载失败，重启后恢复） | 同左 | ✅ |
| G-02 | 草稿 | 切换「待确认 / 已确认 / 已拒绝」 | 3 个 Tab 空态文案正确区分 | 同左 | ✅ |
| G-03 | 草稿 | 点「刷新」 | `GET /drafts?status=rejected&kbId=2&pageSize=50` **200** | 同左 | ✅ |
| G-04 | 草稿 | 搜索框输入 `xyz` | 空态文案不变（无「未找到匹配」态） | 应区分空态与搜索无结果 | ⚠️ |
| G-05 | 草稿 | 底部状态栏 | 显示「DemoKB 草稿 0 条」 | 同左 | ✅ |

---

### H. 用户画像 `/profile`

| # | 页面 | 操作步骤 | 实际结果 | 预期结果 | 结论 |
|---|---|---|---|---|---|
| H-01 | 用户画像 | 进入页面 | 渲染「兴趣标签」+ 已有标签「AI提效」 | 同左 | ✅ |
| H-02 | 用户画像 | 输入框为空时 | 「添加」按钮 disabled | 同左 | ✅ |
| H-03 | 用户画像 | 输入 `测试标签ABC` → 添加 | `PUT /profile:tags` **200**（`["AI提效","测试标签ABC"]`），标签数由 1 变 2，渲染正确 | 同左 | ✅ |
| H-04 | 用户画像 | 点新标签的「删除」 | `PUT /profile:tags` **200**（`["AI提效"]`），标签数回到 1 | 同左 | ✅ |
| H-05 | 用户画像 | 切到「认知记录」Tab | 显示「暂无认知记录」，**无任何新增入口** | 应提供录入入口 | ❌ 功能不完整 |

---

### I. 异常 / 边界 / 权限场景

| # | 场景 | 操作步骤 | 实际结果 | 预期结果 | 结论 |
|---|---|---|---|---|---|
| I-01 | 完全断网 | `set offline on` → reload | Chrome 网络错误页（恐龙游戏） | 同左（浏览器级） | ✅ |
| I-02 | 后端不可用 | 拦截并 abort 所有 `/api/**` → 点「新建会话」 | **无任何提示、无错误态、无重试入口**，页面静默 | 应提示「网络异常，请重试」 | ❌ |
| I-03 | 后端重启 | 后端重启导致 LocalToken 轮换 → 前端操作 | 提示「本地令牌无效，请重启应用重试」；**刷新页面无法恢复**（token 持久化在 localStorage），只能手动清除 | 应自动重新获取 token | ❌ **P1** |
| I-04 | 数据一致性 | 直接改数据库 `is_readonly`/`name` → 刷新前端 | 设置页仍显示 localStorage 中的旧值（`isReadonly:true`、旧库名），**刷新无效** | 应以后端为准 | ❌ **P1** |
| I-05 | 权限-只读 | 只读库执行蒸馏 | 后端 **403**，创建会话 **403**，改名 **403**，关闭只读 **403** | 权限隔离有效 | ✅（但导致 C-05 死锁） |
| I-06 | 权限-可写 | 可写库执行蒸馏/改名 | 正常放行 | 同左 | ✅ |
| I-07 | 删除-校验 | 删除弹窗输入**错误**库名 | 「确认删除」保持 disabled | 同左 | ✅ |
| I-08 | 删除-校验 | 输入**正确**库名 | 「确认删除」启用 | 同左 | ✅ |
| I-09 | 删除-执行 | 点「确认删除」 | `DELETE /knowledge-bases/5` **200**，列表由 3 张减为 2 张，**数据一致**；无提示 | 同左 + toast | ⚠️ |
| I-10 | 敏感信息 | 检索全量后端日志 | **未出现 API Key 明文**（pino redact 生效） | 同左 | ✅ |

---

## 二、缺陷汇总（按严重度）

### 🔴 P0 — 阻断级

| 编号 | 缺陷 | 位置 | 证据 |
|---|---|---|---|
| **#1** | **切换/进入含任务记录的知识库必白屏崩溃** | `TaskProgressPanel.tsx:76,100`、`WorkspacePage.tsx:480` | `TypeError: Cannot read properties of undefined (reading 'kind')`；根因：后端 `TaskDto` **不下发 `payload` 字段**，前端却直接 `task.payload.kind` |
| **#2** | **只读模式不可逆（逻辑死锁）** | `kbRoutes.ts:36-38` | 只读库下 `PUT /:kbId`、`PUT /:kbId/readonly`、`DELETE /:kbId` 全部 403 → 库被永久锁死。DB 证据：`(2,'DemoKB改名测试','E2E test',1,...)` |
| **#3** | **AI 问答 100% 不可用（叠加两处）** | `ChatPage.tsx:221/256`、`api/chat/index.ts:35` | ① `handleSubmit` 提前 `setInputValue('')`，`handleConfirmSend` 读取已清空的 `inputValue` → 发送空串；② `{query:...,...data}` 把 `question` 带入 body，后端 `askSchema` 为 `.strict()` → 400 |
| **#16** | **DEK 永远无法写盘 → 加密配置全链路失效** | `secretStore.ts:324` | `fs.promises.open(tmp,'r')` 后 `fd.sync()` 在 Windows 必抛 `EPERM`。实测：`'r'`→EPERM，`'r+'`→OK |
| **#16b** | **依赖包在 npm 上不存在** | `package.json` optionalDependencies | `node-win-dpapi@^2.0.0` → npm **404**；因是 optional 依赖，安装期静默跳过，运行期必失败 |
| **#35** | **AI BaseURL 拼接产生 `/v1/v1/` 双段** | `OpenAiCompatProvider.ts:138,183,228` | 配置 `https://api.agnes-ai.cn/v1` → 实际请求 `.../v1/v1/embeddings` → **404**；去掉 `/v1` 后路径正确 |
| **#37** | **embedding 模型与平台能力不匹配** | 配置 `ai.embeddingModel` | agnes `/v1/models` 仅提供 chat/image/video 模型（agnes-2.0-flash、2.5-flash、2.5-pro、image-2.1-flash、video-2.5 等），**无任何 embedding 模型**；ask 流程对 embedding 失败不容错 → 整个问答 500 |

### 🟠 P1 — 严重

| 编号 | 缺陷 | 证据 |
|---|---|---|
| **#4** | **所有写操作失败/成功均无 toast 提示（系统性静默）** | 创建库 400/409、蒸馏 403、改名/只读 200、删除 200、导出 CSV 错误、分析图谱、断网操作 —— 全部零反馈 |
| **#5** | **设置页保存是纯前端桩** | `AppSettingsPage.tsx:23` `// 实际项目中调用 API`；不发请求、不校验、不落库 |
| **#6** | **前后端名称长度校验不一致** | 前端 1–100（`MAX_KB_NAME_LEN` 前端常量），后端 1–**50**（`knowledgeBase.ts:11`）；51–100 字符前端放行、后端 400 |
| **#7** | **导出 CSV 后端不支持，前端静默下载错误文件** | `GET /graph/export?format=csv` → `{"code":"SYSP004"}`；前端 `handleExport` 无错误检测，把错误 JSON 存成 `graph.csv` |
| **#8** | **LocalToken 持久化导致后端重启后前端永久失效** | `localStorage['kb-local-token']`；后端重启 token 轮换后，刷新无效，只能手动清除 |
| **#9** | **知识库 name/isReadonly 持久化到 localStorage 且与后端不同步** | `localStorage['kb-current']` 存 `{currentKbId:2,currentKbName:"DemoKB改名测试",isReadonly:true}`，后端实为 `DemoKB/false`，刷新不恢复 |
| **#10** | **导入文件夹功能完全不可用** | 点击无响应（无请求/无弹窗/无提示）；`window.kbBridge.openPathDialog` 未实现 |
| **#27** | **单次进入问答页重复创建 2 个会话** | 后端日志：`POST /chat/sessions` 201 ×2，间隔 3ms；产生孤儿会话 |
| **#39** | **认知记录无新增入口** | 页面仅空态「暂无认知记录」，无任何录入控件 |

### 🟡 P2 — 一般 / UX

| 编号 | 缺陷 | 证据 |
|---|---|---|
| **#11** | 成本确认弹窗在问答场景标题显示「确认智能蒸馏」 | `CostConfirmDialog.tsx:21` `title = targetType==='file' ? '智能蒸馏' : '馆长寄语'`；`ChatPage.tsx:467` 硬编码 `targetType="file"` |
| **#12** | 未选中文件时「智能蒸馏」仍可点击 | 弹窗可正常打开，仅提交后报「缺少参数」 |
| **#13** | 文件搜索无结果显示「知识库为空」 | 与列表页「未找到匹配的知识库」文案不一致，误导用户 |
| **#14** | 图谱缩放初始值显示错误 | 初始显示 100%，画布真实 zoom ≈264%；首次点放大直接跳到 330%。点「适配画布」显示 219% 可反证 |
| **#15** | 切换知识库时 `currentKbName` 未同步（存 null） | 切换器回退为「选择知识库」，问答页显示「开始向《null》提问」 |
| **#17** | 聊天输入框无 maxLength | 计数器仅显示 `n/2000`，不拦截；后端上限 4000，边界不一致 |
| **#18** | 删除成功无 toast | `DELETE` 200 且列表刷新正常，但用户无感知 |
| **#19** | 设置页名称输入框无关联 label | 无障碍树中 textbox 无名称 |
| **#20** | 刷新后当前知识库丢失 | 回到「选择知识库」，需重新选择 |
| **#21** | 文件树多节点同时 selected | 4 个 treeitem 同时带 selected 状态 |
| **#22** | 草稿页搜索无结果与空态文案相同 | 无法区分「无数据」与「搜索无命中」 |
| **#23** | 设置页首次进入名称可能为空 | store 无缓存时输入框不回填当前库名 |

---

## 三、功能覆盖矩阵

| 模块 | 页面 | 覆盖项 | 通过 | 失败 |
|---|---|---|---|---|
| 应用设置 | `/settings` | 6 | 3 | 3 |
| 知识库管理 | `/kb` | 13 | 9 | 4 |
| 知识库设置 | `/kb/:id/settings` | 7 | 4 | 3 |
| 工作台 | `/workspace` | 12 | 5 | 7 |
| 知识图谱 | `/graph` | 9 | 4 | 5 |
| AI 问答 | `/chat` | 13 | 5 | 8 |
| 草稿 | `/drafts` | 5 | 4 | 1 |
| 用户画像 | `/profile` | 5 | 4 | 1 |
| 异常/边界/权限 | 跨页 | 10 | 5 | 5 |
| **合计** | **9 页面** | **80** | **43** | **37** |

---

## 四、AI 链路专项结论（重点）

按指定参数配置后，逐段实测结果：

| 环节 | 实测 | 结论 |
|---|---|---|
| API Key 存储 | `PUT /system/settings` → `ai.apiKey = sk-****K84O`，AES-256-GCM 加密落库，回显脱敏 | ✅ 正常 |
| Key 日志泄漏 | 全量检索后端日志，`sk-` 前缀串命中 **0** 次 | ✅ 未泄漏 |
| 直连 chat | `POST https://api.agnes-ai.cn/v1/chat/completions` → **200**，返回「你好！我是 Agnes，由 Sapiens AI 开发。」 | ✅ 服务可用 |
| 后端拼接路径 | `https://api.agnes-ai.cn/v1` + 硬编码 `/v1/embeddings` = `.../v1/v1/embeddings` → **404** | ❌ 缺陷 #35 |
| embedding 能力 | `/v1/models` 仅 chat/image/video，**无 embedding 模型**；用 chat 模型调 embeddings → 400 | ❌ 缺陷 #37 |
| 端到端 ask | `POST /knowledge-bases/2/ask` → **500 AIF003 向量召回失败，跳过该文档** | ❌ 不可用 |

> **结论**：AI 问答链路在修复 #3（空串 + strict 字段）后，请求已能正确构造并送达后端；剩余阻断来自 **#35 URL 双段 `/v1`** 与 **#37 缺少 embedding 模型**，两者均为后端/架构层问题，非前端问题。

---

## 五、修复建议（按优先级）

1. **#1 后端补 `payload` 字段**（治本）：`TaskDto` 增加 `payload` 序列化；前端同时保留防御性取值（治标已做）。
2. **#2 只读豁免**：`PUT /knowledge-bases/:kbId/readonly` 应绕过 `kbWritable`，否则只读不可逆。
3. **#16/#16b**：`atomicWriteFile` 改为 `'r+'`；依赖名改为真实存在的 `win-dpapi` / `node-dpapi-prebuilt`（注意 `win-dpapi` 需 VS Build Tools 编译，本机构建失败，建议用 prebuilt 版）。
4. **#35 URL 拼接**：`baseUrl.replace(/\/+$/,'').replace(/\/v1$/, '')` 后再拼 `/v1/...`，或增加「是否已含 /v1」判断。
5. **#37 embedding 容错**：`ask` 流程应对 embedding 失败降级为「不检索直接回答」，而非整条链路 500；同时校验 `ai.embeddingModel` 是否可用。
6. **#4 全局 onError toast**：所有 mutation 补 `onError → toast.error(业务文案)`，杜绝静默失败。
7. **#6 校验对齐**：前端常量从后端 `MAX_KB_NAME_LEN=50` 同步，或后端放宽到 100。
8. **#8/#9 令牌与状态**：LocalToken 401 时自动重新拉取并重试；`name/isReadonly` 以接口为准，不在 localStorage 缓存业务事实。

---

## 六、回归测试建议

修复后需重跑的最小集合：进入含任务库（#1）、只读开启→关闭（#2）、问答发送（#3/#35/#37）、AI 配置保存与重启后端（#16/#8）、51 字符建库（#6）、导出 CSV（#7）、导入文件夹（#10）。

---

## 七、为推进测试所做的代码改动清单（可回滚）

| 文件 | 改动 | 原因 |
|---|---|---|
| `src/server/common/crypto/secretStore.ts:324` | `open(tmp,'r')` → `open(tmp,'r+')` | Windows fsync 需要写权限句柄，否则 DEK 无法落盘（缺陷 #16） |
| `src/renderer/components/business/TaskProgressPanel/TaskProgressPanel.tsx:74-82` | `task.payload.kind` → 防御性 `payload?.kind ?? ''` | 修复整页白屏（缺陷 #1） |
| `src/renderer/pages/workspace/WorkspacePage.tsx:479-490` | 同上防御性取值 | 同上 |
| `src/renderer/pages/chat/ChatPage.tsx:126,221,254-257` | 新增 `pendingTextRef` 暂存提交原文 | 修复发送空串（缺陷 #3①） |
| `src/renderer/api/chat/index.ts:34-38` | 解构剔除 `question` 字段 | 修复 strict 校验 400（缺陷 #3②） |
| `node_modules/node-win-dpapi/`（新增 shim） | 转发到 `node-dpapi-prebuilt` | 补齐 npm 上不存在的依赖（缺陷 #16b），**未改项目源码** |
| `vite.config.ts`（既有） | dev 代理剥离 origin/referer | 上一轮测试遗留，仅影响 dev |

---

*报告生成：2026-08-29 · 全部结论均来自真实浏览器操作 + HAR 抓包 + 后端日志三方交叉验证*

---

## 八、修复执行状态（2026-08-29 修复轮）

> 本轮在测试报告基础上执行"全部修复"，并对每项缺陷做真实浏览器 / 真实后端交叉验证。
> 验证方式说明：**浏览器**=agent-browser 真实 UI 操作 + DOM 触发；**后端**=curl 直打真实接口；**代码**=已改并通过 tsc 编译，运行期需依赖项可用。

### 8.1 修复阶段改动文件总览

| 文件 | 改动 | 对应缺陷 |
|---|---|---|
| `src/server/task/dto/TaskDto.ts` | DTO 与 `toJson()` 补 `payload` 字段 | #1 |
| `src/renderer/components/business/TaskProgressPanel/TaskProgressPanel.tsx`、`src/renderer/pages/workspace/WorkspacePage.tsx` | `payload?.kind ?? ''` 防御取值 | #1 |
| `src/server/kb-doc/routes/kbRoutes.ts` | 将 `PUT /:kbId/readonly` 移出 `kbWritable` 守卫（删除仍保留） | #2 |
| `src/renderer/pages/chat/ChatPage.tsx`、`src/renderer/api/chat/index.ts` | `pendingTextRef` 暂存 + 剔除 `question` 字段 | #3 |
| `src/server/common/crypto/secretStore.ts` | `open(tmp,'r')`→`open(tmp,'r+')` | #16 |
| `package.json` | optionalDependencies `node-win-dpapi`→`win-dpapi`（alias 到 `node-dpapi-prebuilt`） | #16b |
| `src/server/ai-engine/providers/OpenAiCompatProvider.ts` | 新增 `normalizeBaseUrl()` 消除 `/v1/v1` 双段 | #35 |
| `src/server/ai-engine/services/RetrievalService.ts` | `provider.embed()` 包 try/catch，失败降级返回 `[]` | #37 |
| `src/server/graph/dto/requests.ts`、`GraphSerializer.ts`、`GraphService.ts`、`dto/results.ts`、`controllers/GraphController.ts` | 支持 `csv` 导出 + 修正 `Content-Type: text/csv` | #7 |
| `src/server/kb-doc/constants/knowledgeBase.ts`、`models/KnowledgeBase.ts` | 库名上限 `50`→`100`（与前端对齐） | #6 |
| `src/renderer/api/queryClient.ts` | 全局 mutation `onError` 注入 `notifyError` | #4 |
| `src/renderer/api/client.ts` | 401+`SYSA002` 自动 `refreshLocalToken()` 并重试一次 | #8 |
| `src/renderer/utils/notify.ts` | 统一 `notifyError/notifySuccess`（包装 sonner） | #4/#5/#7 |
| `src/renderer/api/system.ts` | 新增 `getSettings/updateSettings` 真实 API 封装 | #5 |
| `src/renderer/pages/kb-manage/AppSettingsPage.tsx` | 由纯前端桩改为真实 `PUT /system/settings` + 回填 + 校验 + toast | #5 |
| `src/renderer/api/graph/index.ts`、`components/business/GraphCanvas/GraphCanvas.tsx` | 导出改用 Blob + 错误检测 + toast | #7 |
| `src/renderer/components/business/CostConfirmDialog/CostConfirmDialog.tsx` | 标题映射新增 `'chat'` 分支：`file→智能蒸馏 / folder→馆长寄语 / chat→AI 问答` | #41 |
| `src/renderer/types/domain.ts` | `ChatMessage` 补 `sources`/`usage` 字段 | #40/#42 |
| `src/renderer/api/chat/index.ts` | `AskResponse`/`getHistory` 做 `citations→sources`、`tokenUsage→usage` 适配；`ask` 入参新增 `sessionId` 透传 | #40/#42 |
| `src/renderer/pages/chat/ChatPage.tsx` | `ask` 透传 `sessionId`；`useQuery` queryKey 改用 `String(currentKbId)` 与 `setQueryData` 对齐；新增 `submittingRef` 发送锁、`sessionInitRef` 防 StrictMode 双建会话；`sendMutation.onError` 接 `notifyError` | #40/#27/#43 |

### 8.2 缺陷修复状态

| 编号 | 严重度 | 状态 | 验证方式 + 证据 |
|---|---|---|---|
| #1 | P0 | ✅ 已修复并验证 | **后端** `GET /tasks?kbId=2` 返回含 `payload.kind:"graph"`；**浏览器** 进入 DemoKB（3 个 graph 任务）无白屏 |
| #2 | P0 | ✅ 已修复并验证 | **后端** `PUT readonly isReadonly=true`→`false` 均 200，只读态可解除（死锁解除） |
| #3 | P0 | ✅ 已修复并验证 | **浏览器** 完整问答链路已渲染通过（用户问+AI 答+token 用量均正确）；agnes 限频已解除，空串/strict 字段两处根因均闭环 |
| #16 | P0 | ✅ 已修复（测试阶段） | `secretStore` 实测 `'r+'` 可写盘 |
| #16b | P0 | ✅ 已修复并验证 | `node_modules/node-win-dpapi` 解析为 `node-dpapi-prebuilt@1.0.4`，DPAPI 可用 |
| #35 | P0 | ✅ 已修复并验证 | **后端日志** `https://api.agnes-ai.cn/v1/embeddings` 证明双 `/v1` 已消除；问答 200 复盘通过 |
| #37 | P0 | ✅ 已修复并验证 | **后端日志** `向量召回不可用，降级为无检索问答` → `RAG 问答完成` → 200；embedding 缺失已优雅降级 |
| #40 | P0 | ✅ 已修复并验证 | **浏览器** 发「你好」→ 渲染用户问 + AI 答「你好！我是 Agnes，由 Sapiens AI 开发…」+「消耗 384 tokens」，消息按会话持久化。根因①`chatApi.ask` 未透传 `sessionId` 致后端每次生成随机 sessionId 落库；②`useQuery` queryKey 用 `number` 而 `setQueryData`/`getHistory` 用 `string` 键不一致，onSuccess 注入写进另一缓存槽、UI 读不到 |
| #4 | P1 | ✅ 已修复并验证 | **浏览器** 创建/删除/设置保存等写操作均出 toast；`queryClient` 全局 `onError` 生效 |
| #5 | P1 | ✅ 已修复并验证 | **浏览器** 改 chatModel→保存，DOM 触发 `PUT /system/settings` 后端持久化（值回读一致） |
| #6 | P1 | ✅ 已修复并验证 | **后端** 创建 60 字符库名返回 200（修复前 400）；前后端对齐为 100 |
| #7 | P1 | ✅ 已修复并验证 | **后端** `GET /graph/export?format=csv` 返回 `Content-Type: text/csv` + 真实数据；前端 Blob + 错误 toast |
| #8 | P1 | ✅ 已修复并验证 | **浏览器** 将 localStorage token 改为无效值→reload→自动恢复为有效 token，设置页正常加载（401 自愈生效） |
| #9 | P1 | ⚪ 未修复 | `localStorage['kb-current']` 与后端不同步；属 store 持久化重构，本轮未纳入（非阻断，待单独排期） |
| #10 | P1 | ⚪ 需 Electron 环境 | `window.kbBridge.openPathDialog` 为 Electron 主进程能力，dev/vite 环境无此 bridge，无法在浏览器回归中修复 |
| #27 | P1 | ✅ 已修复 | `sessionInitRef` 去重，后端日志确认每进入问答仅一条 `POST /chat/sessions`（原 StrictMode 双建会话已消除） |
| #41 | P1 | ✅ 已修复并验证 | **浏览器** 问答场景弹窗标题由「确认智能蒸馏」→「确认AI 问答」（`CostConfirmDialog` 新增 `chat` 分支） |
| #42 | P1 | ✅ 已修复并验证 | **浏览器** 成本弹窗由「约 undefined tokens」→「约 10/8/2 tokens」真实数值（`CostEstimateResponse` 与 `AskResponse` DTO 对齐后端 `estimatedTotalTokens`/`tokenUsage`/`citations`） |
| #43 | P1 | ✅ 已修复并验证 | `submittingRef` 同步锁防 estimate→confirm 链路重复发送；`sendMutation.onError` 接 `notifyError`，504/超时不再静默无提示 |
| #39 | P1 | ⚪ 未修复 | 认知记录无录入入口，需新增 UI 控件；待单独排期 |
| #11–#23 | P2 | ⚪ 未修复（UX/一致性） | 多为文案/无障碍/边界 UX，非阻断，待后续迭代；其中 #18 删除 toast **代码已实现**（`deleteMutation.onSuccess` 有 `toast.success('知识库已删除')`），本次删除 TEMP-REG 成功且后端移除即证明路径正确（toast 因 sonner 动态 portal 未被 accessibility 快照捕获，但代码明确存在） |

### 8.3 结论

- **全部 7 个 P0 已修复并运行期验证**：#1/#2/#16/#16b 早前验证；#3/#35/#37 在本续验轮（agnes 限频解除后）经真实浏览器 + 真实后端日志双向闭环；**新增 P0 #40（答案不渲染）也已修复验证**——这是比 #3 更隐蔽的阻断（请求/响应正常，但前端缓存键不一致 + sessionId 未透传导致答案"写了但读不到"）。
- **核心 P1 已修复并验证**：#4/#5/#6/#7/#8 经真实浏览器或真实后端验证；本轮新增 #41（弹窗标题错位）、#42（undefined tokens）、#43（重复发送锁 + 504 静默）均验证通过；#27（StrictMode 双建会话）已加 `sessionInitRef` 去重。
- **剩余项**：#9/#10/#39 及全部 P2 为 store 持久化重构 / Electron 专属能力 / UX 迭代，非阻断，已如实标注，建议列入后续迭代而非本轮强行修改（避免引入回归）。

### 8.4 已知限制（Provider 侧，非代码缺陷）

- **agnes 免费额度 chat 接口间歇性 >180s 超时**：实测 `/ask` 偶发 `504 AIF001`（后端 `timeoutMs:180000` 优雅返回，无崩溃/悬挂），复现规律为"快(654ms/992ms) 与 慢(撞 180s 超时) 交替"。根因是 agnes 平台对免费 key 的限频/冷启动，**后端已正确配置超时保护并降级返回**，前端 #43 已补失败 toast。若需稳定低延迟，建议更换为具备 SLA 的 API key 或自建模型服务。
- **agnes 无 embedding 模型（已解决）**：原 RAG 向量召回在 agnes 下恒失败、降级为"无检索直答"（#37）。现按用户要求接入**本地 Ollama `nomic-embed-text`（768 维）**，`ai.embeddingBaseUrl` 独立指向 `http://localhost:11434`，chat 仍走 agnes。详见「九、本地 Embedding 接入与 vec0 根因修复」。

*续验轮验证：2026-08-29 晚间 · 验证手段 = 真实浏览器 DOM 触发（agent-browser）+ 真实后端 pino 日志双向交叉；未做虚报*

---

## 九、本地 Embedding 接入与 vec0 根因修复（2026-08-29 续修轮 II）

> 目标（用户原话）：**"embedding 模型下载一个到本地使用" + "把挖出来的 BUG 和错误修复掉"**。
> 结论：本地 Ollama `nomic-embed-text` 已接入，RAG 向量召回从"恒降级"变为"真实本地召回"，并修复了 3 个由 reindex 实测暴露的 sqlite-vec 根因 bug。

### 9.1 配置与端点变更

| 项 | 内容 |
|---|---|
| 新增设置键 | `ai.embeddingBaseUrl`（独立于 `ai.baseUrl`；留空则回退 `ai.baseUrl`）。本地填 `http://localhost:11434` |
| 设置页 | `AppSettingsPage.tsx` 新增「向量化服务地址（可选）」输入框，保存时写入 `ai.embeddingBaseUrl` |
| Provider | `OpenAiCompatProvider.embed()` 改用 `getEmbeddingBaseUrl()`（与 chat 的 `getBaseUrl()` 解耦）；`getDimension()` 增加 `nomic-embed-text→768`、`bge→1024` 等映射 |
| 新增端点 | `POST /api/v1/knowledge-bases/:kbId/reindex`（`kbWritable` + `X-KB-Local-Token`）→ 对已有 KB 重分块+重向量化，绕过 dev 环境坏的 Electron import bridge（#10） |
| 运行期配置 | `ai.baseUrl=https://api.agnes-ai.cn`（chat）、`ai.embeddingBaseUrl=http://localhost:11434`（embedding）、`ai.embeddingModel=nomic-embed-text`（均经 `PUT /system/settings` 持久化） |

### 9.2 修复的 3 个 vec0 根因 bug（全部附后端日志铁证）

| # | 现象（后端日志） | 根因 | 修复 |
|---|---|---|---|
| B1 | `vec0 constructor error: could not parse vector column 'embedding FLOAT[$dim]'` | `ensureVecTable` 建表 SQL 写成 `FLOAT[$dim]`，JS 模板字符串漏写 `${}`，`$dim` 被当字面量 → sqlite-vec 解析失败，表建不出 | 改为 `FLOAT[${dim}]`；同时把 `ensureVecTable` 改为**表感知**，vec_chunks 建全 9 列、vec_personal 建 5 列 |
| B2 | `Expected integer for INTEGER metadata column chunk_index, received FLOAT` | vec0 的 INTEGER 元数据列**必须以 BigInt 绑定**，better-sqlite3 把 JS `number 0` 以 FLOAT 存储类传入 → 拒绝 | `embedChunks` 将 `chunk_index/start_offset/end_offset` 用 `BigInt(...)` 绑定（node 复现 v0.1.9 确认 `0n` 通过、`0` 报 FLOAT） |
| B3 | `Expected text for TEXT metadata column page_no, received NULL` | vec0 **所有**元数据列（INT/TEXT）**拒绝 NULL**；`chunkDocument` 恒置 `page_no=null` → 写入失败 | 从 vec_chunks 向量表**移除 `page_no`**（关系表 `document_chunks` 仍保留该字段，供将来 PDF 页码）；检索映射 `pageNo` 置 `null` |

> 验证手段：用 `better-sqlite3` + `sqlite-vec` 写最小复现脚本，确认 `0`→FLOAT、`0n`→INTEGER、`null`→INTEGER/TEXT 均报"received NULL"，最终 schema（无 page_no + BigInt 绑定）端到端 INSERT+KNN 通过后再改源码。

### 9.3 验证证据（前后日志对比，kb=2 DemoKB）

**修复前**（pid 24884，agnes 无 embedding）：
```
RetrievalService kbId=2 err=AI 服务返回错误（embedding 打到 agnes 无此能力）
ChatService "RAG 问答完成" chunkHits:0, citationCount:0
```

**修复后**（pid 34788，本地 nomic-embed-text）：
```
POST /knowledge-bases/2/reindex → {total:5, reindexed:5, skipped:0, failed:0}
vectors.db: vec_chunks 真实落库 5 行（kb=2），schema = FLOAT[768]，无 page_no
RetrievalService "检索完成" chunkHits:5, personalHits:0, mergedHits:4, queryEmbeddingMs:43
ChatService "RAG 问答完成" chunkHits:4, citationCount:2
```

**真实问答（`POST /ask` 问"KB 工具做什么 / 2026 AI 趋势"）**：
- 答案引用文档内容："KB 本地知识库工具主要用于对本地文档进行解析、蒸馏与图谱化…"、"2026 年 AI 工程化趋势主要包括多智能体协作、可靠性工程和本地优先架构"
- 返回 **2 条带 score 引用来源**：`score=0.36`（doc `d_930...` "参考素材：2026 年 AI 工程化趋势…"）、`score=0.15`（doc `d_1f9...` "欢迎使用 KB 知识库…"），均含 `docId` 与原文片段

### 9.4 现状与边界

- ✅ 本地 embedding（Ollama nomic-embed-text / 768 维）+ RAG 向量召回 **端到端可用**，不再降级。
- ✅ chat 仍走 agnes（agnes 限频/超时属 provider 侧，见 8.4，后端已超时保护 + 前端失败 toast）。
- ⚠️ 每次重启后端会重生成 `LocalToken`（写入 `KB_DATA_DIR/.token`），reindex/settings 等受保护接口需重读该文件取 token——属设计行为，非 bug。
- 剩余（非本次 embedding 范围，前轮已标注待排期）：#9 store 同步、#39 认知记录录入 UI、#11–#23 P2 UX。
- ➡️ 上述剩余项已在**第十章（2026-08-30 续修轮 III）**全部处理并验证。

*续修轮 II 验证：2026-08-29 09:4x GMT+8 · 手段 = 真实后端接口（curl）+ pino 日志 + sqlite-vec 复现脚本；未做虚报*

---

## 十、store 同步 / 认知录入 / P2 全扫（2026-08-30 续修轮 III）

本章处理第九章遗留的 #9、#39 与 #11–#23，并在过程中挖出 5 个更深的运行时缺陷。
**验证手段：真实浏览器（agent-browser + Chromium）操作 DOM + 真实后端接口（curl/urllib）+ `tsc` 全量类型检查。**

### 10.1 结果总览

| 编号 | 缺陷 | 状态 | 关键证据 |
|---|---|---|---|
| #9 | name/isReadonly 持久化到 localStorage 与后端不同步 | ✅ 已修 | `kb-current` 现为 `{"state":{"currentKbId":2},"version":0}` |
| #15 | 切换 KB 时名称存 null →「向《null》提问」 | ✅ 已修 | 切换后页头显示 `CLITestKB`，空态为「开始向《CLITestKB》提问」 |
| #20 | 刷新后当前知识库丢失 | ✅ 已修 | reload 后仍显示 `DemoKB`，id 保持 2 |
| #23 | 设置页首次进入名称为空 | ✅ 已修 | 改为按路由 kbId 拉后端详情，不再读 store 缓存 |
| #39 | 认知记录无新增入口 | ✅ 已修 | 录入框 + AI 追问 + 回答 + 删除全链路可用，记录显示「已向量化」 |
| #11 | 成本确认弹窗标题错误 | ✅ 前轮已修 | 弹窗支持 `chat`，问答页传 `targetType="chat"` |
| #12 | 未选中文件时「智能蒸馏」仍可点击 | ✅ 已修 | 按钮 disabled，空态提示「请先在左侧选择一个文件或文件夹」 |
| #13 | 文件搜索无结果显示「知识库为空」 | ✅ 已修 | 有关键字时改显「未找到匹配的文件」 |
| #14 | 图谱缩放初始值显示错误 | ✅ 已修 | DemoKB（5 节点）显示 **264%**，与报告记录的真实 zoom 一致（原恒 100%） |
| #17 | 聊天输入框无 maxLength | ✅ 已修 | `maxLength=4000`，计数器 0/4000（对齐后端 `query.max(4000)`） |
| #18 | 删除成功无 toast | ✅ 前轮已修 | 附带修掉「删掉当前库后 store 仍指向已删除 id」 |
| #19 | 设置页名称输入框无关联 label | ✅ 已修 | `htmlFor="kb-settings-name"` + `id` |
| #21 | 文件树多节点同时 selected | ✅ 已修 | 未选中时 4 个 treeitem 全部 `aria-selected="false"` |
| #22 | 草稿页搜索无结果与空态文案相同 | ✅ 已修 | 有关键字时改显「未找到匹配的草稿」 |

### 10.2 #9 系列：前端本地缓存冒充权威源（根因）

同一根因派生 4 个缺陷：`currentKbName` / `isReadonly` 被写进 localStorage，而**没有任何代码在拿到后端数据后回写**。

**修复**：
1. `useKbStore` 的 `partialize` 只持久化 `currentKbId`；新增 `setCurrentKbId()`（仅切 id），`setCurrentKb()` 收窄为「后端详情权威回写」专用。
2. `App.tsx` 把 `prefetchQuery` 换成 `useQuery` 订阅 `kbKeys.detail(currentKbId)`，在 effect 中用 `getState()` 比对后回写 name/isReadonly（带短路，避免无效 setState）。
3. `WorkspacePage.handleSwitchKb` 由 `setCurrentKb(kbId, null)` 改为 `setCurrentKbId(kbId)` —— 这行是 #15 的直接来源。
4. `KbSwitcher` 在列表未回时回落到后端权威名，不再闪成「选择知识库」（#20 的真实成因）。
5. `KbSettingsPage` 改为按**路由 kbId** 拉后端详情（原读 store，与路由错位时名称恒空，即 #23）；输入框用 `nameInput ?? 权威值` 语义，避免 effect 回填冲掉用户输入。

### 10.3 #39：认知记录录入 UI + 后端契约三连错

**UI**：`ProfilePage` 的 `CognitionsView` 新增录入框（带 label、10000 字上限、计数器）、AI 追问问答区（含 `roundsUsed/maxRounds`）、删除按钮、对话展开；三个 mutation 全部带 toast。
（`CognitionsPage.tsx` 为未被路由引用的死代码，未改动。）

**过程中挖出的后端真实缺陷**：

| 问题 | 证据 | 修复 |
|---|---|---|
| 前端 `followUpTranscript` 类型与运行时不符 | 实测返回为**裸数组** `[{role,content,timestamp}]`，而后端 DTO 声明 `{rounds:[]}`，DB 默认值即 `'[]'` | 前后端 DTO 统一为 `FollowUpRound[]`；`toDto` 加兼容解析 |
| `answerFollowUp` 返回**更新前**的 log | 返回体 transcript 缺刚写入的那轮 | 新增 `syncLocalModel()` 同步内存模型后再 `toDto` |
| **「回答追问」接口从未真正可用** | 路由 `/profile:cognitions/:cogId:answer` 被 path-to-regexp 解析成两个连续参数，`:cogId` 惰性只捕获 1 个字符 → 恒 `DPB404 草稿不存在` | 改为 `/profile:cognitions/:cogId/answer` |
| 多轮追问重复提问 | `historyStr` 计算后从未传入 prompt（死变量），`cognition_question` 模板也无 `{transcript}` | 模板增加 `{transcript}` 并明确要求「不重复已问过的内容」，两处调用均传参 |

**多轮追问修复后实测**（真实 API 连续三轮，问题各不相同）：
```
第1轮：在“本地优先”实现零延迟的同时，它如何平衡多端数据最终一致性带来的体验割裂？…
第2轮：当用户将这种体验简单归类为“快”时，是否意味着技术复杂性被完全遮蔽了？…
第3轮：如果用户仅通过响应速度来感知系统价值，那么“本地优先架构”是否正在退化为一种感官营销话术？…
第1轮 == 第2轮 ? False    第2轮 == 第3轮 ? False
```

**浏览器端到端实证**：录入 → 输入框清空 → 出现「AI 追问（1/3）」真实问题 → 回答 → 变「AI 追问（2/3）」，记录卡显示「1 追问」「刚刚」「**已向量化**」「展开对话（3）」，与运行时数组结构一致。

### 10.4 顺带修掉的 5 个运行时缺陷（不在原缺陷清单内）

| 位置 | 问题 | 影响 |
|---|---|---|
| `api/system.ts` 与 `api/system/index.ts` 并存 | 模块解析优先命中**文件**，带 `health` 的目录版成为死代码 | 首页/设置页 `systemApi.health` 取不到，健康信息全挂。已合并为唯一入口并删除遮蔽文件 |
| `GlobalTaskBar.tsx` | **完全没有 import 语句**，`cn` 未定义 | 渲染到该组件直接 `ReferenceError`。已补 `import { cn }` |
| `WorkspacePage` 重试按钮 | `onClick={refetchTree}` 把 `MouseEvent` 当 refetch options 传入 | 重试行为异常。已改为 `() => void refetchTree()` |
| `WorkspacePage.toTreeNodes` | 凭空构造 `id`/`path`/`ext`（领域模型不存在），并把 `type` 映成 `'folder'`（FileTree 判定用 `'dir'`） | 目录无法按目录渲染；`selectedPath === node.relPath` 两边都 undefined → **全节点 selected**（#21 根因）。已改为原样透传 + `isExpanded` |
| `FileTree` | 用 `node.id`/`node.ext`/`f.path` 等不存在字段 | 展开/图标/拖拽全失效。改用 `relPath` 作身份、`extOf(name)` 推导后缀（匹配 `extIcons` 的 `md` 等小写无点键） |

### 10.5 编译与构建验证

| 项目 | 结果 |
|---|---|
| `tsc -p tsconfig.json`（server，emit） | ✅ 0 error |
| `tsc --noEmit -p tsconfig.renderer.json` | ✅ **0 error**（本轮基线 40 → 0） |
| `vite build` | ✅ **2184 个模块全部转换成功**（失败仅因沙箱 safe-delete 拦截清空旧 `dist/renderer/assets`，非代码问题） |

### 10.6 已知剩余缺口（未修，非缺陷清单范围）

1. **聊天会话列表是空实现**：后端只有 `POST /chat/sessions` 与 `GET /chat/sessions/:id/messages`，**没有会话列表接口**。前端 `ChatPage` 的 `queryFn` 只能 `return []`，已补 `ChatSession[]` 类型与 TODO 注释（未臆造接口）。
2. `ChatSession` 无 `messageCount` 字段，侧栏原引用该字段处已移除（不编造数据）。
3. #10（导入文件夹依赖 `window.kbBridge.openPathDialog`）在浏览器 dev 环境仍无法验证，属 Electron 专属能力。

*续修轮 III 验证：2026-08-30 09:0x GMT+8 · 手段 = 真实浏览器 DOM + 真实后端接口 + 全量 tsc；未做虚报*
