"""全局配置：所有阈值、模型名、路径的唯一入口。

设计纪律（对应 TS 版 `docs/03_module_spec_ai-engine.md` 的「关键红线」）：
- 业务码里**禁止**出现字面量阈值。所有阈值从这里取，便于扫参（`eval/sweep.py`）。
- 每个阈值必须带出处标注：`实测` / `沿用TS规范(未验证)` / `待扫参`。
  这条标注不是注释洁癖——TS 版就是因为文档写了 0.78/0.62/1.0/0.6 而代码里跑的是
  0.3/0.7/top_k=5，导致「文档口径 ≠ 代码口径」这颗哑弹（见 py-refactor/00 第三节）。
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import ClassVar, Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_prefix="KNOW_",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # ── 服务 ────────────────────────────────────────────────────────────
    host: str = "127.0.0.1"
    port: int = 8000
    log_level: str = "INFO"

    # ── 模型（阶段 0 实测确定，见 py-refactor/01 第六节）────────────────
    ollama_base_url: str = "http://127.0.0.1:11434"
    embed_model: str = "bge-m3"
    chat_model: str = "qwen2.5:7b"

    # ── 外部 OpenAI 兼容 API（可选；ai_provider 切换 chat 通道）─────────
    # 密钥只从 .env / 环境变量 KNOW_OPENAI_API_KEY 注入：绝不写进代码、绝不进日志。
    # embed 仍走本机 Ollama（bge-m3），此通道只接管 ChatEngine 的对话生成。
    ai_provider: Literal["ollama", "openai"] = "ollama"
    openai_base_url: str = ""      # 例：https://api.agnes-ai.cn/v1
    openai_api_key: str = ""       # Bearer 密钥；为空且 ai_provider=openai 时启动即报错
    openai_chat_model: str = ""    # 例：agnes-2.5-flash

    # 实测值，非推测：/api/embeddings 返回 len()==1024。
    # ⚠ 不可回退：vec0 虚拟表把维度写进 DDL 字面量，SQLite 不支持 ALTER 虚拟表列定义，
    #   换模型导致维度变化时全量向量作废，必须删表重建（TS 版 EmbeddingService.ts:227-232 已踩过）。
    embed_dim: int = 1024

    # 实测值 26.621098 ≠ 1.0 —— bge-m3 经 Ollama 输出**未归一化**。
    # 因此 normalize 不是可选优化而是正确性前提：cos = 1 - d^2/2 只在单位向量下成立。
    # TS 版注释写的是 nomic 已归一化（norm=1.000000），换 bge-m3 后该前提不成立。
    #
    # 阶段 2 又实测出一条更细的：同一模型不同端点模长不一样。
    #   POST /api/embeddings（旧，单条 prompt）→ norm 26.621098
    #   POST /api/embed（新，批量 input）      → norm 1.000000（服务端已归一化）
    # 差 26 倍。所以归一化必须无条件做（它对单位向量是幂等的），
    # 而不是「看端点心情」——一旦哪天换回旧端点或换远端服务，分数口径不会悄悄漂掉。
    embed_force_l2_normalize: bool = True

    # 批量嵌入：一次 /api/embed 带多少条。实测 3 条一批 0.62s（含模型驻留），
    # 单条一次要重发一次 HTTP；7697 块按 32 一批 = 241 次请求，能跑进十几分钟。待全量跑完回填实测。
    embed_batch_size: int = Field(default=32, ge=1, le=256)

    # 本机 Ollama 单实例，同时开太大只是排队；4 是保守值（4060 8G 低显存模式，
    # 还要给 chat 模型留位置）。限并发值必须可调，因为它是唯一能压 Ollama 队列的旋钮。
    embed_concurrency: int = Field(default=4, ge=1, le=16)

    # 嵌入调用的超时与重试。沿用 LLM 那条纪律：只有超时/429/5xx 重试，4xx 不重试。
    embed_timeout_ms: int = Field(default=120_000, ge=1000)
    embed_max_retries: int = Field(default=3, ge=0, le=10)

    # 模型在 Ollama 侧的驻留秒数，随每次请求发给服务端（不是客户端能决定的事，
    # 但**能声明**——声明了才有「用完就走」的可能）。300 是 Ollama 缺省，
    # 写进配置是因为低显存档要把它压到几十秒：详见「低显存共存档」。待真机回填实测。
    ollama_keep_alive_s: int = Field(default=300, ge=0)

    # 每批嵌入之间主动歇的毫秒数（0=不歇）。存在的理由不是限速，是**让出 GPU 时间片**：
    # Ollama 单实例串行排队，客户端不歇就意味着 7697 块连续几十分钟把卡占满，
    # 同机的其他模型任务只能干等。歇 400ms 换来的是「别人还能动」。待真机回填实测值。
    embed_gap_ms: int = Field(default=0, ge=0, le=5000)

    # ── GPU 档位（阶段 8.5 补）─────────────────────────────────────────
    # 三档：auto / low / high。auto 按空闲显存自动选；low 是 4060 8G 低显存档；
    # high 是 16G+ 满速档。所有 eff 后缀字段是从档位算出来的有效值，业务码只读 eff。
    gpu_profile: Literal["auto", "low", "high"] = "auto"
    gpu_min_free_mib: int = 2000  # 低于这个空闲显存就降级

    # Ollama keep_alive 秒数（嵌入模型驻留时间）
    @property
    def keep_alive_s(self) -> int:
        return {"auto": 300, "low": 60, "high": 600}[self.gpu_profile]

    # 嵌入批大小有效值
    @property
    def embed_batch_size_eff(self) -> int:
        return {"auto": 32, "low": 8, "high": 64}[self.gpu_profile]

    # 嵌入间隔有效值
    @property
    def embed_gap_ms_eff(self) -> int:
        return {"auto": 0, "low": 400, "high": 0}[self.gpu_profile]

    # Rerank 批大小
    rerank_batch_size: int = 4
    @property
    def rerank_batch_size_eff(self) -> int:
        return {"auto": 4, "low": 1, "high": 8}[self.gpu_profile]

    # Rerank 调用后是否释放显存
    rerank_release_after_call: bool = True
    @property
    def rerank_release_after_call_eff(self) -> bool:
        return {"auto": True, "low": True, "high": False}[self.gpu_profile]

    # ── 检索（阶段 5 扫参后把「待扫参」改成「实测」并回填出处）──────────
    # 回填程序（卡空闲时按序执行，产物落在 eval_data/results/，数字回填到本段注释）：
    #   1) uv run python -m know_rag.eval.sweep --what rerank \
    #        --values off,llm,cross_encoder --gold eval_data/gold.draft.jsonl
    #      → rerank_tradeoff.md（精度差值与延迟同表）——定 top_k2 与精排档位
    #   2) uv run python -m know_rag.eval.sweep --what answer_threshold \
    #        --values 0.30:0.90:0.02 --route vector --gold eval_data/gold.draft.jsonl
    #      → answer_threshold.csv（误拒率 ↔ 不可答误答率曲线）——定 answerable_min_score
    #   3) uv run python scripts/probe_vram_coexist.py → 三方并存峰值——定并发与错峰策略
    #   注意：gold.draft 出的数只作自比，verified gold 建好后同程序重跑一次才是对外口径。
    top_k1: int = Field(default=8, ge=1, le=100)  # 召回层，沿用 TS 规范 TOP_K1，待阶段 5 验证
    top_k2: int = Field(default=2, ge=1, le=20)   # 精排后进入上下文，沿用 TS 规范 TOP_K2，待扫参
    rrf_k: int = Field(default=60, ge=1)          # 业界默认，阶段 4 扫 {10,20,40,60,100} 后再定
    # 拒答闸门：低于此相似度分数不作为可答依据。TS 规范写 0.62 但代码从未实现。待阶段 5 曲线标定。
    answerable_min_score: float = Field(default=0.62, ge=0.0, le=1.0)
    # 个人记忆路召回门槛。TS 规范 0.78 未实现（代码里 0.7/0.3 加权）。待扫参。
    personal_min_similarity: float = Field(default=0.78, ge=0.0, le=1.0)
    doc_weight: float = Field(default=1.0, ge=0.0)      # 沿用 TS 规范；注意实际代码是 0.7
    personal_weight: float = Field(default=0.6, ge=0.0)  # 沿用 TS 规范；注意实际代码是 0.3

    # ── 分块（TS 版 types/index.ts:36-39 是拍的，阶段 1 之后扫参）────────
    chunk_max_chars: int = Field(default=1000, ge=100)
    chunk_overlap_chars: int = Field(default=200, ge=0)
    chunk_overlap_max_ratio: float = Field(default=0.5, ge=0.0, le=0.9)  # 防御钳制上限，同 TS 版

    # ── 上下文预算（阶段 6 亲手实现的对象）───────────────────────────────
    # 近重复判定阈值：Jaccard(字符 3-gram) ≥ 此值判为「同一条信息」，只留最高分那块。
    # 0.85 出自卡 15（相邻块/多篇笔记复制同一句话的场景），待 gold 上扫 {0.75,0.85,0.9}。
    dedup_jaccard_threshold: float = Field(default=0.85, ge=0.5, le=1.0)
    ctx_window_tokens: int = Field(default=8000, ge=2000)
    ctx_output_reserve: int = Field(default=1200, ge=0)
    ctx_tool_schema: int = Field(default=300, ge=0)
    ctx_system: int = Field(default=600, ge=0)
    ctx_memory: int = Field(default=800, ge=0)
    ctx_history: int = Field(default=1200, ge=0)
    ctx_tail_min_tokens: int = Field(default=200, ge=0)  # 尾部不足一块时，够这个额度才截半块进来

    # ── 阶段 6：多轮对话 / 认知追问 / 体系蒸馏 ──────────────────────────
    # 全部为链路边界值，不是「实测最优」：实测回填前不得对外宣称调过参。
    # 放进 config 是为了让业务码里不出现字面量阈值，且能在评测里扫参。
    chat_history_max_turns: int = Field(default=10, ge=1, le=50)       # 进上下文的最大历史轮数
    onboarding_max_rounds: int = Field(default=5, ge=1, le=20)          # 引导采集缺省轮数
    onboarding_max_rounds_limit: int = Field(default=20, ge=1, le=50)   # 调用方自定义轮数上界
    followup_max_rounds: int = Field(default=3, ge=1, le=10)            # 认知追问最大轮数
    cognition_thin_threshold: int = Field(default=3, ge=1, le=50)       # 低于此条数判为「薄」
    node_candidate_max: int = Field(default=6, ge=1, le=20)             # 单次蒸馏候选上限
    conflict_pair_max: int = Field(default=12, ge=1, le=100)            # 单次矛盾判定对数上限（成本闸门）
    chat_title_max_chars: int = Field(default=40, ge=8, le=120)         # 会话标题从真实问题截取的长度

    # ── 提示词与输出（阶段 7）─────────────────────────────────────────────
    # 卡 18 修复回路的重出次数上限。1 是缺省：一次修复≈输出 token 翻倍，
    # 触发率与额外成本要同表进评测（StructuredResult 记账），上限终值待真实修复率回填。
    schema_max_repairs: int = Field(default=1, ge=0, le=3)
    # 卡 19 第四步：非法引用的处置。strip=剥标记留答案；refuse=整条回退拒答。
    # TS 版只 log.warn——这一栏的存在就是「有引用样式」与「引用可验证」的分界。
    citation_invalid_policy: Literal["strip", "refuse"] = "strip"
    # 卡 19 的另一半：模型**一条引用都没写**时怎么办。上面那栏管「写了但写错（越界）」，
    # 这一栏管「压根没写」——两种脏法检测方式不同（一个看越界，一个看合法集是否为空），
    # 处置也不该绑在一起。默认 keep：没标引用不等于说错了，整条扔掉代价太高；
    # 但它必须被记进 trace、回给调用方，让「有答案」和「有依据的答案」在观测面上
    # 是两件事。2026-10-19 演示采集时两条成功回答的 citations 都是空的，
    # 而响应里没有任何字段说这件事——那次的静默就是这栏存在的理由。
    citation_missing_policy: Literal["keep", "refuse"] = "keep"

    # ── agent harness（阶段 8）────────────────────────────────────────────
    # 6 步上限的来历：检索→判断→补查→作答的最短链是 4 次模型输出，留 2 步容错。
    # 数字被调大的那天该问的是「agent 是不是在打转」，不是「上限够不够大」。
    agent_max_steps: int = Field(default=6, ge=1, le=20)

    # 长任务断点续传的进度目录（阶段 8 gate 5）。进度是本机运行时状态，
    # 与 data/ 同一条隐私线，不入库。
    checkpoints_dir: Path = Path("data/checkpoints")

    # /ask 链路 trace 的落盘目录（阶段 8 gate 4 的聚合数据源，8.5 replay 的地基）。
    # 含用户问题原文，与 data/ 同一条隐私线，不入库。
    traces_dir: Path = Path("data/traces")

    # 历史遗留：曾存在独立的「原生 /ask（BM25 评测档）」问答链路，其检索档配置
    # ask_route 已随该链路架构收敛被移除——前端只走 /api/v1 向量 RAG 一条链路，
    # 嵌入不可达时由 RetrievalService 诚实回退 BM25，不再有独立路由档位开关。

    # 鉴权开关（8.5 gate 6）。空 = 关闭（本机单用户默认）；
    # 设了值就必须带 X-Api-Key 或 Authorization: Bearer，否则 401（AIP004）。
    # 服务默认只绑 127.0.0.1（host 字段），改绑属于部署决策。
    auth_token: str = ""

    # 全局只读模式（阶段 0 安全护栏 kbWritable）。True 时所有写操作（POST/PUT/DELETE/PATCH）
    # 一律 403 fail-closed——即便某个路由忘了判只读，也由中间件兜底拒绝。
    # 默认 False（可写），设为 True 用于分发只读构建或防护误写。
    kb_readonly: bool = False

    # ── 时限与成本（沿用 TS 红线，成本熔断在阶段 8 装进 agent loop）──────
    ai_timeout_ms: int = Field(default=180_000, ge=1000)  # TS: AIF001 → HTTP 504
    llm_max_retries: int = Field(default=3, ge=0, le=10)  # TS: OpenAiCompatProvider 指数退避
    cost_confirm_threshold_tokens: int = Field(default=200_000, ge=0)  # TS 文档红线，代码未见执行点

    # ── 路径 ────────────────────────────────────────────────────────────
    data_dir: Path = Path("data")
    # 文本与元数据（documents / document_chunks）与向量分两个库文件：
    # 重嵌入是最频繁的操作，它不该碰文本表；重建索引 = 删 vectors.db 重跑 embed。
    know_db: Path = Path("data/know.db")
    vectors_db: Path = Path("data/vectors.db")
    corpus_dir: Path = Path("eval_data/corpus")
    gold_path: Path = Path("eval_data/gold.jsonl")
    # BM25 的 jieba 领域词典（scripts/build_user_dict.py 产出，需人工过目）。
    # 放 data/ 不入库：词典内容来自语料主题，与 gold 同一条隐私线。
    bm25_user_dict: Path = Path("data/user_dict.txt")
    probe_queries_path: Path = Path("eval_data/probe_queries.txt")
    results_dir: Path = Path("eval_data/results")


    # ── 认知内核（多源只读输入 → self-kb 单写产出）──────────────────────
    # 隔离边界（纠正）：用户要的「self-kb 独立 / 不与 kb-data 混放」指的是**产出隔离**
    # —— 事件 / 算子 / 内核只写 self-kb/，绝不回写用户已有资料库或通用 kb-data/。
    # **输入不是隔离的**：必须自动消费用户早已存在的真实资料，不能要求手工搬进
    # self-kb/records/ 才生效。此前把输入也切断是方向性错误。
    # 默认绝对路径 = Know 项目根下 self-kb/；可用 KNOW_SELF_KB_DIR 覆盖（测试隔离用）。
    self_kb_dir: Path = Path("D:/projects/SystemSOP/Know/self-kb")

    # 输入 A · 个人知识库（真实已存在的沉淀体系，只读自动消费）。
    # E:/Users/LENOVO/Documents/06-经验沉淀 由 00_沉淀体系说明.md 声明为唯一真源：
    #   Know画像导出/  = 个人档案 / 经历 / 经验 / 认知 / 思路（一手导出，带条号）
    #   总结沉淀记录/  = 按日期的真实复盘
    #   沉淀认知库/    = 认知成品
    #   蒸馏账本/      = 输入 B 的已蒸馏产物（trae/doubao/workbuddy/mimocode 四套 ledger）
    ck_personal_kb_roots: list[Path] = Field(
        default_factory=lambda: [Path("E:/Users/LENOVO/Documents/06-经验沉淀")]
    )
    # 大账本中间件（未蒸馏的原始池）不进蒸馏语料，避免把过程噪声当认知。
    ck_personal_kb_skip_names: list[str] = Field(
        default_factory=lambda: ["_work", "_logs", ".git", "node_modules"]
    )
    ck_personal_kb_exts: list[str] = Field(
        default_factory=lambda: [".md", ".txt", ".json", ".jsonl"]
    )
    # 单文件按此字符数切片（大文件如 450KB deeds 不能只取开头 2000 字）。
    # 切片按「逐文件轮转」发给蒸馏：第 1 轮覆盖全部真实文件，再取第 2 轮……
    # 上限受 ck_distill_max_batches × ck_distill_batch_chars 成本闸门约束，
    # 覆盖不到的部分由服务层如实回报，绝不假装全量蒸馏过。
    ck_record_chunk_chars: int = Field(default=6000, ge=500, le=60000)
    ck_record_max_chunks_per_file: int = Field(default=6, ge=1, le=50)

    # 个人画像落点（个人知识库内；写入前须已在 00_沉淀体系说明.md 写入路由表加行）。
    # 两层都沉淀：表面内容（事迹/过程/认知/经验/原话…分册）+ 认知内核（8 类算子 + context_block）。
    # 内核是 AI 学得像他的关键；表面条目是画像的血肉。真源是 self-kb 的 ck_entries/ck_operators，
    # 这些文件是维护出来的投影；手工输入走 self add（写表 + 重投影），不手改投影文件。
    profile_kb_dir: Path = Path("E:/Users/LENOVO/Documents/06-经验沉淀/个人画像")
    # 每批蒸馏最多抽几条表面条目（防 LLM 刷量凑数；0~条目质量优先）。
    ck_profile_max_entries_per_batch: int = Field(default=12, ge=1, le=50)
    ck_record_max_files: int = Field(default=200, ge=1, le=2000)
    # 输入 B · 6 工具原始会话的「记忆 / 记录」全量扫描，不再缩水到每工具 4 个文件。
    ck_session_max_files_per_tool: int = Field(default=120, ge=1, le=2000)
    # 蒸馏单次输出的 token 预算：events+operators+entries 同出，2000/4000 都会把 JSON 截断
    # （真机实测 char≈4500/8383 处断裂 → 修复回路耗尽 AIB005）。
    ck_distill_num_predict: int = Field(default=8000, ge=500, le=32000)

    # 6 个智能体工具的真实会话/记忆目录（已逐个核实存在，非猜测）。
    # 一个工具可能有多处根（如 opencode 分散在 cache/local/share/config）。
    agent_scan_roots: dict[str, list[Path]] = Field(
        default_factory=lambda: {
            "workbuddy": [Path("D:/SoftData/WorkBuddy")],
            "trae": [Path("C:/Users/LENOVO/.trae-cn")],
            "qoder": [Path("C:/Users/LENOVO/AppData/Roaming/com.qoder.app.stable")],
            "doubao": [Path("C:/Users/LENOVO/AppData/Local/Doubao")],
            "minimax": [Path("C:/Users/LENOVO/.minimax")],
            "opencode": [
                Path("C:/Users/LENOVO/.cache/opencode"),
                Path("C:/Users/LENOVO/.local/share/opencode"),
                Path("C:/Users/LENOVO/.config/opencode"),
            ],
        }
    )
    # 扫描纪律：扩展名白名单 + 单文件体积上限 + 跳过目录（锁/缓存/二进制）。
    self_scan_exts: list[str] = Field(
        default_factory=lambda: [".jsonl", ".json", ".md", ".txt", ".log"]
    )
    self_scan_max_file_bytes: int = Field(default=20 * 1024 * 1024, ge=1024)
    self_scan_skip_names: list[str] = Field(
        default_factory=lambda: [
            "node_modules", ".git", "__pycache__", ".venv", "venv",
            "Cache", "GPUCache", "Code Cache", "DawnGraphiteCache", "DawnWebGPUCache",
            "Local Storage", "Session Storage", "Application", "Cache_Data",
        ]
    )
    # 事件锚定铁律：每条算子挂 ≥ 此数真实事件才 established，否则 pending。
    ck_event_anchor_min: int = Field(default=3, ge=1, le=50)
    # 蒸馏单批材料字符预算（记录 + 行为信号合并）。qwen2.5:7b 上下文 32K，
    # 留足输出余量；批次由此预算切分，数 = ceil(总字符 / 预算)。待真机回填实测。
    ck_distill_batch_chars: int = Field(default=16000, ge=2000, le=60000)
    # 单次蒸馏最多喂给模型的批次数上限（成本闸门，非质量问题）。
    ck_distill_max_batches: int = Field(default=40, ge=1, le=200)
    # ── 认知内核「客观校验」机械指标阈值 ──────────────────────────────
    # 纪律：这些是链路边界值，**不是实测最优**；真机金标准语料上标定前不得对外宣称调过参。
    # 事件可映射率：含事实性断言的句子与真实事件/记录语料的字符 3-gram 覆盖率
    # ≥ 此值才判「可映射」。用于反编造核验，不靠 LLM 自评。
    ck_event_map_min_coverage: float = Field(default=0.34, ge=0.0, le=1.0)
    # 声纹统计基线：机械实测 self-kb/records 真实语料时最多取多少文件。
    # 基线为 None 时声纹距离如实返回 None，绝不填默认值。
    ck_voice_baseline_max_files: int = Field(default=50, ge=1, le=500)
    # 事实句判定：句中出现数字 / 年份 / 百分比 / 引号内容即视为含事实性断言。
    # 只有事实句进入可映射率统计；无事实句则该项不可测（返回 None）。
    ck_factual_marker_min_len: int = Field(default=2, ge=1, le=20)
    # 机械声纹保真分的归一化封顶值与禁忌词惩罚（链路边界值，待真机语料标定）。
    # 原先散落在 _voice_metrics 里是字面量，违反「阈值唯一入口」红线，故收拢至此。
    ck_voice_var_cap: float = Field(default=200.0, ge=1.0, le=10000.0)
    ck_voice_comma_density_cap: float = Field(default=0.06, ge=0.001, le=1.0)
    ck_voice_short_ratio_cap: float = Field(default=0.2, ge=0.01, le=1.0)
    ck_voice_forbidden_penalty: float = Field(default=0.3, ge=0.0, le=1.0)
    # 通用 AI 八股机械闸门：命中不同套话标记 ≥ 此数即判「生成层没真正装载内核」。
    # 真机 qwen2.5:7b 曾产出分点八股文，却被 LLM 自评的两项语义比率抬到高分；
    # 这个机械项只提供客观反证，不参与四项求分，命中过多时否决 overallMeNess。
    ck_ai_flavor_min_hits: int = Field(default=3, ge=1, le=30)


@lru_cache
def get_settings() -> Settings:
    return Settings()
