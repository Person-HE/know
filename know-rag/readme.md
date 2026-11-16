# know-rag

私有文档 RAG 服务（Python 3.11 + FastAPI + Ollama）。改造蓝图与分阶段执行手册见 `../docs/py-refactor/`。

**口径（2026-10-16 定死）**：这个项目对外只有一套后端，就是这个 `know-rag/`。
旧的 TypeScript 桌面端在迁移期只是还在跑的老壳：它的 `knowledge.db` 不参与任何统计，
它的代码不作任何对齐基准，它的名字不进简历与面试叙述。
本仓库注释里出现的 `xxx.ts:123` 只是「这条防御的来历」，属于读过的旧实现，不属于交付内容。
所有指标一律由 `uv run know-rag eval` / `probe` 在本仓库的 `data/know.db` 上产生。

**当前进度：阶段 1 完成（真实语料已切块落库，向量与检索未接入）。**
`/health` 里的 `retrieval_enabled: false`、`/ask` 里的
`degraded: true, degrade_reason: "stage0_no_retrieval"` 就是这件事的自报状态——这个项目里
任何比阶段实况更强的说法都视为缺陷。
阶段 1 的交付物是 `eval_data/results/ingest_report.md`：扫到 459 候选、325 篇入库 / 7697 块 /
失败 0 篇 / 孤儿块 0，六条 gate 里只有「你手写的 chunker 四条测试」还是未判定状态（报表里如实写着）。
这份报表在 `.gitignore` 内——里面是他真实文档的相对路径与标题；
仓库提交的是形态（`eval_data/corpus_plan.example.json`）和汇总数字（本节与 CHANGELOG）。

## 前置条件

- Python 3.11 + [uv](https://docs.astral.sh/uv/)
- Ollama，且模型已拉取：`ollama pull bge-m3`（嵌入，1024 维）、`ollama pull qwen2.5:7b`（生成）
- **Windows 上 Ollama 非常驻服务**，跑之前确认它在监听：
  `curl http://127.0.0.1:11434/api/tags` 有返回即可；没有就 `ollama serve`
- 全程本地模型，**不需要任何 API Key**，不依赖 Docker（容器化那一档本项目不做，见 `../docs/py-refactor/08`）

## 命令

| 命令 | 作用 |
|---|---|
| `uv sync --all-groups` | 装依赖（含 dev：pytest / ruff / mypy） |
| `uv run know-rag up` | 起服务，默认 `127.0.0.1:8000`，自动文档在 `/docs` |
| `uv run know-rag check` | 跑阶段 0 的 gate 自检，**打印实测数字**（维度、模长、跨语种 cos、mypy 结果） |
| `uv run know-rag ingest` | 阶段 1：按 `data/corpus_plan.json` 摄取语料、切块落库、出报表并自判 6 条 gate |
| `uv run pytest` | 全量测试。无 Ollama 时 `uv run pytest -m "not requires_ollama"` |
| `uv run mypy src` | strict 类型检查，必须零错误 |
| `uv run ruff check src tests scripts` | lint（中文注释的全角标点歧义类已显式关闭，理由见 `pyproject.toml`） |

`ingest` 要有前置：先把 `eval_data/corpus_plan.example.json` 复制成 `data/corpus_plan.json`
并改成自己机器上的真实目录（真路径不进仓库，`.gitignore` 已挡），再
`uv run python scripts/inventory_corpus.py` 出清点——清点脚本读的就是这份计划，
没有它就直接报「处置」并退出，不会拿一套默认目录替你猜。首次跑 gate2「同输入同输出」必然报「未判定」，
**再跑第二次**才判得成——这是刻意的，拿一次的数字和自己比是假绿。
gate2 比的是**逐篇指纹**（内容哈希 + 块数），不是聚合总数：他的目录天天在编辑，
总数必然漂，把「他改了文档」判成「摄取坏了」就成了每次都响的假警报。
`--skip-chunker-gate` 只在你还没写完 `tests/test_chunker.py` 时用。

`eval` / `sweep` / `demo` 子命令随阶段 3、5 加入。

> 入口是 `know_rag.cli:main`（不是 `api.main:run`）。写错的后果本机真遇到过：
> `know-rag check` 不报错，而是静静拉起 uvicorn。现在有测试直接读 `pyproject.toml` 钉住它。

## 问答接口（阶段 0：无检索直答）

推荐用冒烟脚本（httpx 强制 UTF-8，中文问题一定能发出去）：

```bash
uv run python scripts/smoke_ask.py
```

要用 curl 留证据，**必须走文件体**：

```bash
curl -X POST http://127.0.0.1:8000/ask \
  -H 'Content-Type: application/json' \
  --data-binary @question.json     # question.json 存成 UTF-8 无 BOM
```

命令行里内联中文在这台 Windows 上会得到 `400`——客户端按 GBK 码页编码请求体，
框架收到非法 UTF-8 直接拒，请求没进业务码。这是实测对照过的结论
（ASCII 体内联 200 / UTF-8 文件体 200 / 内联中文 400），不是服务端解析 bug。

返回带 `trace_id`、`usage`，以及 `degraded: true` + `degrade_reason: "stage0_no_retrieval"`。

## 错误响应统一出口

不管失败来自业务码、pydantic 校验还是框架本身，形态只有一个：

```json
{"ok": false, "code": "AIP001", "message": "请求参数校验失败",
 "trace_id": "28eecf498659",
 "detail": {"errors": [{"type": "string_too_short", "loc": ["body", "question"],
             "msg": "String should have at least 1 character", "input": "",
             "ctx": {"min_length": 1}}]}}
```

状态码保留框架约定（校验失败 422、请求体不可解析 400、AI 超时 504…），
`code` 才是业务分类；`trace_id` 同时出现在响应头 `X-Trace-Id` 和每条日志里，
报障时能拿它对上后端日志。`detail.errors` 给的是结构化 `loc`，不是给人看的字符串。

## 目录纪律

```
src/know_rag/
├── domain/      只有类型与 Protocol，不 import 第三方库
├── ingest/      阶段 1：plan→scan→readers→chunker→store，pipeline 只做编排，report/gates 只讲数字
├── config.py    所有阈值的唯一入口，每个数带出处标注（实测 / 待扫参）
├── errors.py    错误码 + 「同一故障在不同链路不同语义」这条纪律
├── logging.py   structlog + trace_id 中间件 + span 计时
└── cli.py       子命令入口（本机无 make，所以不做 Makefile）
```

`ingest/` 的分工不是摆好看，是被两类事故逼出来的：
「哪些文件算他的材料」（scan 的黑名单与图片引用判据）和
「数字怎么讲给人听」（report/gates）如果和落库逻辑写在一个文件里，
gate 就会被顺手写成恒真——第一版 gate1 就是这么错的，现在有测试钉着。

业务码不得直接 `import httpx` / `sqlite3`，一律走 `domain/ports.py` 的协议——
哪天换向量存储或换嵌入部署时，「业务码不动、只换一个实现类」这句话全靠它
（这一档现在不排期；`tests/test_sqlite_vec.py` 里的端口一致性断言是它现在的唯一实证）。

## 已知的事实性约束（不当 bug 藏着）

- **归一化是端点的性质，不是模型的性质**：同一个 bge-m3、同一个词，
  旧端点 `/api/embeddings` 实测模长 **26.62**（未归一化），现用端点 `/api/embed` 实测 **1.0**。
  `cos = 1 − d²/2` 只在单位向量下成立，所以归一化是正确性前提而非优化项，
  并且**无条件做**（对单位向量幂等，多一次除法换掉一整类不对称事故），
  落地在阶段 2 的 `embedding/normalize.py`。详见 `../docs/py-refactor/01_环境实测与约束.md` 第六节。
- 本机 GitHub HTTPS 不通（仅 SSH 可用），所以依赖只走 PyPI、模型只走 Ollama registry 与 hf-mirror。
  任何 `git+https://` 依赖在本仓库视为不可复现，禁止引入。
- **第一次 `/ask` 慢是模型冷载入**：实测 20.5s（首次）→ 1.2-1.3s（热态）。别把它当成超时或链路故障，
  `config.ai_timeout_ms` 的 180s 余量就是为此留的。
- **改完代码别信 uvicorn 的自动重载**：本机实测 `Reloading...` 打印之后几分钟，活服务仍返回改动前的响应体。
  权威口径是 `uv run pytest`（TestClient 直接读盘）；要看活服务就杀进程重启。
- **15.2 GB 的机器上，生成模型不能和常驻服务抢内存**：本机实测 ComfyUI + IndexTTS 在跑时
  `qwen2.5:7b` 载入失败，Ollama 返回 500 `unable to allocate CPU buffer`，
  当时可用物理内存只剩 2.0 GB（总 15.2 GB / 负载 86%）。腾出内存后同一套测试 3.60 秒全绿。
  所以带 `requires_ollama` 的测试失败时先看内存，别当业务 bug 改代码。
- **偏移量口径 = 换行归一化后的文本**，不是磁盘字节。`Path.write_text` 在 Windows 会把 `\n` 写成 `\r\n`，
  本批 325 篇里 116 篇命中，不归一 `end_offset` 就会大于文本长度（实测 3000 > 2880）。
  引用回跳按文本匹配，别按字节 seek。
- **本批语料里没有 pdf/docx 真实样本**（202 md + 123 txt），`_read_pdf`/`_read_docx` 只有合成测试覆盖。
  「支持四种格式解析」这句话在拿他的 pdf 跑过之前不许对外说。
- **OCR 未接**：本机无 tesseract（PATH、`C:/Program Files/Tesseract-OCR`、pytesseract 三条都实测为无）。
  语料里 ≥2000 字节的图片 640 张、被文档引用的 0 张，所以本阶段 OCR 收益为零；
  只有被引用的图片才记为 AIB002 待办，其余只计数不进失败清单（否则 640 行噪声会埋掉真失败）。
