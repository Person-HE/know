# 认知内核模块（Cognitive Kernel）— 实现设计（业务思路 + 架构）

> 状态：**已实现**（2026-11-15：全链路落地 + 确定性端到端测试 7/7 + 完整构建验证）
> 范围：替代原项目「蒸馏 / 认知体系 / 个人画像」三块功能，蒸馏沉淀出"他这个人"，
> 使任何内容装载本模块内核即以他的逻辑产出，与他预期一致。**不是内容检索**。
> 本文是实现设计原稿；落地代码与设计稿的差异集中记录于文末「四、实现对照与偏差」。

---

## 一、现有三块功能的真实实现（已读代码，作为替换基线）

### 1.1 蒸馏 — `CognitionService`（`chat/cognition.py`）
- **业务思路**：交互式。
  - `capture(clue)`：把用户线索分类（CATEGORIES: experience/method/viewpoint/reasoning/summary；DOMAINS 十类）并生成一条追问。
  - `refine` / `followup`：多轮（REFINE_SYSTEM，goal ∈ boundary/evidence/phrasing/done）把线索访谈成完整认知。
  - `draft`：基于真实转录产出结构化草稿（process / experience_narrative / reusable_method / claim / evidence / boundary / persona_phrasing / summary），`DRAFT_SYSTEM` 强约束"材料没有的字段一律 null，严禁补写"。
- **架构**：表 `cognition_captures` / `cognitions` / `cognition_drafts` / `cognition_topics`；走 `ChatEngine`（本地 Ollama qwen2.5:7b）；`prompts.ANTI_FABRICATION` 纪律（不编造、不把"了解"写"做过"）。
- **本质**：等用户给线索 → 访谈 → 存"他的内容描述"。

### 1.2 认知体系 — `SystemNodeService`（`chat/system_nodes.py`）
- **业务思路**：从 `cognitions` 归纳体系节点。
  - `generate(domain)`：LLM 把多条认知蒸馏成节点（NODE_TYPES: identity/principle/model/framework/heuristic/boundary），`evidenceCogIds` 必须引用真实认知 id。
  - 反编造闸门 `_fabricated_numbers`：statement 里的数字必须在所引原文原样出现，否则丢弃。
  - `conflicts`：判断新认知是否冲击已有节点（演化追踪）；`merge`：合并节点并迁移证据/链接；`graph`：出节点+边图谱。
- **架构**：表 `system_nodes` / `system_node_evidence` / `system_node_links`。
- **本质**：把认知条目归纳成"原则/模型/框架"图谱，带证据锚 + 矛盾检测。

### 1.3 个人画像 — `OnboardingService`（`chat/onboarding.py`）
- **业务思路**：`start/submit` 多轮访谈，LLM 基于已落库访谈史生成下一问；`finalize` 标记完成。
- **架构**：表 `profile`（id/tags/preferences/onboarding_transcript/onboarding_done）。
- **本质**：交互式访谈出 tags/preferences。

### 1.4 现有总架构 + 根本缺口
- 三块都是"**捕获/组织**"他的认知；项目里**没有任何"以他产出"的生成函数**（生成是外部 person-he-voice 干的，且已证失败：AI 味重）。
- 三块都**交互式**（等用户输入线索/答题），**不自动消费 KB + 会话数据**。
- 产物是"**内容描述**"（claim/statement），**不是操作规则**——外部 AI 用这些只会套皮/抄素材。
- 这就是用户痛点"AI 一调用就变成抄素材、复制粘贴"的系统性根因。

---

## 二、替换设计：认知内核模块

### 2.0 输入源定义（2026-11-16 方向纠正后钉死）

> **这套认知体系最初的入口，是用户早已存在的「个人知识库」和「蒸馏 AI 智能体工具会话记忆与记录」——不是让用户往一个空目录手工搬文件。**
>
> 三条铁律：
> 1. **输入只读自动消费真实落点**，绝不要求手工导出/搬运；
> 2. **产出隔离**：`self-kb/` 只存事件 / 算子 / 内核，与通用 `kb-data/` 及用户原资料库物理隔离，**不回写**；
> 3. 所有路径进 `Settings`（config.py），代码零硬编码。
>
> 曾经的错判（已作废）：把 `self-kb/records/` 当成输入 A 的唯一入口、把「产出隔离」误读成「输入隔离」，
> 转头去扫 6 个工具**原始目录**里的配置/缓存，等于把用户真正用了很久的两个入口切掉了。

- **输入 A · 个人知识库（真实落点，只读自动消费）**
  - 根：`E:/Users/LENOVO/Documents/06-经验沉淀/`，由其中 `00_沉淀体系说明.md` 声明为「沉淀落点的唯一权威」。
  - 组成（实测 15 个文件）：
    - `Know画像导出/` —— 个人档案、经历（IP 形象 / Skills 工业化 / Trae 内容与变现 / 方向与项目总览）、经验、认知（`30-认知-通用.txt` 带「主张 · 理由 · 适用 · 强度」）、思路；
    - `总结沉淀记录/` —— 按日期的真实复盘；
    - `沉淀认知库/` —— 认知成品；
    - `00_沉淀体系说明.md` —— 体系自身的权威定义。
  - 这是抽 8 类算子的**正向素材**，也是事件锚的主要来源。

- **输入 B · 蒸馏 AI 智能体工具会话记忆与记录（已蒸馏账本，只读自动消费）**
  - 位置：同一根下 `蒸馏账本/`，实测 44 个文件，含 trae / doubao / workbuddy / mimocode 四套 ledger。
  - 每套结构：`01-deeds` / `02-processes` / `03-goals` / `04-thinking` / `05-cognition` / `06-experience` / `07-pitfalls` / `08-quotes` / `09-gaps` 及 `user-messages.md`（他真实说过的原话）。
  - 例：`trae-all-ledger/01-deeds.md` 450KB、`05-cognition.md` 104 条带溯源认知、`user-messages.md` 493KB。
  - `05-cognition.md` 里的条目本身是真实发生过的事件，可作事件锚；但**不得把账本条目原样抄成算子**（否则退回抄素材）。
  - `_work/` / `_logs/` 等未蒸馏原始池属中间件，跳过，避免把过程噪声当认知。

- **辅助输入 · 6 工具原始会话记忆/记录（行为信号，只读自动扫描）**。
  - 抽的是：**负向约束**（他 reject 了什么产出）、**意图优先级**（指令结构）、**价值 violation**（纠正语）、**决策算法**（自身推理链）。
  - **自动发现 6 个真实路径**（无需手工导出，首次 `self scan` 自报各 root 命中文件数，诚实标 yield）：
    | 工具 | 真实扫描根（已核实存在） | 主扫描子目标 | 信号强度 |
    |---|---|---|---|
    | WorkBuddy | `D:/SoftData/WorkBuddy`（`C:/Users/LENOVO/.workbuddy` 软链） | `audit-log/*.jsonl`、`assistant-display/*.json`、`IDENTITY.md/MEMORY.md/SOUL.md/USER.md`、`1c0f3a23-*/` | **高** |
    | Trae | `C:/Users/LENOVO/.trae-cn` | `memory/projects/*/`、`assistant/`、`work/`、`plugin-data/` | **高-中** |
    | Qoder | `C:/Users/LENOVO/AppData/Roaming/com.qoder.app.stable` | `app-plugin-data/qoder.knowledge.center/diagnostics/logs/knowledge-kit.jsonl`、`Session Storage/`、`crash-feedback-v1/sessions`、`app-plugin-data/qoder.communication/` | **中-低** |
    | 豆包 Doubao | `C:/Users/LENOVO/AppData/Local/Doubao/User Data/Default` | `DoubaoStorage`、`Local Storage`（Chrome LevelDB，需二进制解析） | **低-中**（解析难） |
    | MiniMax | `C:/Users/LENOVO/.minimax` | `agents/`、`run/`、`v2/`、`integrations/` | **低** |
    | OpenCode | `C:/Users/LENOVO/.cache/opencode` + `.local/share/opencode` + `.config/opencode` | config/bin/per-project `.opencode` | **低**（多在工程内） |
  - **扫描策略**：递归遍历各 root；扩展名白名单（`.jsonl/.json/.md/.txt/.log`）；单文件体积阈值（≤20MB）防卡；跳过锁/临时（`*.lock`、`~*`）与纯二进制；按格式解析（jsonl 逐行对话、json 对象、md/txt 纯文本；Doubao 的 LevelDB 走专用解析，失败则跳过不污染）。
  - 诚实边界：WorkBuddy + Trae 是主信号；Qoder/Doubao/MiniMax/OpenCode 稀疏则按"扫描到多少算多少"处理，绝不编造命中。

- **产出侧 · `self-kb/`（隔离，只出不进）**
  - `self-kb/records/` —— 仅**可选补充投放口**（临时刻意新增的记录），不是主入口，为空不影响蒸馏。
  - `self-kb/kernel/` —— 编译内核产物；`self-kb/self_kb.db` —— `ck_events` / `ck_operators` / `ck_kernel` 三表；`scan_cache.json` —— 扫描缓存。
  - 与通用 `kb-data/`（通用 vault / 测试库）物理隔离，也**绝不回写**用户已有资料库。

- **`Settings` 路径**：`ck_personal_kb_roots`（输入 A + B 的真实根）、`self_kb_dir`（产出目录）、`agent_scan_roots`（辅助行为信号，dict: 工具名→真实路径）、`ck_record_chunk_chars` / `ck_record_max_chunks_per_file`（真实大文件切片）、`ck_distill_batch_chars` / `ck_distill_max_batches`（成本闸门）。

- **切片与覆盖纪律**：大文件（450KB deeds）按 6000 字符切片，按「逐文件轮转」发料——第 1 轮先覆盖**每一个**真实文件，再取第 2 轮，避免单个大账本独占字符预算。轮转后仍受 `ck_distill_max_batches × ck_distill_batch_chars` 成本闸门截断，服务层在 `inputSources.coverageLimited` / `sourceChars` / `fedChars` 里如实回报，**绝不假装全量蒸馏过**。

### 2.1 核心范式转换
| | 旧（现有三块） | 新（认知内核） |
|---|---|---|
| 输入 | 用户线索 / 访谈答题 | **输入 A 个人知识库 + 输入 B AI 工具会话记忆/记录蒸馏账本（真实落点，只读自动消费）**，6 工具原始会话为辅助行为信号 |
| 产物 | 他的内容描述（claim/statement） | **他的认知算子（操作规则）** |
| 生成 | 无（外部套皮） | **装载内核以他的逻辑生成，零检索** |
| 使用 | 参考 | 运行 |

算子不是他的原话，是他脑子运行的不变机制（见 2.5 的 8 类）。可迁移到没写过的题 → "任何内容"都能产出像他的。

### 2.2 对应映射（现有功能 → 新模块）
| 现有功能 | 现有范式 | 新模块接管 | 新范式 |
|---|---|---|---|
| 蒸馏 `CognitionService` | 交互访谈→内容描述 | **F1 Distill** | 自动 KB+会话 → 抽 8 类算子 + 事件锚 |
| 认知体系 `SystemNodeService` | 认知→原则/模型图谱 | **F2 Precipitate** | 算子 → 编译可装载内核 |
| 个人画像 `OnboardingService` | 交互访谈→tags | 并入 **F1(自我锚算子)** + **F2(self_profile)** | 从数据派生，无访谈 |
| （无）生成如他 | — | **F3 Generate + F4 Probe + F6 Calibrate** | 补齐缺失能力 |

### 2.3 架构设计
- **模块**：`know_rag/self/`，含 `distiller.py / precipitator.py / generator.py / verifier.py / calibrator.py / store.py / cli.py`。
- **复用**：`ChatEngine`（本地 LLM）、`get_db()`（SQLite）、`Settings`（阈值入口）、**`prompts.ANTI_FABRICATION` 纪律（必须保留）**。
- **新表**：
  - `ck_events(id, date, domain, description, source_ref)`
  - `ck_operators(id, type, rule, source_ref, event_anchor_ids JSON, confidence, status[seed|pending|established], created_at)`
  - `ck_kernel(id, version, payload JSON, created_at)`（payload = 编译产物）
- **数据流**：
  ```
  个人知识库 + AI 工具会话蒸馏账本（真实落点，只读）
    + 6 工具原始会话行为信号（辅助）
    → 逐文件轮转切片(chunk，带 root/relPath/kind 溯源)
    → Distiller: LLM 抽 8 类算子，每条事件锚定 ≥3 真实事件才 established，不足 pending；冲突存为张力算子
    → 落 ck_operators / ck_events
    → Precipitator: established 算子 → 编译内核（system_instruction + constraints + voice_model + stance_index + tension_set）
    → 落 ck_kernel
    → Generator: 装载内核，零检索生成（write）；context_block 导出给外部 AI
    → Verifier: probe 机械评分；Calibrator: 他标"像/不像"→回写算子/约束
  ```

### 2.4 各组件业务思路与接口
- **Distiller.distill()**
  - `_collect_source_records()` 只读自动消费 `ck_personal_kb_roots`（输入 A 个人知识库 + 输入 B 蒸馏账本），并合并 `self-kb/records/` 的**可选补充投放口**（标 `kind=dropbox`）；`collect_session_texts()` 按 2.0 表递归扫 6 个真实工具目录作辅助行为信号。首次扫描后打印各工具命中文件数与 yield，诚实标注稀疏源。
  - 材料按 `kind` 标注来源（`个人知识库` / `AI工具会话蒸馏账本` / `补充投放记录` / `行为`），模型看得见每条材料从哪个入口来；`materialFiles` 与 `inputSources` 回报真实文件与覆盖度。
  - 输入 A/B → 抽 8 类算子的**正向素材与真实事件**；辅助行为信号 → 抽**行为约束**（rejected 产出→负向约束；prompt 结构→意图优先级；纠正语→价值 violation；自身推理→决策算法）。
  - 事件锚：每条算子挂真实 `ck_events` id（事件取自输入 A/B 的真实记录与账本条目），≥3 才 `established`。
  - 冲突即沉淀为 Tension 算子（保留矛盾不调和，沿用原 `conflicts` 思路但改存为算子）。
  - 沉淀产物（算子库 + 编译内核 + 自我画像）回写 `self-kb/kernel/`，算子/事件表落 `self-kb/self_kb.db`，形成"记录进、内核出"的闭环。
- **Precipitator.precipitate(fmt=json|md) → kernel**
  - 把 established 算子编译为：system_instruction（让 LLM 变成他的系统指令）、constraints（客观硬约束）、samples（"规则在行动中"的生成样例，非原话）、voice_model（统计指纹+标志表达+禁忌词表）、stance_index（topic→他的立场，预计算杜绝临场编中立）、tension_set（他的全部张力）。
- **Generator.generate(topic, fmt) / context_block()**
  - `generate`：装载内核，以内核为运行基底生成，**全程不检索他的内容**；强制用他的 stance 立意、决策算法推进、voice_model 塑形、保留 tension。
  - `context_block`：把内核导出为文本块，供**外部 AI** 粘贴进自己 prompt（"AI 调用本模块理解模仿他"的接口）。
- **Verifier.probe(text) → me-ness 分**
  - 立场一致率（匹配 stance_index）、张力保留率、声纹统计距离（对比 voice_model 指纹）、事件可映射率（每句能否映射到某事件/事实 id）。客观闸门，非 AI 自评（沿用原反编造+机械核验思路）。
- **Calibrator.calibrate(text, like: bool)**：回写算子/约束/voice_model。

### 2.5 内核底层逻辑 = 8 类认知算子（与旧 NODE_TYPES 的演进）
旧节点类型（identity/principle/model/framework/heuristic/boundary）是"**他信什么**"的内容分类；新 8 类是"**他怎么运行**"的操作规则——这是从"描述他"到"运行他"的关键跃迁：

1. **感知滤波器** — 先注意什么（事件>主题、利害关系>抽象、自己的命>外部数据）。
2. **意义引擎** — 意义从活体利害关系长出来，不借外部权威（K-10）；结论长自过程（K-09）。
3. **价值轴** — 被看见(母题)、诚实不找补、证据可复验、过程>结论、低姿态起飞。
4. **情绪语法** — 情绪由事件承载非被描述、放大后跳跃、情绪词堆一起、情绪是标点。
5. **决策算法** — 做出东西=先虐后爽（K-05）、主张=必带可复验证据（K-08）、开头=先低后高（K-06）。
6. **张力结构** — 认命+不服气（K-02）、书面+口语互扯不拉平（K-11）、懒+要被敬佩；**保留不调和**。
7. **自我锚** — 底层人/中北/太原/2027届/要被敬佩。
8. **语感生成规则** — 逗号连珠长句、句长方差大、副词堆叠、长句插3字短句、禁用"因为所以"、具体词>概念词。

### 2.6 达到用户要求的结果（逐条对应）
| 用户要求 | 本模块对应 |
|---|---|
| 蒸馏沉淀出"我这个人" | F1 + F2 产出可装载的"他"内核 |
| 任何内容用这个产出和我预期一模一样 | F3 任意 fmt 装载内核生成，零检索跑他逻辑 |
| 不是内容检索 | 全程抽算子/编译内核，不检索他的原话 |
| 外部 AI 调用理解模仿我 | F3 `context_block` 导出内核给外部 AI |
| 替代现有蒸馏/认知体系/个人画像 | 2.2 映射 |

### 2.7 诚实边界
- 非 token 级一致；可达成"运行他的逻辑产出的 = 他会预期产出的"。
- 保真上限受基座模型约束（7B 本地会限；内核不绑模型，换更强模型保真上升）。
- 冷启动质量取决于 KB + 会话数据量与金标准语料。
- 保留现有 ANTI_FABRICATION 纪律与证据锚/矛盾检测思路，避免重新引入编造。

---

## 三、前端更新设计（替换旧三块 UI：蒸馏 / 认知体系 / 个人画像）

> 依据真实前端结构落地（`src/client/features/*` + `src/client/shared/api/*` + `@/ui` 骨架 + `lazyPages.ts`/`router.tsx`/`routes.ts`/`NavRail.tsx`）。
> 旧三块 UI 对应：`features/personal-distill`（蒸馏）、`features/cognitive-system`（认知体系）、`features/profile`（个人画像 + onboarding）。

### 3.0 替换映射
| 旧前端 | 旧后端 | 新前端承载 |
|---|---|---|
| `features/personal-distill` | CognitionService | 并入「认知内核」**蒸馏**视图 |
| `features/cognitive-system` | SystemNodeService | 并入「认知内核」**蒸馏 + 内核**视图 |
| `features/profile`（含 onboarding） | OnboardingService | 并入「认知内核」**输入源**视图（从数据派生，无访谈） |

统一为**一个 feature 模块 `features/cognitive-kernel`**，单页五视图，覆盖"输入源 → 蒸馏 → 内核 → 生成 → 校准"全链路。**不保留任何"抄素材/内容检索"入口**（旧痛点根因）。

### 3.1 路由与导航改动
- `routes.ts`：新增 `COGNITIVE_KERNEL = '/cognitive-kernel'`；保留 `PERSONAL_DISTILL` / `COGNITIVE_SYSTEM` 两常量但路由改为 `<Navigate to={COGNITIVE_KERNEL} replace />`（旧书签/链接不 404，符合"替代"不破坏入口）。
- `lazyPages.ts`：`LazyPersonalDistillPage` / `LazyCognitiveSystemPage` 改指向新 `CognitiveKernelPage`（复用现有 `import().then(m => ({default: m.CognitiveKernelPage}))` 机制，无新 chunk 机制改动）。
- `NavRail.tsx`：把「蒸馏」「认知体系」两条合并为一条「认知内核」（`BrainCircuit` 图标，group=`assets`），移除对旧两项的引用。
- e2e 影响：`e2e-desktop.cjs` 中 `[title="蒸馏"]` / `[title="认知体系"]` 选择器需改为「认知内核」；涉及这两页的用例回放验证（实现时一并修，不实装则标 TODO 不静默）。

### 3.2 新增 / 改造文件清单
- 新增 `src/client/features/cognitive-kernel/CognitiveKernelPage.tsx`（主页面，五视图 Tab）
- 新增 `src/client/features/cognitive-kernel/index.ts`（barrel）
- 新增 `src/client/shared/api/cognitiveKernel.ts`（调 `/api/v1/cogkernel/*`）
- 改造 `src/client/shared/api/queryKeys.ts`：追加 `cognitiveKernelKeys`
- 改造 `src/client/shared/types/`：追加 `KernelOperator` / `KernelStatus` / `AgentScanRoot` / `KernelPayload` / `GenerateResult` / `VerifyScore`
- 改造 `routes.ts` / `lazyPages.ts` / `NavRail.tsx`（3.1）

### 3.3 页面结构（复用现有 `@/ui` 骨架：AppShell / PageHeader / Tabs / ListLayout / Panel / Badge / StatusPill / Toolbar / EmptyState / Spinner / Skeleton；沿用 `CognitiveSystemPage` 的 `useQuery`/`useMutation`/`toast` 范式）
五视图 Tab：
1. **输入源 Sources**（替代旧"个人画像"采集）
   - 主卡：**真实入口**——个人知识库文件数 / 蒸馏账本文件数 / 根路径 / 磁盘体积（来自 `state.inputSources`），明确「只读自动消费，不回写」；`self-kb/records` 只作为可选补充投放口单列，为空**不是**错误。
   - 右列表：6 个工具扫描根（辅助行为信号），每条显示命中文件数 + yield 徽标（高/中/低/未命中），稀疏源如实标「未命中」，不伪造计数。
   - 蒸馏结果卡：`inputSources.chunksByKind` / `sourceChars` / `fedChars` / `coverageLimited`，覆盖不全时如实标注，不假装全量蒸馏。
2. **蒸馏 Distill**（替代旧 `personal-distill` + `cognitive-system` 蒸馏引擎）
   - 工具条：「开始蒸馏」按钮（`POST /cogkernel/distill`）+ 状态药丸（蒸馏中/就绪）+ 类型/状态筛选。
   - 列表：按 8 类算子分组；每条算子卡显示 类型徽标 / 规则文本 / 事件锚数（≥3 = established，否则 pending）/ 来源标签（记录 vs 会话行为约束）。
3. **内核 Kernel**（替代旧 `cognitive-system` 图谱）
   - 「重新编译」按钮（`POST /cogkernel/precipitate`）。
   - 折叠面板展示 `system_instruction` / `constraints` / `voice_model` / `stance_index` / `tension_set`。
   - 「导出 context_block」按钮（`GET /cogkernel/context`）→ 复制到剪贴板，供外部 AI 粘贴。
4. **生成 Generate**
   - topic 输入框 + 格式 select（长文/短帖/对话…）→ `POST /cogkernel/generate` → 以他逻辑产出的文本（零检索），带复制。
5. **校验 / 校准 Verify**
   - 「校验」按钮（`POST /cogkernel/verify`）→ 显示 me-ness 分（立场一致率 / 张力保留率 / 声纹距离 / 事件可映射率）机械拆解。
   - 对生成文本点「像 / 不像」→ `POST /cogkernel/calibrate` → 回写算子 / 约束。

### 3.4 状态与数据
- 全部走 `@tanstack/react-query`（`cognitiveKernelKeys` 统一失效）；写操作 `useMutation` + `toast`，与现有范式一致。
- 内核产物（JSON/MD）落 `self-kb/kernel/`，前端只读展示；编辑发生在后端蒸馏/校准闭环，前端不开放"改算子原文"入口（防套皮回退）。

### 3.5 诚实边界
- 前端只暴露"运行内核"能力，绝不暴露"抄素材/检索他的内容"入口。
- 蒸馏 / 编译为长任务：前端显示状态药丸 + 进度，不做同步阻塞。
- 稀疏源在前端明确标「未命中」，不伪造计数；yield 分级与 2.0 表一致。

---

## 四、实现对照与偏差（2026-11-15 落地后补记）

### 4.1 实际模块结构（与 §2.3 的文件拆分不同）

设计稿 §2.3 写的是 `distiller.py / precipitator.py / generator.py / verifier.py / calibrator.py` 五个文件。
落地时改为 **`know_rag/self/` 四个文件**：

| 文件 | 职责 |
|---|---|
| `scan.py` | 真实入口（个人知识库 + 蒸馏账本）只读切片与统计、6 工具会话自动扫描、`self-kb/records` 补充投放收集 |
| `store.py` | 独立 SQLite 三表 + 事件锚定铁律 + 驼峰投影 |
| `prompts.py` | 8 类算子受控词表 + 蒸馏/编译/生成/校验提示词 + ANTI_FABRICATION |
| `service.py` | `CognitiveKernelService` 统一编排 scan→distill→precipitate→generate→verify→calibrate |

理由：六个阶段的输入输出共用同一份内核载荷与同一 DB 连接，拆成五个文件只会制造跨文件状态传递。
功能覆盖设计稿全部 F1~F6，仅组织形式不同。CLI 在 `know_rag/cli.py` 的 `self` 子命令，
REST 在 `know_rag/api/v1.py` 的 `/cogkernel/*`（10 个端点）。

### 4.2 设计稿要求、但首版遗漏、本轮补齐的部分

| 设计稿条目 | 首版状态 | 本轮补齐 |
|---|---|---|
| §2.4 `samples`（规则在行动中的样例，非原话） | 缺 | 提示词 + validator + `context_block` 渲染 + `kernel.md` + 前端 Kernel 视图 |
| §2.4/§3.3 事件可映射率 | 缺 | 机械核验：只查含事实标记的句子，逐条列出无法映射的断言（反编造告警） |
| §2.4/§3.3 声纹统计距离 | 缺 | 从**真实入口**（个人知识库 + 蒸馏账本 + 补充投放）**机械实测**基线，与生成文本算对称相对差异 |
| §2.4 Calibrator 回写 voice_model | 只回写约束 | 追加 `voice_model_extra.json`，下次 `precipitate` 折叠进 forbidden_words / signature_expressions |

**反编造纪律的具体落法**：声纹基线数值一律由代码从真实语料测出，提示词里明确禁止 LLM 输出
「方差=xx」之类量化值；无真实记录语料时基线、声纹距离如实返回 `null`，不填默认值。
事件可映射率只核验「具体事实有没有依据」——零检索产出本就不该复述他的真实经历，
要求每句都映射事件会与零检索自相矛盾。

### 4.3 落地时修掉的四个真实缺陷

1. **跨批次事件锚定漏判**：`upsert_operators` 累加锚点后不改 status，而 distill 按单批内锚点数定 status。
   同一算子分两批各锚 1+2 条，累加到 3 条仍停在 pending，永远进不了编译。现按累加后锚点数重算，
   并在每次 distill 后全表 `recompute_statuses` 自愈历史数据。
2. **`/cogkernel/verify` 一调用就崩**：`VERIFY_SYSTEM` 内含 JSON 示例花括号，被 `str.format()`
   当占位符解析 → `KeyError`。改为 `_render()` 只替换具名占位符，其余花括号原样保留。
3. **前后端契约错位**：`/cogkernel/kernel` 与 `/precipitate` 返回 snake_case payload，
   前端 `KernelPayload` 按驼峰读 → 内核视图全空白。补 `kernel_payload_camel()` 在 API 边界投影。
   另前端「导出 context_block」原先自己拼残缺文本，现真正调用 `GET /cogkernel/context`。
4. **首屏 `/state` 耗时 135 秒**：每次请求都全量扫描 6 个巨型工具目录。改为 `scan()` 显式落缓存、
   `state` 只读缓存；未扫描时如实标 `scanPending=true` + `yieldTier='unknown'`，
   不把「未扫描」伪装成「零命中」。同时把单文件采样从 64KB 降到 8KB 并按需采样，
   全量扫描 135s → **8.54s**，`get_state` → **0.002s**。

前端还修了三处阻断构建的问题（`AppShell` 导入源错误、`DistillRequest` 重复标识符、
`useQuery` 的 `queryFn` 传参形式）——这些是 `tsc --noEmit` 默认配置漏检、跑 `vite build` 才暴露的。

### 4.4 与设计稿的偏差（如实记录）

- **前端不在 `know-rag` 内**：实际位于父项目 `D:/projects/SystemSOP/Know/src/client/`。§三 的路径描述
  以父项目为准；`know-rag` 是纯 Python 后端子模块。
- **后端旧服务保留**：`CognitionService` / `OnboardingService` 未删除——活着的 Profile 页
  (`features/profile`) 仍依赖 `/cognitions/*` 与 `/profile/onboarding/*`。`SystemNodeService` 路由
  已无前端调用但留着无害。所以「替代旧三块」实际覆盖的是**蒸馏 UI + 认知体系 UI**，
  个人画像的访谈能力仍由旧服务支撑；认知内核是与之平行的新子系统。
- **Doubao LevelDB 未做专用解析**：按 §2.0「失败则跳过不污染」保守跳过（用户已明确「扫到多少算多少」）。
- **模块未按 §2.3 拆成 5 个文件**：见 4.1，功能等价。

### 4.5 验证结果（含真实 LLM 真机闭环）

**更正**：此处曾写「本机 Ollama 未安装任何模型」，该结论是错的。模型目录由
`OLLAMA_MODELS=E:\env-cache\Ollama_Models` 指定，`qwen2.5:7b` / `bge-m3` / `nomic-embed-text`
均已安装，服务在 `11434` 监听。已用真模型跑完全链路。

| 验证项 | 结果 |
|---|---|
| `tests/test_cogkernel_e2e.py` | **14/14 通过**（确定性夹具；保留真实 `complete_json` 解析 / 校验 / 修复回路；含真实入口与轮转覆盖两条回归） |
| 后端 `py_compile` | 全部改动文件通过 |
| 前端 `tsc -p tsconfig.client.json` | exit 0 |
| `vite build` | exit 0 |
| REST 冒烟（真实 uvicorn + 本地令牌） | state / operators / kernel·context·verify 无 500，缺内核诚实 CKD003 |
| 真机 `tests/cogkernel_real_llm_smoke.py` | **exit 0，工程全链路跑通**（隔离 tempfile，真实 `self-kb/` 未改动） |
| 真机 `ChatEngine` 连通 | `complete` / `complete_json` 真实调用 `qwen2.5:7b`，`measured=True` 真实 token 计量 |

#### 真机跑出来的三个真实负结果（已修，负结果当资产）

1. **蒸馏退化**：首次真机把算子写成第三人称行为总结（「用户倾向于…」）且只挂 1 个事件，
   `precipitate` 按铁律拒 `CKD002`。修法不是放宽 `ck_event_anchor_min`，而是
   `distill_system(anchor_min)` 注入阈值 + validator 三道硬门禁（单批 ≥N 个不同真实事件、
   每条算子 ≥N 个互异锚点、`rule` 不得是第三人称描述句）。
2. **材料基座不成立**：第二次真机 validator 拦住退化，但修复回路耗尽 `AIB005`。诊断发现
   `collect_session_texts` 按 `os.walk` 顺序取「每工具前 4 个文件」，命中的全是
   `.connectors-marketplace.meta.json` / `argv.json` / `installed-plugins.json` 这类应用配置；
   真正的会话富矿（trae `session_memory_*.jsonl`、doubao `.sessions/*`、workbuddy
   `projects/*.jsonl`）在深层目录被跳过。GB18030 兜底还把 Chrome LevelDB 二进制解得「像中文」
   混进语料；`_build_batches` 按原始全文长度装箱、却只喂截断后的 2k~3k 字符，
   导致每个大文件独占一批。**要求模型从一份 247 字配置里抽 3 个真实事件，物理上不可能。**
   修法：会话信号通用词规则打分（不硬编码路径）+ 自然语言乱码门禁 + 按实际喂入长度切批
   + `materialFiles` / `batchChars` 溯源。修复后真机 2 批 6000/4937 字符、
   6 个真实事件、6 条 established 算子。
3. **闸门假通过 / AI 自评抬分**：真机生成的是「首先/其次/再者/最后/总而言之」编号八股，
   但零事实句被 `event_mappability` 按 `rate=1.0`「通过计」，LLM 自评又给 0.8 / 1.0，
   `partialMeNess` 虚高到 0.933。修法：零事实句如实 `null`；新增机械套话闸门
   （按结构命中**次数**计数，非自评），命中过多则 `meNessVerdict=rejected`，
   `overallMeNess` / `partialMeNess` 一并作废；`generate` 自带 `voiceGate` 标注；
   规则样例新增机械过滤（第一人称虚构经历 / 八股连接词只剔除、不改写、不补造）。

#### 真机最终判定（不吹）

最新完整 smoke 的诚实结论：

- 工程链路全通：`scan → distill(6 events / 6 established) → precipitate v1 →
  context_block → generate(零检索) → verify → calibrate → precipitate v2`。
- **但生成质量未达标**：`voiceGate.passed=false`、`meNessVerdict=rejected`、评分作废。
  模型编出「响应时间缩短 20%」「错误率降低 15%」，反编造闸门逐条列出，
  `eventMappabilityRate=0.0`。
- 根因（本段写于方向纠正前，第 1 条的框定方式已作废，见 §4.6）：
  1. 当时把「`self-kb/records` 为空」当成输入 A 缺失 → 声纹机械基线不可测；8 类算子只产出 5 类，
     缺 `emotion_grammar` / `self_anchor` / `voice_generation_rules`。**真实入口一直存在，是这一版实现没去读。**
  2. 本机 `qwen2.5:7b` 对语感禁令（禁八股、禁分点、句长落差、不虚构经历）**基本不买账**，
     提示词硬约束改不动它；样例过滤后真机出现 `samplesKept=0`（模型产出的样例全是第一人称虚构经历）。
- 因此 **「装载内核后产出完全就是他写的」这个最终目标尚未达成**。链路能跑 ≠ 效果达标；
  系统已用机械闸门如实否决，不拿语义自评的高分冒充通过。

#### 待补 / 待决策

- 「往 `self-kb/records/` 放本人原话」这条已作废：真实输入是 `06-经验沉淀/` 下的个人知识库与蒸馏账本，见 §4.6。
- 换更强的生成模型，或接受「内核只做规则蒸馏 + 客观校验、不做拟人生成」的定位。
- 真机隔离产物保留在 `D:\temp\system\ck-real-llm-0cairzy6` 供核查（未自动删除）。

### 4.6 方向纠正落地：真实入口接入 + 真机复验（2026-11-16）

#### 4.6.1 输入模型（与 §2.0 对齐的实现）

| 项 | 实现 |
|---|---|
| 输入 A · 个人知识库 | `ck_personal_kb_roots` → `E:/Users/LENOVO/Documents/06-经验沉淀`（Know画像导出 / 总结沉淀记录 / 沉淀认知库 / 00_沉淀体系说明.md），实测 **15 文件** |
| 输入 B · 会话蒸馏账本 | 同根 `蒸馏账本/`（trae / doubao / workbuddy / mimocode 四套 ledger），实测 **44 文件 / 1.66MB** |
| 辅助 · 行为信号 | `agent_scan_roots` 6 工具原始会话，按信号分采样 |
| 可选投放口 | `self-kb/records/`，标 `kind=dropbox`，为空不影响蒸馏 |
| 产出 | 只写 `self-kb/`（事件 / 算子 / 内核 / 扫描缓存），绝不回写用户资料库 |

关键机制：
- `collect_personal_records()` **逐文件轮转切片**：第 1 轮让每个真实文件都贡献一片，再取第 2 轮；
  否则 450KB 的 trae deeds 会独占字符预算，把画像/认知/其他账本全部挤出去。
- `distill_material` 按 `kind` 标注来源（`个人知识库` / `AI工具会话蒸馏账本` / `行为`），模型看得见每条材料从哪个入口来。
- `_build_batches` 改为 2:1 交错（知识库/账本 : 行为信号），避免辅助信号永远排不进批次。
- 覆盖度如实回报：`inputSources.sourceChars / fedChars / coverageLimited`，受
  `ck_distill_max_batches × ck_distill_batch_chars` 成本闸门截断时不假装全量蒸馏。
- `ProviderService.models()` 超时 1s→8s：Ollama 冷启动曾被吞成「本机没安装模型」的假阴性。

#### 4.6.2 验证结果

| 验证项 | 结果 |
|---|---|
| `tests/test_cogkernel_e2e.py` | **14/14 通过**（新增：test_13 真实入口接线回归、test_14 轮转覆盖回归；夹具 settings 显式 `ck_personal_kb_roots=[]` 与真实库物理隔离） |
| 后端 `py_compile` | 全部改动文件通过 |
| 前端 `tsc`（main + client） | exit 0 |
| `vite build` | exit 0（28.8s） |
| 真实 `self-kb/scan_cache.json` | 已刷新：`recordCount=59` + `inputSources`（record 15 / ledger 44） |
| 真机材料诊断（不调 LLM） | 122 个切片（record 26 / ledger 96）来自 59 个真实文件；40 批预算内 **59 个文件全覆盖** |
| 真机 LLM smoke（`qwen2.5:7b`，隔离产物） | **exit 0，全链路跑通**，产物在 `D:\temp\system\ck-real-llm-8224j76v` |

#### 4.6.3 真机 smoke 关键数字（如实，含未达标项）

- 蒸馏材料全部来自真实入口：4 批 / 21443 字符（smoke 限 4 批 → `coverageLimited=true`，全量跑 59 文件可全覆盖）；
- **12 个真实事件、14 条算子全部 established**（每条挂 3 个互异真实锚点，0 pending）；
  事件真实可溯源：27 届 Java/AI 就业市场调研、`downloadAll()` 修复、作品集全截图重构等——全部出自他的真实会话与账本；
- **声纹基线第一次可测**：`voiceBaselineMeasured=True`，由真实入口 50 份切片机械实测（record 15 / ledger 35），
  句长方差 2513 / 逗号密度 0.01121 / 短句占比 0.0，非模型生成、非估计值；
- 内核 v1→v2 编译成功；校准回写折叠生效（`constraintsFolded=1` / `voiceModelFolded=1`）；
  context_block 导出 593 字符；
- **仍未达标（机械闸门如实否决）**：
  - `voiceGate.passed=false`：生成文本命中「首先 / 其次 / 再者」各 1 次（阈值 3，按次数计数）；
  - `meNessVerdict=rejected`，`overallMeNess` / `partialMeNess` 作废；`voiceDistance=0.64`（相似度 0.36）；
  - 规则样例全部被机械剔除（`samplesKept=0`，第一人称虚构经历/八股连接词），context_block 如实写
    「本次无合规规则样例」，不补造；
  - 文本零事实句 → `eventMappabilityRate=null`（如实 null，不按满分计）。

#### 4.6.4 结论与待决策

真实入口已从「切掉了」修成「全链路唯一正源」：蒸馏、声纹基线、事件锚、溯源展示全部吃的是
`06-经验沉淀/` 里的真实资料。**工程闭环达成；「产出完全就是他写的」仍未达成**——
瓶颈不在输入（已接通），而在生成模型对语感禁令不买账。两条待决策路线：

1. 换更强的生成模型（或外接 API 模型）重跑生成/校验环节，验证语感闸门能否通过；
2. 接受「内核只做规则蒸馏 + 客观校验、不做拟人生成」的定位，`context_block` 交给更强的外部模型装载。

另：smoke 的 4 批限制是为成本控制的临时值；全量验证时放开
`KNOW_CK_DISTILL_MAX_BATCHES`（59 文件约需 26+ 批），让输入 B 的 96 个账本切片充分进入蒸馏。

### 4.7 外部 OpenAI 兼容模型接入 + pending 语义修正（2026-11-16）

#### 4.7.1 双后端 chat 通道

| 项 | 实现 |
|---|---|
| 配置 | `ai_provider: ollama \| openai`，`openai_base_url / openai_api_key / openai_chat_model` 只从 `.env`（`KNOW_*` 前缀）注入；密钥不进代码、不进日志，`.env` 已入 `.gitignore` |
| 引擎 | `ChatEngine.complete` 按 `ProviderConfig.kind` 分流：ollama→`/api/chat`；openai→`/chat/completions`（Bearer，`response_format=json_object`，`max_tokens`），usage 真实计量 `prompt_tokens/completion_tokens` |
| embed | 仍走本机 Ollama `bge-m3`，外部通道只接管对话生成 |
| 配置缺失 | `ai_provider=openai` 而三项不全 → `ProviderConfigError` 启动即报，不带缺配置假设往下跑 |
| 溯源 | `generatedBy` 由 `engine.describe()` 派生（`ollama-chat` / `openai-chat`），不再写死 |

#### 4.7.2 pending 语义修正（真机诊断出的设计自相矛盾）

真机 `agnes-2.5-flash` 首跑蒸馏 **AIB005（修复回路耗尽）**。抓原始输出诊断：一批抽出 6 个真实事件、
10 条高质量运行规则（非第三人称、非八股），但多数只挂 1~2 个锚点——而 validator 把
「每条算子 ≥3 锚」做成了**整批一票否决**，1 条锚点不足把 10 条好算子全部陪葬。

铁律约束的是 **established 门槛**，不是算子的存在权：设计稿 §2.5 本来就规定锚点不足落 `pending`，
`upsert_operators` 也已实现跨批锚点并集累加 + 按累加数重算 status。修正：

- validator 保留的硬否决：第三人称 rule、空 rule、非法 type、**引用未定义的 ref**（编造事件）、
  批内真实事件 < 阈值、空 eventRefs；修复反馈带上学批可用 ref 清单；
- 锚点数 < 阈值不再否决整批：算子照常落库为 `pending`，跨批累加到 ≥3 自动转 established；
- 提示词同步改为「锚点不足可输出，落 pending 等补锚；严禁凑数/重复引用/编造事件」。
- 回归：`test_15_insufficient_anchors_land_pending_not_rejected` 锁住该语义（15/15 全绿）。

#### 4.7.3 真机结果（`agnes-2.5-flash`，隔离产物 `D:\temp\system\ck-real-llm-ong3g_qn`，exit 0）

| 阶段 | 结果 |
|---|---|
| 蒸馏 | 4 批 21443 字符 → **34 个真实事件、29 条算子（16 established + 13 pending）**，101.7s；算子规则真实具体（先带答案回来再问 / 构建前全量盘点资产 / 红海找补缺角度 / 拒绝不符既定验收格式并接受纠偏） |
| 编译 v1 | 16 条 established → 内核；`samplesKept>0`（样例首次通过机械过滤）；声纹基线机械实测 |
| 生成 | `voiceGate.passed=true`（八股命中 **0** 次），产出 claim/quote/source_type/confidence 结构化、先结论后证据、句长落差大——首次不像「通用 AI 八股」 |
| 校验 | `meNessVerdict=measured`（四项齐全），`overallMeNess=0.603`；立场一致率 0.95 / 张力保留 1.0 / 声纹相似度 0.462 / **事件可映射率 0.0** |
| 校准→v2 | 回写折叠生效（constraintsFolded=1 / voiceModelFolded=2），v2 硬约束 9 条 |

**首次全链路机械闸门通过**（此前 7b 时代 `voiceGate=false` + `rejected`）。

#### 4.7.4 仍如实记录的未达标项

1. **事件可映射率 0.0**：生成文本 5 句事实性断言在内核事件里找不到依据（反编造闸门逐条列出）。
   「像他」目前主要是语感与结构层面；事实层的锚定还依赖放开全量批次（26+ 批）后事件覆盖面扩大。
2. **声纹相似度 0.462**：统计距离仍远，基线是真实语料实测的，差距是真实的。
3. **样例/生成文本夹英文演示句**：他的语料是中文，flash 模仿出的样例带英文句子，中文语感未钉死。
4. 13 条 pending 算子待跨批累加转正——这是铁律的设计行为，不是缺陷。

### 4.8 两层蒸馏沉淀模型：表面内容 + 认知内核全量写回个人画像（2026-11-16 真机全量）

用户最终纠正后的口径：**两层都要**——表面内容（八类条目）进个人知识库；认知内核（8 类算子）
蒸馏沉淀到个人画像，这才是 AI 学得像他的关键。配套三出口：前端页面驱动扫描/蒸馏、`self add`
手动输入、`self write` 任意内容创作。

#### 4.8.1 实现

- **表面条目层**：新增 `ck_entries` 表（UNIQUE(category,title)，entry_no 类别内连续编号，
  origin=distill|manual），八类 D 事迹/P 过程/G 目标/T 思考/C 认知/E 经验/X 坑/Q 原话。
  Q 类纪律：必须逐字摘录一字不改，为空不得输出 Q 类。
- **写回通道**：`self sync` 幂等投影 10 个文件到 `profile_kb_dir`（00-总览 + 10~80 八类分册 +
  90-认知内核）；真源在 self-kb 表，文件改坏重跑 sync 即恢复；`self add` 写库后自动重投影。
- **创作出口**：`self write <topic> --fmt` 装载个人画像的内核 context_block，零检索生成，
  机械 voiceGate 把关（`zeroRetrieval=true`、`kernelVersion`、token 计量入 meta）。

#### 4.8.2 全量真机结果（59 文件真实入口，agnes-2.5-flash，40 批）

- 覆盖：fedChars 536,929 / 574,527 = **93.5%**（coverageLimited 如实回报）；
- 表面条目 **230 条**：D54 / P6 / G13 / T9 / C42 / E31 / X46 / Q29；
- 算子 **205 条**：32 established / 173 pending（锚点跨批累加中）；
- 编译：内核 v1（established 32，samplesKept=3，声纹基线机械实测）；
- 同步：10 个画像文件写入 `E:\Users\LENOVO\Documents\06-经验沉淀\个人画像\`；
  `00_沉淀体系说明.md` 写入路由表已登记 `self distill/sync → 个人画像\`。

#### 4.8.3 抽样验收（真实文件核查）

- **Q 类逐字纪律达标**：80-原话.md 29 条均为逐字摘录（「谁TM让你把向量存放在Mysql里的？！」
  「不要给老子硬编码」「一旦把原来的对话删除了……总结内容」），语气与事实与账本对得上；
- 认知条目带真实事件细节（费率引文回原文复核 ±400 字、简历量化写"从X到Y"不写百分比等）；
- 90-认知内核.md context_block 完整（系统指令/硬约束/声纹模型/规则样例/立场索引/张力集/八类算子），
  声纹基线标注机械实测来源非估计值。

#### 4.8.4 `self write` 语义纠正（2026-11-16 二次纠正）：CLI 只交内核，创作在 AI 会话侧

用户纠正后的职责边界：**CLI 的职责是把内核交给外部 AI，不是替 AI 产出创作文本**。
`self write <topic> --fmt` 改为输出**内核装载包**（markdown，供外部 AI 直接消费）：

- 创作任务：题目 + 体裁（透传）；元信息：内核版本 / zeroRetrieval=true / 输出时间；
- **创作纪律 6 条**：零检索不翻原话、内核即人格全程生效、不抄样例、禁编造事实、
  需要真实事例时**按需读取个人画像八类分册**（输出 profileDir 路径指引，不全量塞入）、
  产出后可交 `self verify` 做机械 me-ness 校验；
- **内核 context_block 全量装载**：系统指令 / 硬约束 / 声纹模型 / 规则样例 / 立场索引 / 张力集。

外部 AI 装载后自行创作——这才是「AI 学得像他」的正确机制：内核约束 AI 的人格与决策，
创作发生在 AI 会话侧；CLI 产文本只是 demo（`self generate` 保留为该 demo 链路）。
未编译内核时诚实报错 CKD003，不产空包。测试 `test_17` 锁死该语义
（装载包输出不调 LLM——engine.calls 数量不变）。

#### 4.8.5 未达标项（如实记录）

1. **173 条 pending 算子**：锚点 <3 等跨批累加转正，是铁律设计行为；全量后已大幅累加，
   但仍需后续批次继续累加或人工 `self add` 补事件。
2. **P 过程类仅 6 条**：过程类叙事在账本里密度低，覆盖率偏少；可定向补蒸馏或手动输入。
3. **Q-023 标题与原话弱匹配**：标题写"对空话套话零容忍"但原话是「我要的是重新爬取」，
   个别条目标题概括与引用原话脱节，属蒸馏模型偏差，可人工修正（真源在库，改后重 sync）。
