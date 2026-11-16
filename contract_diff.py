"""比对前端 API 调用路径 与 know-rag /api/v1 适配层路由，找出真实缺失项。

支持跨行调用：client.post<...>(
  `/path/...`,
)
"""
import re
import pathlib

ROOT = pathlib.Path(__file__).parent

# ---- 1. 前端所有 client.<method>(...) 调用路径（跨行）----
front = {}
# 找到 client.<method> 后，允许泛型/换行，取后面第一个以 / 开头的字符串字面量
call = re.compile(
    r"client\.(get|post|put|delete|patch)\b(?:<[^;]{0,200}?>)?\s*\(\s*[\`'\"]/([^\`'\"]*)",
    re.DOTALL,
)
for p in (ROOT / "src/client").rglob("*"):
    if p.suffix not in (".ts", ".tsx"):
        continue
    text = p.read_text(encoding="utf-8", errors="ignore")
    for m in call.finditer(text):
        raw = "/" + m.group(2)
        norm = re.sub(r"\$\{[^}]*\}", "{}", raw)
        line = text.count("\n", 0, m.start()) + 1
        front.setdefault((m.group(1).upper(), norm), f"{p.name}:{line}")

# ---- 2. 适配层路由 ----
v1txt = (ROOT / "know-rag/src/know_rag/api/v1.py").read_text(encoding="utf-8")
back = {}
for m in re.finditer(r"@(v1|internal)\.(get|post|put|delete|patch|api_route)\(\"([^\"]+)\"(?:,\s*methods=\[([^\]]+)\])?", v1txt):
    router, method, raw = m.group(1), m.group(2), m.group(3)
    norm = re.sub(r"\{[^}]+\}", "{}", raw)
    if router == "internal":
        norm = norm.replace("/internal", "", 1)
    methods = []
    if m.group(4):
        methods = re.findall(r"\"([A-Z]+)\"", m.group(4))
    elif method == "api_route":
        methods = ["GET", "POST", "PUT", "DELETE", "PATCH"]
    else:
        methods = [method.upper()]
    for meth in methods:
        back.setdefault((meth, norm), router)

front_paths = {(meth, path) for meth, path in front}
print("front (method,path):", len(front_paths), " back (method,path):", len(back))
print()
missing = sorted(front_paths - set(back))
print("=== 前端调用但适配层【真实缺失】(method, path) ===")
for key in missing:
    print(f"  {key[0]:6s} {key[1]:52s} <- {front[key]}")
print("count =", len(missing))
print()
print("=== 仅路径相同但方法不同的（可能是假阳性，人工核对）===")
for meth, path in missing:
    same = [m for m, pth in back if pth == path]
    if same:
        print(f"  front {meth:6s} {path:52s} ; back has {same}")
