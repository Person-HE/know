"""know_rag —— 私有文档 RAG 服务（TS 版 kb-tool 的第二实现）。

包结构纪律（对应 `../docs/py-refactor/00_改造总蓝图.md` 第 2.2 节的目录表）：

    domain/    只有类型与协议，不 import 任何第三方库 —— 换存储/换模型时这一层不动
    embedding/ llm/ store/ retrieval/ context/ prompts/ harness/ eval/ api/

业务码不得直接 `import httpx` / `import sqlite3`，一律经 `domain/ports.py` 的协议。
这条不是风格问题：哪天要把 SQLite+sqlite-vec 换成别的向量存储时，
「业务码不动、只换一个实现类」这句话的可信度全靠它。
（换存储这一档本项目现在不排期，见 `../docs/py-refactor/08`：阶段 9 已由本人裁定不做。）
"""

__version__ = "0.1.0"
