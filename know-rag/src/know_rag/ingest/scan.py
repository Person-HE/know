"""扫描：把「语料计划里的目录」变成「一组带 rel_path 的候选文件」。

这一层只做取舍，不读内容、不落库。三个取舍都写在这里，因为它们全是
「哪些东西算他的材料」这类口径判断，而不是技术动作：
目录黑名单、扩展名白名单、图片的引用判据。
"""

from __future__ import annotations

import re
from pathlib import Path

from know_rag.ingest.plan import CorpusRoot

SKIP_DIR_NAMES = {
    # 依赖与产物目录
    "node_modules", ".venv", ".git", "dist", "dist-pack", "build", "__pycache__",
    # 他自己的备份/回收/日志目录——收进库等于把同一篇笔记存两份，检索时互相挤掉
    "backup", "backups", "_backup", "trash", "logs",
    # 工具链的注册表与技能目录：那是「别人的文档」，不是他的语料
    "registry", "packages", "skills",
    # tmp 是他工具链的产出暂存区（重跑就覆盖）。本机实测：语料里落在 tmp 的文本只有
    # webcreate/.workbuddy/tmp 下 2 篇样式表生成物，没有他写的材料。
    "tmp",
}

SUPPORTED = {".md", ".markdown", ".txt", ".pdf", ".docx"}
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".bmp", ".tiff", ".webp"}
# 候选只含 SUPPORTED。图片单独一道闸：只有「被某篇文档引用」的图片才进候选，
# 并以 AIB002 落进失败清单当「待 OCR」。理由是本机实测的数字——
# ≥2000 字节的图片 640 张，被 md/txt 引用的 0 张，绝大多数是 material/output 下
# 每次渲染与端到端跑留下的帧。把它们全量记成失败，报表就有 640 行噪声，
# 反倒把真正的解析失败（扫描件 PDF、编码异常）埋了。
CANDIDATE_EXTS = SUPPORTED

# Markdown 图片语法 + <img src>；只认相对路径，URL 与绝对路径不属于本地语料。
_IMAGE_LINK_RE = re.compile(r"!\[[^\]]*\]\(([^)\s]+)[^)]*\)|<img[^>]+src=[\"']([^\"']+)[\"']")
LINK_SCAN_EXTS = {".md", ".markdown", ".txt"}


def norm_path(path: Path) -> str:
    """路径归一化：解析符号链接、统一分隔符、忽略大小写（Windows 本就大小写不敏感）。"""
    return str(path.resolve()).replace("\\", "/").lower()


def _walk(roots: list[CorpusRoot], exts: set[str]) -> list[tuple[CorpusRoot, Path, str]]:
    out: list[tuple[CorpusRoot, Path, str]] = []
    for root in roots:
        if not root.path.exists():
            continue
        for path in sorted(root.path.rglob("*")):
            if any(part in SKIP_DIR_NAMES for part in path.parts):
                continue
            if not path.is_file() or path.suffix.lower() not in exts:
                continue
            if path.name.startswith(".") or ".deleted." in path.name:
                continue
            rel = f"{root.tier}/{root.label}/{path.relative_to(root.path)}"
            out.append((root, path, rel.replace("\\", "/")))
    return out


def iter_candidates(roots: list[CorpusRoot]) -> list[tuple[CorpusRoot, Path, str]]:
    """返回 (来源, 文件, rel_path)。文本/版面类候选，不含图片。

    rel_path 一定带 `tier/label/` 前缀，而且用的是 label 而不是目录名。
    这点是实测逼出来的：第一版用 `root.path.name`，于是 Know/docs 和
    OpenAPP/Service/docs 都变成 `docs/...`，Know/.workbuddy 和
    MediaSOP/.workbuddy 也撞在一起——459 个候选里撞出 10 个相同 rel_path，
    报表打印「成功 327 篇」而库里只有 318 行。数字看上去完全正常，
    实际有 9 篇被静默覆盖。这类「报表和库不一致」的缺陷只能靠
    (a) 前缀取唯一的 label + (b) 计划加载时校验 label 不重复 两道闸来挡。
    """
    return _walk(roots, CANDIDATE_EXTS)


def iter_image_candidates(roots: list[CorpusRoot]) -> list[tuple[CorpusRoot, Path, str]]:
    """roots 下的全部图片文件，用于「扫到多少张」这一行如实计数。"""
    return _walk(roots, IMAGE_EXTS)


def referenced_image_paths(roots: list[CorpusRoot]) -> set[str]:
    """被文本类文档引用、且磁盘上确实存在的图片（归一化绝对路径集合）。

    只解析 md/txt 里的链接；pdf/docx 的内嵌图不在这里判（它们走各自的提取器，
    取不到图链），报表里会把这条限制如实写出来。
    """
    refs: set[str] = set()
    for _root, path, _rel in _walk(roots, LINK_SCAN_EXTS):
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        for match in _IMAGE_LINK_RE.finditer(text):
            target = match.group(1) or match.group(2) or ""
            if target.startswith(("http://", "https://", "data:", "mailto:", "/")):
                continue
            candidate = path.parent / target.split("#")[0].split("?")[0]
            if candidate.suffix.lower() in IMAGE_EXTS and candidate.is_file():
                refs.add(norm_path(candidate))
    return refs


__all__ = [
    "CANDIDATE_EXTS",
    "IMAGE_EXTS",
    "SKIP_DIR_NAMES",
    "SUPPORTED",
    "norm_path",
    "iter_candidates",
    "iter_image_candidates",
    "referenced_image_paths",
]
