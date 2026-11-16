"""冻结前端重写基线：可回滚源树备份 + 前后端契约快照 + e2e 关键选择器清单。

运行：python test-artifacts/rewrite-baseline/freeze_baseline.py
产出全部落在 test-artifacts/rewrite-baseline/ 下，不改动任何运行时源码。
契约提取口径与项目自带 contract_diff.py 完全一致，避免归一化假阳性。
"""
from __future__ import annotations

import datetime
import hashlib
import json
import pathlib
import re
import shutil

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[1]

# ---------- 1. 可回滚备份 ----------
DIR_BACKUPS = {
    "src-client": "src/client",
    "src-renderer": "src/renderer",
    "src-cli": "src/cli",
    "archive": "archive",
    "recover_python": "recover_python",
    "src-know_rag": "src/know_rag",
    "dist-client": "dist/client",
}
FILE_BACKUPS = {
    "mock_backend.py": "mock_backend.py",
    "index.html": "index.html",
    "package.json": "package.json",
    "tailwind.config.ts": "tailwind.config.ts",
    "vite.config.ts": "vite.config.ts",
    "tsconfig.json": "tsconfig.json",
    "tsconfig.client.json": "tsconfig.client.json",
    "tsconfig.main.json": "tsconfig.main.json",
    "tsconfig.renderer.json": "tsconfig.renderer.json",
    "tsconfig.cli.json": "tsconfig.cli.json",
    "contract_diff.py": "contract_diff.py",
    "e2e-desktop.cjs": "e2e-desktop.cjs",
    "drive-cdp.cjs": "drive-cdp.cjs",
    "drive-electron.cjs": "drive-electron.cjs",
    "desktop.html": "desktop.html",
    "simple-main.js": "simple-main.js",
    "launch-know.cmd": "launch-know.cmd",
    "src-main-index.ts": "src/main/index.ts",
    "src-preload-index.ts": "src/preload/index.ts",
}

for out_name, rel in DIR_BACKUPS.items():
    src = ROOT / rel
    dst = HERE / out_name
    if not src.is_dir():
        print(f"SKIP_DIR {rel} (missing)")
        continue
    if dst.exists():
        print(f"BACKUP_DIR {rel} -> {out_name} (already exists, skip)")
        continue
    shutil.copytree(src, dst)
    print(f"BACKUP_DIR {rel} -> {out_name} ({sum(1 for _ in dst.rglob('*') if _.is_file())} files)")

for out_name, rel in FILE_BACKUPS.items():
    src = ROOT / rel
    if not src.is_file():
        print(f"SKIP_FILE {rel} (missing)")
        continue
    shutil.copy2(src, HERE / out_name)
    print(f"BACKUP_FILE {rel} -> {out_name}")

# ---------- 2. 前端契约（口径同 contract_diff.py） ----------
call = re.compile(
    r"client\.(get|post|put|delete|patch)\b(?:<[^;]{0,200}?>)?\s*\(\s*[\`'\"]/([^\`'\"]*)",
    re.DOTALL,
)
front: dict[tuple[str, str], str] = {}
for p in (ROOT / "src/client").rglob("*"):
    if p.suffix not in (".ts", ".tsx"):
        continue
    text = p.read_text(encoding="utf-8", errors="ignore")
    for m in call.finditer(text):
        raw = "/" + m.group(2)
        norm = re.sub(r"\$\{[^}]*\}", "{}", raw)
        line = text.count("\n", 0, m.start()) + 1
        front.setdefault(
            (m.group(1).upper(), norm),
            f"{p.relative_to(ROOT).as_posix()}:{line}",
        )

# ---------- 3. 后端 /api/v1 路由 ----------
v1txt = (ROOT / "know-rag/src/know_rag/api/v1.py").read_text(encoding="utf-8")
back: dict[tuple[str, str], str] = {}
route_re = re.compile(
    r"@(v1|internal)\.(get|post|put|delete|patch|api_route)\(\"([^\"]+)\""
    r"(?:,\s*methods=\[([^\]]+)\])?"
)
for m in route_re.finditer(v1txt):
    router, method, raw = m.group(1), m.group(2), m.group(3)
    norm = re.sub(r"\{[^}]+\}", "{}", raw)
    if router == "internal":
        norm = norm.replace("/internal", "", 1)
    if m.group(4):
        methods = re.findall(r"\"([A-Z]+)\"", m.group(4))
    elif method == "api_route":
        methods = ["GET", "POST", "PUT", "DELETE", "PATCH"]
    else:
        methods = [method.upper()]
    for meth in methods:
        back.setdefault((meth, norm), router)

front_list = [
    {"method": k[0], "path": k[1], "site": v} for k, v in sorted(front.items())
]
back_list = [
    {"method": k[0], "path": k[1], "router": v} for k, v in sorted(back.items())
]
missing = sorted(set(front) - set(back))

(HERE / "contract-front.json").write_text(
    json.dumps({"count": len(front_list), "items": front_list}, ensure_ascii=False, indent=2),
    encoding="utf-8",
)
(HERE / "contract-back.json").write_text(
    json.dumps({"count": len(back_list), "items": back_list}, ensure_ascii=False, indent=2),
    encoding="utf-8",
)

# ---------- 4. e2e 依赖的关键选择器 ----------
e2e = (ROOT / "e2e-desktop.cjs").read_text(encoding="utf-8", errors="ignore")


def uniq(seq: list[str]) -> list[str]:
    seen: set[str] = set()
    out = []
    for s in seq:
        if s not in seen:
            seen.add(s)
            out.append(s)
    return out


nav_pairs = uniq(re.findall(r"\['([^']+)',\s*'[^']+',\s*'(/[^']+)'\]", e2e))
nav_titles = [t for t, _ in nav_pairs]
nav_routes = [r for _, r in nav_pairs]
title_selectors = uniq(re.findall(r"\[title=\\?\"?([^\"\\\]]+)\\?\"?\]", e2e))
placeholder_selectors = uniq(re.findall(r"\[?placeholder\*=\\?\"?([^\"\\\]]+)\\?\"?\]?", e2e))
testid_selectors = uniq(re.findall(r"\[data-testid=\\?\"?([^\"\\\]]+)\\?\"?\]", e2e))
data_selectors = uniq(re.findall(r"\[(data-[a-z-]+)=", e2e))
role_selectors = uniq(re.findall(r"\[role=\\?\"?([^\"\\\]]+)\\?\"?\]", e2e))
aria_selectors = uniq(re.findall(r"\[aria-([a-z-]+)=", e2e))
click_texts = uniq(re.findall(r"clickText\(\s*'([^']+)'", e2e))
wait_texts = uniq(re.findall(r"waitText\(\s*'([^']+)'", e2e))

selectors = {
    "nav": [{"title": t, "route": r} for t, r in zip(nav_titles, nav_routes)],
    "title_selectors": sorted(
        x for x in uniq(title_selectors + re.findall(r"clickSel\('\[title=\"([^\"]+)\"\]'\)", e2e))
        if "${" not in x
    ),
    "placeholder_selectors": sorted(placeholder_selectors),
    "data_testid_selectors": sorted(testid_selectors),
    "data_attribute_selectors": sorted(data_selectors),
    "role_selectors": sorted(role_selectors),
    "aria_attribute_selectors": sorted(aria_selectors),
    "click_text_targets": sorted(click_texts),
    "wait_text_targets": sorted(wait_texts),
    "raw_critical": [
        '[title="工作台"]', '[aria-label="展开文件树"]',
        '[data-select-path="notes/architecture.md"]',
        'input[placeholder*="过滤文件"]', 'input[placeholder*="api.openai.com"]',
        'input[placeholder*="输入新标签"]', 'input[placeholder*="新主题名"]',
        'input[placeholder*="输入命令"]', 'input[placeholder*="研究笔记"]',
        '[role="switch"]', 'textarea', '[data-testid="kb-graph-canvas"]',
        '[data-sonner-toast] [data-close-button]', 'main iframe',
    ],
}
(HERE / "e2e-selectors.json").write_text(
    json.dumps(selectors, ensure_ascii=False, indent=2), encoding="utf-8"
)

# ---------- 5. 清单 ----------
def sha(rel: str) -> str | None:
    p = ROOT / rel
    if not p.is_file():
        return None
    return hashlib.sha256(p.read_bytes()).hexdigest()[:16]


manifest = {
    "frozenAt": datetime.datetime.now().isoformat(timespec="seconds"),
    "root": str(ROOT),
    "purpose": "前端全面重写 v2 的可回滚基线 + 契约回归基准",
    "frontContractCount": len(front_list),
    "backRouteCount": len(back_list),
    "contractMissingCount": len(missing),
    "contractMissing": [{"method": m, "path": p} for m, p in missing],
    "e2eNavCount": len(nav_routes),
    "backupDirs": list(DIR_BACKUPS),
    "backupFiles": list(FILE_BACKUPS),
    "keyFileSha256Prefix": {
        rel: sha(rel)
        for rel in [
            "src/client/shared/api/client.ts",
            "src/client/app/layout/AppShell.tsx",
            "know-rag/src/know_rag/api/v1.py",
            "know-rag/src/know_rag/api/main.py",
            "know-rag/src/know_rag/config.py",
            "e2e-desktop.cjs",
        ]
    },
    "note": "契约口径与 contract_diff.py 一致；原生 /ask、/ask/stream 属 main.py，不在 /api/v1 计数内。",
}
(HERE / "manifest.json").write_text(
    json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
)

print()
print(f"FRONT={len(front_list)} BACK={len(back_list)} MISSING={len(missing)}")
print(f"E2E_NAV={len(nav_routes)} TITLES={len(selectors['title_selectors'])} PLACEHOLDERS={len(selectors['placeholder_selectors'])}")
print("BASELINE_OK")
