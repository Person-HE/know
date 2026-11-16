"""Agent 会话数据自动扫描：递归遍历 6 个真实工具目录，抽"他怎么用 AI"的行为信号。

设计纪律（见 cogkernel-design.md 2.0）：
- 路径全从 config.agent_scan_roots 取，不在代码里硬编码。
- 扩展名白名单 + 单文件体积上限 + 跳过缓存/锁目录。
- 稀疏源如实报"未命中"，绝不编造命中数。
- Doubao 的 Chrome Local Storage 是二进制 LevelDB，解码失败/不可打印比过高则跳过，
  不污染蒸馏语料，也不假装读到了内容。

性能与诚实并重：扫描阶段只读每个文件头 64KB 判定是否文本（不把整文件读进内存），
并设每工具文件上限，避免遍历 Doubao/WorkBuddy 等巨型目录时卡死。
"""
from __future__ import annotations

import logging
import os
import re
from pathlib import Path
from typing import Any

from know_rag.config import Settings, get_settings

_log = logging.getLogger("know_rag.self.scan")

# 设计稿 2.0 表对每工具有静态"期望信号强度"，如实标注（不替代实际命中）。
EXPECTED_YIELD: dict[str, str] = {
    "workbuddy": "high",
    "trae": "high-medium",
    "qoder": "medium-low",
    "doubao": "low-medium",
    "minimax": "low",
    "opencode": "low",
}

# 扫描阶段只取文件头这么多字节判定是否文本（避免整文件读入内存卡死）。
# 8KB 足以区分 UTF-8 文本与 Chrome LevelDB 二进制；旧值 64KB 让每个候选文件
# 多跑 65536 次 Python 字符循环，6 个巨型目录累计把单次扫描拖到分钟级。
SCAN_SAMPLE_BYTES = 8 * 1024
# 单工具扫描文件上限（防 Doubao/WorkBuddy 等巨型目录失控；兼顾信号量与速度）。
SCAN_MAX_FILES_PER_TOOL = 2500
# 默认递归深度上限（防浏览器数据等深层目录拖垮扫描）。
SCAN_MAX_DEPTH = 9


def _read_sample(path: Path, byte_budget: int = SCAN_SAMPLE_BYTES) -> tuple[str | None, str | None]:
    """只读文件头 byte_budget 字节尝试解码；返回 (text_sample, error)。"""
    try:
        with open(path, "rb") as fh:
            raw = fh.read(byte_budget)
    except OSError as exc:
        return None, f"read_failed:{exc}"
    for enc in ("utf-8", "utf-16", "gb18030"):
        try:
            return raw.decode(enc), None
        except (UnicodeDecodeError, ValueError):
            continue
    return None, "binary_decode_failed"


def _read_text(path: Path, byte_budget: int = 256 * 1024) -> tuple[str | None, str | None]:
    """蒸馏时取全文（截断到 byte_budget）。返回 (text, error)。"""
    try:
        with open(path, "rb") as fh:
            raw = fh.read(byte_budget)
    except OSError as exc:
        return None, f"read_failed:{exc}"
    for enc in ("utf-8", "utf-16", "gb18030"):
        try:
            return raw.decode(enc), None
        except (UnicodeDecodeError, ValueError):
            continue
    return None, "binary_decode_failed"


def _is_printable(text: str, threshold: float = 0.4,
                  sample_chars: int | None = None) -> bool:
    """不可打印字符（除空白）占比超过阈值 → 判定为二进制残留，丢弃。

    sample_chars 只给「扫描阶段」用：二进制文件在文件头就能判出来，无需逐字符跑完整段。
    收集蒸馏正文时传 None（检查全文），保持语料严格性不变。
    """
    if not text:
        return False
    sample = text[:sample_chars] if sample_chars else text
    bad = sum(1 for ch in sample if not (ch.isprintable() or ch in "\r\n\t\f\v "))
    return (bad / len(sample)) <= threshold


# ── 会话语料筛选（真机诊断后新增）────────────────────────────────────────────
# 真实负结果：按 os.walk 顺序取「每工具前 N 个文件」时，命中的全是根目录应用配置
# （.connectors-marketplace.meta.json / argv.json / installed-plugins.json /
#  notification-preferences.v1.json），而真正的会话富矿在深层目录：
# trae memory/**/session_memory_*.jsonl（intent/actions/outcome/learned，天然是事件）、
# doubao .sessions/**/assignment.md（带情绪的真实纠正）、workbuddy projects/*.jsonl
# 与 MEMORY.md。结果蒸馏材料里一个可锚定的真实事件都没有，validator 只能如实拒绝。
#
# 纪律：用「通用词规则 + 文件大小」打分，不硬编码任何工具的项目名或具体路径清单；
# 分数为 0 的文件不进入蒸馏语料（仍可计入扫描命中，命中数不等于会话数）。
_SIGNAL_WEIGHTS: tuple[tuple[str, int], ...] = (
    ("session_memory", 9), ("project_memory", 9), ("assignment", 9),
    ("user_profile", 8), ("trajectory", 7), ("transcript", 7),
    ("conversation", 6), ("memory", 6), ("session", 5), ("message", 5),
    ("history", 3), ("audit-log", 2), ("learned", 2), ("note", 2), ("project", 1),
)

# 应用配置 / 元数据 / 插件骨架 / 遥测：不是用户认知事件，不进蒸馏语料。
# 注意不能用「路径段以点开头」当噪声判据——真实会话常存于 .sessions / .workbuddy 下。
_CONFIG_NOISE_RE = re.compile(
    r"(^|[/\\])("
    r"\.?builtin[-_]skills|builtin[-_]skills|prompt[-_]common|fragments|templates|"
    r"references|docs|diagnostics|telemetry|crash[-_]feedback[^/\\]*|"
    r"node_modules|__pycache__|plugins[/\\]cache"
    r")([/\\]|$)"
    r"|[-_.](config|settings|preferences|meta|manifest|package|installed|plugins?|"
    r"cache|etag|failover|argv|lock|epoch|activation|notification|onboarding|marketplace)"
    r"|(^|[/\\])(metrics|gpu[-_]runtime|current[-_]session)\.(json|jsonl)$",
    re.I,
)

# 候选遍历上限：只 stat 不读全文，防超大目录失控。
SCAN_MAX_CANDIDATE_FILES = 60_000


def _session_signal_score(rel: str, size: int) -> int:
    """路径/文件名携带的「真实会话信号」强度；0 表示不是会话语料。"""
    low = rel.lower().replace("\\", "/")
    name = low.rsplit("/", 1)[-1]
    if name.startswith(".") and not name.startswith(".session"):
        return 0
    if _CONFIG_NOISE_RE.search(low):
        return 0
    score = sum(weight for kw, weight in _SIGNAL_WEIGHTS if kw in low)
    if score <= 0:
        return 0
    if name.endswith(".jsonl"):
        score += 2
    elif name.endswith(".md"):
        score += 1
    # 真实会话 transcript 通常落在 projects/ 段下，但文件往往很大（几百 KB），
    # 不加这分会被根目录的小模板文档挤掉。
    if "/projects/" in ("/" + low):
        score += 6
    if size < 40:  # `{}` / 2 字节空壳占位文件；短但真实的纠正记录不应误杀
        return 0
    if size <= 100_000:  # 单段完整可读，事件密度最高
        score += 3
    elif size <= 1_000_000:
        score += 1
    return score


def _looks_like_natural_text(text: str, max_weird_ratio: float = 0.03) -> bool:
    """拦住「GB18030 兜底解码把二进制数据误判成中文」的情况。

    _read_text 依次尝试 utf-8 / utf-16 / gb18030；GB18030 几乎能把任意字节解成
    CJK 字符，导致 Chrome LevelDB 二进制残片通过 _is_printable（CJK 都算可打印）
    混进蒸馏语料。正常中文/英文语料里私用区、替换符、CJK 扩展 A/B、韩文音节、
    兼容表意文字的占比极低，乱码里占比很高，据此判定。
    """
    if not text:
        return False
    sample = text[:8000]
    weird = 0
    for ch in sample:
        cp = ord(ch)
        if (
            0xE000 <= cp <= 0xF8FF          # 私用区
            or cp == 0xFFFD                  # 替换符
            or 0xD800 <= cp <= 0xDFFF       # 代理区
            or 0x3400 <= cp <= 0x4DBF       # CJK 扩展 A（生僻）
            or 0x20000 <= cp <= 0x3FFFF     # CJK 扩展 B+
            or 0xAC00 <= cp <= 0xD7AF       # 韩文音节
            or 0xF900 <= cp <= 0xFAFF       # CJK 兼容表意文字
            or cp == 0 or 0x80 <= cp <= 0x9F  # NUL / C1 控制字符
        ):
            weird += 1
    return (weird / len(sample)) <= max_weird_ratio


def _tier_from_hits(hits: int) -> str:
    if hits <= 0:
        return "none"
    if hits <= 10:
        return "low"
    if hits <= 100:
        return "medium"
    return "high"


def scan_agent_roots(settings: Settings | None = None,
                     max_files_per_tool: int = SCAN_MAX_FILES_PER_TOOL,
                     max_depth: int = SCAN_MAX_DEPTH) -> dict[str, dict]:
    """扫描 6 个工具的全部 root，返回 {tool: {roots, hits, files, parse_errors, yieldTier, expectedTier}}。

    只读文件头判定文本，不把正文全装内存；files 只保留相对 root 的路径与 size。
    用 os.walk(followlinks=False) 避免符号链接（如 WorkBuddy 软链）递归失控；
    max_depth 防止巨型深层目录（如浏览器数据）拖垮扫描；达到每工具上限立即提前返回。
    """
    s = settings or get_settings()
    report: dict[str, dict] = {}
    for tool, roots in s.agent_scan_roots.items():
        hits = 0
        files: list[dict] = []
        parse_errors = 0
        signal_files = 0
        scanned_roots: list[str] = []
        for root in roots:
            root = Path(root)
            if not root.exists() or not root.is_dir():
                continue
            scanned_roots.append(str(root))
            root_len = len(root.parts)
            for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
                depth = len(Path(dirpath).parts) - root_len
                if depth > max_depth:
                    dirnames[:] = []
                    continue
                # 原地裁剪跳过的目录，避免无谓遍历
                dirnames[:] = [d for d in dirnames if d not in s.self_scan_skip_names]
                for name in filenames:
                    if hits + parse_errors >= max_files_per_tool:
                        break
                    if not name.lower().endswith(tuple(s.self_scan_exts)):
                        continue
                    p = Path(dirpath) / name
                    try:
                        size = p.stat().st_size
                    except OSError:
                        continue
                    if size > s.self_scan_max_file_bytes or size == 0:
                        continue
                    sample, err = _read_sample(p)
                    if err is not None or not _is_printable(sample or "", sample_chars=4096):
                        parse_errors += 1
                        continue
                    rel = str(p.relative_to(root)).replace("\\", "/")
                    files.append({"relPath": rel, "sizeBytes": size})
                    hits += 1
                    if _session_signal_score(rel, size) > 0:
                        signal_files += 1
                if hits + parse_errors >= max_files_per_tool:
                    break
            if hits + parse_errors >= max_files_per_tool:
                break
        report[tool] = {
            "roots": scanned_roots,
            "hits": hits,
            "fileCount": len(files),
            "files": files,
            "parseErrors": parse_errors,
            "signalFileCount": signal_files,
            "yieldTier": _tier_from_hits(hits),
            "expectedTier": EXPECTED_YIELD.get(tool, "low"),
        }
    return report


def _personal_kb_kind(rel: str) -> str:
    """区分输入 A（个人知识库）与输入 B 的已蒸馏账本，供溯源与前端展示。"""
    low = rel.lower().replace("\\", "/")
    if "蒸馏账本" in rel or "ledger" in low:
        return "ledger"
    return "record"


def collect_personal_records(settings: Settings | None = None) -> list[dict]:
    """输入 A/B 的真实落点：用户早已存在的个人知识库 + AI 工具会话蒸馏账本。

    只读自动消费，绝不要求把资料手工搬进 self-kb/records/。
    大文件按 ck_record_chunk_chars 切成多片（450KB 的 deeds 不能只取开头 2000 字），
    每片都带 root + relPath，保证事件可溯源到真实文件。

    切片顺序用「逐文件轮转」而非「一个文件切到底」：先让每个真实文件都贡献第 1 片，
    再取第 2 片……否则 450KB 的 trae deeds 会独占字符预算，把画像/认知/其他账本
    全挤出去，表面上"扫到了 59 个文件"实际只蒸馏了 1 个文件。
    """
    s = settings or get_settings()
    per_file: list[list[dict]] = []
    chunk = int(s.ck_record_chunk_chars)
    max_chunks = int(s.ck_record_max_chunks_per_file)
    for root in s.ck_personal_kb_roots:
        root = Path(root)
        if not root.exists() or not root.is_dir():
            continue
        n_files = 0
        for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
            dirnames[:] = [d for d in dirnames if d not in s.ck_personal_kb_skip_names]
            for name in sorted(filenames):
                if n_files >= int(s.ck_record_max_files):
                    break
                if not name.lower().endswith(tuple(s.ck_personal_kb_exts)):
                    continue
                p = Path(dirpath) / name
                try:
                    size = p.stat().st_size
                except OSError:
                    continue
                if size == 0 or size > int(s.self_scan_max_file_bytes):
                    continue
                text, err = _read_text(p, min(size, 4 * 1024 * 1024))
                if err is not None or not text:
                    continue
                if not _is_printable(text) or not _looks_like_natural_text(text):
                    continue
                rel = str(p.relative_to(root)).replace("\\", "/")
                kind = _personal_kb_kind(rel)
                parts = [text[i : i + chunk] for i in range(0, min(len(text), chunk * max_chunks), chunk)]
                per_file.append([
                    {
                        "relPath": f"{root.name}/{rel}" + (f"#part{ci + 1}" if len(parts) > 1 else ""),
                        "text": part,
                        "kind": kind,
                        "root": str(root),
                    }
                    for ci, part in enumerate(parts)
                ])
                n_files += 1
            if n_files >= int(s.ck_record_max_files):
                break
    out: list[dict] = []
    for round_idx in range(max_chunks):
        for chunks in per_file:
            if round_idx < len(chunks):
                out.append(chunks[round_idx])
    return out


def personal_kb_summary(settings: Settings | None = None) -> dict:
    """轻量（只 stat、不读正文）统计真实入口，供状态页/扫描报告如实展示。"""
    s = settings or get_settings()
    roots: list[dict] = []
    by_kind = {"record": 0, "ledger": 0}
    total_bytes = 0
    for raw in s.ck_personal_kb_roots:
        root = Path(raw)
        item: dict = {"path": str(root), "exists": root.is_dir(), "files": 0,
                      "records": 0, "ledgers": 0, "bytes": 0}
        roots.append(item)
        if not item["exists"]:
            continue
        for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
            dirnames[:] = [d for d in dirnames if d not in s.ck_personal_kb_skip_names]
            for name in filenames:
                if not name.lower().endswith(tuple(s.ck_personal_kb_exts)):
                    continue
                p = Path(dirpath) / name
                try:
                    size = p.stat().st_size
                except OSError:
                    continue
                rel = str(p.relative_to(root)).replace("\\", "/")
                kind = _personal_kb_kind(rel)
                by_kind[kind] = by_kind.get(kind, 0) + 1
                item["files"] += 1
                item[kind + "s"] += 1
                item["bytes"] += size
                total_bytes += size
    dropbox = Path(s.self_kb_dir) / "records"
    dropbox_files = sum(
        1 for p in dropbox.rglob("*") if p.is_file()
        and p.suffix.lower() in tuple(s.ck_personal_kb_exts)
    ) if dropbox.exists() else 0
    return {
        "roots": roots,
        "byKind": by_kind,
        "personalFileCount": sum(r["files"] for r in roots),
        "personalBytes": total_bytes,
        "dropboxFileCount": dropbox_files,
        "dropboxPath": str(dropbox),
        "note": "个人知识库与 AI 工具会话蒸馏账本是只读输入；self-kb/ 只存事件/算子/内核产出。",
    }


def count_records(settings: Settings | None = None) -> int:
    """真实记录文件数：self-kb/records（投放口）+ 个人知识库各根。"""
    s = settings or get_settings()
    n = 0
    roots = [Path(s.self_kb_dir) / "records", *[Path(r) for r in s.ck_personal_kb_roots]]
    for root in roots:
        if not root.exists():
            continue
        for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
            dirnames[:] = [d for d in dirnames if d not in s.ck_personal_kb_skip_names]
            for name in filenames:
                if name.lower().endswith(tuple(s.ck_personal_kb_exts)):
                    n += 1
    return n


def collect_session_texts(settings: Settings | None = None,
                          max_files_per_tool: int = 200,
                          max_chars_per_file: int = 60_000) -> list[dict]:
    """为蒸馏收集"行为信号"文本：每条 {tool, relPath, text, signalScore}。

    两阶段，避免「按目录顺序取前 N 个」只捞到根目录应用配置：
    1) 全量遍历候选（只 stat、不读正文），按会话信号分 + 适中体积排序；
    2) 只读取每工具得分最高的 N 个文件全文，并过可打印 + 自然语言门禁。
    """
    s = settings or get_settings()
    out: list[dict] = []
    for tool, roots in s.agent_scan_roots.items():
        candidates: list[tuple[int, int, Path, str]] = []
        seen = 0
        stop = False
        for root in roots:
            root = Path(root)
            if not root.exists() or not root.is_dir():
                continue
            for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
                dirnames[:] = [d for d in dirnames if d not in s.self_scan_skip_names]
                for name in filenames:
                    seen += 1
                    if seen > SCAN_MAX_CANDIDATE_FILES:
                        stop = True
                        break
                    if not name.lower().endswith(tuple(s.self_scan_exts)):
                        continue
                    p = Path(dirpath) / name
                    try:
                        size = p.stat().st_size
                    except OSError:
                        continue
                    if size > s.self_scan_max_file_bytes or size == 0:
                        continue
                    rel = str(p.relative_to(root)).replace("\\", "/")
                    score = _session_signal_score(rel, size)
                    if score <= 0:
                        continue
                    # 次排序键用 -size：同分时优先小文件（更可能是一段完整可读的记录）
                    candidates.append((score, -size, p, rel))
                if stop:
                    break
            if stop:
                break
        candidates.sort(key=lambda x: (x[0], x[1]), reverse=True)
        taken = 0
        for score, _neg_size, p, rel in candidates:
            if taken >= max_files_per_tool:
                break
            text, err = _read_text(p, max_chars_per_file * 4)
            if err is not None:
                continue
            text = text or ""
            if not _is_printable(text) or not _looks_like_natural_text(text):
                continue
            out.append({"tool": tool, "relPath": rel,
                        "text": text[:max_chars_per_file], "signalScore": score})
            taken += 1
    return out


def collect_record_texts(settings: Settings | None = None,
                         max_chars_per_file: int = 60_000) -> list[dict]:
    """为蒸馏收集"正向素材"文本（输入 A：他自己的记录）。"""
    s = settings or get_settings()
    root = Path(s.self_kb_dir) / "records"
    out: list[dict] = []
    if not root.exists():
        return out
    for dirpath, _dirnames, filenames in os.walk(root, followlinks=False):
        for name in filenames:
            if not name.lower().endswith((".md", ".txt", ".json", ".jsonl")):
                continue
            p = Path(dirpath) / name
            try:
                size = p.stat().st_size
            except OSError:
                continue
            if size > s.self_scan_max_file_bytes or size == 0:
                continue
            text, err = _read_text(p, max_chars_per_file * 4)
            if err is not None or not _is_printable(text or ""):
                continue
            text = text[:max_chars_per_file]
            rel = str(p.relative_to(root)).replace("\\", "/")
            out.append({"relPath": rel, "text": text})
    return out


__all__ = [
    "scan_agent_roots", "count_records", "collect_session_texts",
    "collect_record_texts", "collect_personal_records", "personal_kb_summary",
    "EXPECTED_YIELD",
]
