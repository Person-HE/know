"""Direct proof that the vector-RAG chain is live: embed -> index -> KNN."""
import sys, time
sys.path.insert(0, r"D:/projects/SystemSOP/Know/know-rag/src")
import know_rag.api.v1 as m

t0 = time.time()
print("[1] embed_available =", m._embed_available())
assert m._embed_available(), "Ollama/nomic-embed-text not reachable"

print("[2] embed 2 sample texts ...")
vecs = m._embed_texts(["本地知识库由纯 Python 后端扫描文件夹生成", "Know 是本地优先的桌面应用"])
print("    dims:", [len(v) for v in vecs], "L2 norms:", [round(sum(x*x for x in v)**0.5, 4) for v in vecs])
assert all(len(v) == 768 for v in vecs), "dimension mismatch"
assert all(abs(sum(x*x for x in v)**0.5 - 1.0) < 1e-3 for v in vecs), "not unit-normalized"

print("[3] ensure_seed + scan kb 1 ...")
m.ensure_seed()
kb = m.get_kb(1)
docs = m.scan_kb(kb)
chunks = m.build_chunks(docs)
print("    docs:", len(docs), "chunks:", len(chunks))
m._ensure_vec_tables()
idx = m._index_kb(1, chunks)
print("    index result:", idx)

print("[4] vector KNN search for '本地知识库能做什么' ...")
hits = m._vec_search(1, "本地知识库能做什么", 5)
print("    hits:", len(hits))
for h in hits:
    print(f"    - score={h['score']} rel={h['relPath']} :: {h['text'][:40]!r}")
assert hits, "vector search returned nothing"
assert all(0.0 <= h["score"] <= 1.0 for h in hits), "score out of range"

print(f"\n[OK] vector RAG chain live in {time.time()-t0:.1f}s")
