import os
import sqlite3

db = os.path.expandvars(r"%APPDATA%\KnowledgeBase\knowledge.db")
con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
tables = [r[0] for r in con.execute("select name from sqlite_master where type='table'")]
print("tables:", tables)
print("document cols:", [r[1] for r in con.execute("pragma table_info(document)")])
for row in con.execute(
    "select kb_id, count(*), sum(size_bytes), sum(length(parsed_text or '')) from document group by kb_id"
):
    print("kb:", row)
for row in con.execute("select id, name, path from kb"):
    print("kbmeta:", row)
