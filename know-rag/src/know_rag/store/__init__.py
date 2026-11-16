"""存储层：文本/元数据在 SQLite（`ingest/store.py`），向量在 sqlite-vec（`sqlite_vec.py`）。

分开放的理由写在 `sqlite_vec.py` 顶部：重嵌入不该碰文本表。
"""
