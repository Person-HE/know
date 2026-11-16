"""文档读取器：按扩展名把磁盘文件变成纯文本。

和 TS 版 `src/server/kb-doc/extractors` 的分工一致，但代码不搬——两边依赖库不同
（TS 用 pdf-parse/mammoth，Python 用 pypdf/python-docx），搬语法只会制造假对齐。

这一层只负责「拿到文本 + 如实记录拿到的过程」，不负责切块。
所有异常一律转成本项目错误码，禁止在读取器里 `return ""`：
空文本和「解析失败」在摄取报表里必须是两行，混在一起就分不清「这份文档确实没字」
和「解析器挂了」。这就是 errors.py 顶部那条失败语义纪律在摄取链路上的落地。
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path

from know_rag.errors import AIB002_HINT_SCAN, BusinessError, ErrorCode, ExternalFailureError

# 纯文本族：与桌面端 /api/v1 的扫描白名单保持一致（ingest/scan.py 的 SUPPORTED
# 是「语料计划」口径，只收 md/txt/pdf/docx；这里多收的 rst/text/org 是用户在
# 知识库里手工放的纯文本笔记，同样按 UTF-8→GB18030 回退读取，不需要另写解析器）。
TEXT_SUFFIXES = {".md", ".markdown", ".txt", ".rst", ".text", ".org"}
PDF_SUFFIXES = {".pdf"}
DOCX_SUFFIXES = {".docx"}
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".bmp", ".tiff", ".webp"}

SUPPORTED_SUFFIXES = TEXT_SUFFIXES | PDF_SUFFIXES | DOCX_SUFFIXES
# 二进制版式文件：不允许按纯文本写回（会把文件写坏），编辑器写回须显式拒绝。
BINARY_SUFFIXES = PDF_SUFFIXES | DOCX_SUFFIXES

# 少于这个字符数就当「没提出文本」。1 是保守值：真正的空文档读出来是 0，
# 而扫描件经 pypdf 常吐出几页空白换行——留个位数的容忍，同时仍然标出来。
MIN_USABLE_CHARS = 1

# 「换行归一化」是 Windows 文本文件的常态（本机实测 325 篇里 116 篇命中），
# 不是异常。报表把它和编码回退、版式嫌疑分开计，否则真正要看的两三条会被淹没。
NOTE_CRLF = "换行已归一化为 \\n（偏移量以此为准）"


@dataclass
class ReadResult:
    text: str
    doc_type: str
    page_count: int | None = None
    notes: list[str] = field(default_factory=list)
    # PDF 逐页原文：text 是拼好的全文（供分块/嵌入），page_texts 供引用回跳按页码定位。
    # 不为别的格式伪造——没有页码概念的格式就是 None。
    page_texts: list[str] | None = None


def read_document(path: Path) -> ReadResult:
    """读出一个 ReadResult，并把换行统一成 \n。

    统一换行不是洁癖，是偏移量的口径问题：本机实测 `Path.write_text` 在 Windows
    默认文本模式下会把 `\\n` 写成 `\\r\\n`，同一篇文档「内存里的字符串」和
    「磁盘文件读出来的字符串」每行差 1 个字符——120 行就差 120，
    `end_offset` 会大于测试里那份文本的长度，而阶段 6 的相邻块合并正是拿
    `start_offset/end_offset` 判重叠的。所以偏移量一律以「归一化后的文本」为准，
    引用回跳按文本匹配，不按字节 seek。
    """
    suffix = path.suffix.lower()
    if suffix in TEXT_SUFFIXES:
        result = _read_text(path)
    elif suffix in PDF_SUFFIXES:
        result = _read_pdf(path)
    elif suffix in DOCX_SUFFIXES:
        result = _read_docx(path)
    elif suffix in IMAGE_SUFFIXES:
        # 阶段 1 刻意不接 OCR：本机 PATH 无 tesseract，`C:/Program Files/Tesseract-OCR`
        # 不存在，pytesseract 也没装（三条都实测过）。与其「静默产 0 字」，
        # 不如明确拒绝并把原因写进未摄取清单，让用户知道为什么少一篇。
        raise BusinessError(
            ErrorCode.AIB002,
            AIB002_HINT_SCAN,
            {"path": str(path), "ext": suffix, "stage": 1},
        )
    else:
        raise BusinessError(
            ErrorCode.AIB002,
            f"不支持的文档类型 {suffix}：支持 {', '.join(sorted(SUPPORTED_SUFFIXES))}（图片要等 OCR）",
            {"path": str(path), "ext": suffix},
        )
    text = result.text.replace("\r\n", "\n").replace("\r", "\n")
    if text != result.text:
        result.notes.append(NOTE_CRLF)
    result.text = text
    if result.page_texts is not None:
        result.page_texts = [
            p.replace("\r\n", "\n").replace("\r", "\n") for p in result.page_texts
        ]
    return result


def _read_text(path: Path) -> ReadResult:
    """md/txt：先 utf-8，失败退 gbk。

    退 gbk 不是猜的：本机历史笔记里有按 GBK 存的 txt（Windows 控制台/子进程默认 cp936
    那类实测坑的同族，见 README「已知的事实性约束」）。
    退成功要在 notes 里记一笔，因为它意味着「这份文件的编码和目录里大多数不一样」——
    摄取报表里这类异常必须可见，否则后面查检索效果时会被它带偏而找不到原因。
    """
    raw = path.read_bytes()
    used = "utf-8"
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        # 退 gb18030 而不是 gbk：gb18030 是 gbk 的超集，能覆盖生僻字与部分
        # 繁体，少一次「gbk 也解不开」的误判。回退必须在 notes 里留痕。
        try:
            text = raw.decode("gb18030")
            used = "gb18030"
        except UnicodeDecodeError as exc:
            raise BusinessError(
                ErrorCode.AIF004,
                f"文本解码失败：既不是 UTF-8 也不是 GB18030（{exc.reason}）",
                {"path": str(path)},
            ) from exc
    notes = [f"编码回退：{used}"] if used != "utf-8" else []
    # BOM 会让第一个标题变成 "\ufeff# 标题"，Markdown 解析与正则都会失配，直接吃掉。
    text = text.lstrip("\ufeff")
    if len(text.strip()) < MIN_USABLE_CHARS:
        raise BusinessError(ErrorCode.AIB002, "文档无可用文本（空文件）", {"path": str(path)})
    suffix = path.suffix.lower()
    doc_type = "md" if suffix in {".md", ".markdown"} else suffix.lstrip(".")
    return ReadResult(text=text, doc_type=doc_type, notes=notes)


def _read_pdf(path: Path) -> ReadResult:
    try:
        from pypdf import PdfReader
    except ImportError as exc:  # pragma: no cover - 依赖缺失时才走
        raise ExternalFailureError(
            ErrorCode.AIF004, "缺少 pypdf，无法解析 PDF（uv add pypdf）", {"path": str(path)}
        ) from exc
    notes: list[str] = []
    try:
        reader = PdfReader(str(path))
        # 加密 PDF 不能假装读到了空文本：先试空密码（多数「仅限制编辑」的文档），
        # 打不开就显式失败，绝不静默产出 0 字让用户以为文档没内容。
        if reader.is_encrypted:
            try:
                opened = reader.decrypt("")
            except Exception:
                opened = 0
            if not opened:
                raise BusinessError(
                    ErrorCode.AIF004,
                    "PDF 已加密且无法用空密码打开，需用户提供口令",
                    {"path": str(path)},
                )
            notes.append("PDF 加密：已用空密码解密")
        pages = [p.extract_text() or "" for p in reader.pages]
    except BusinessError:
        raise
    except Exception as exc:
        raise ExternalFailureError(
            ErrorCode.AIF004, f"PDF 解析失败：{type(exc).__name__}", {"path": str(path)}
        ) from exc

    text = "\n".join(pages)
    if len(text.strip()) < MIN_USABLE_CHARS:
        raise BusinessError(
            ErrorCode.AIB002,
            "PDF 提取不到文本（疑似扫描件，需 OCR）",
            {"path": str(path), "pages": len(pages)},
        )
    # 分栏/表格在 pypdf 下会串行错乱——阶段 1 接受它，但要把嫌疑标出来单独统计，
    # 不然阶段 3 的评测里「答案在原文里却检索不到」会查不出原因。
    blank = [i + 1 for i, p in enumerate(pages) if not p.strip()]
    if blank:
        notes.append(f"存在空白页（第 {','.join(map(str, blank[:8]))} 页，分栏或图片页嫌疑）")
    if _tableish(text):
        notes.append("疑似表格版式（pypdf 提取可能串行，阶段 1 不修）")
    return ReadResult(
        text=text, doc_type="pdf", page_count=len(pages), notes=notes, page_texts=pages
    )


def _heading_prefix(style_name: str) -> str:
    """把 DOCX 样式映射成 Markdown 前缀——标题层级是有语义的结构，不能平铺丢掉。"""
    s = (style_name or "").strip()
    if not s:
        return ""
    m = re.match(r"^(?:Heading|标题)\s*(\d+)$", s, re.I)
    if m:
        return "#" * min(int(m.group(1)), 6) + " "
    if s.lower() in ("title", "subtitle") or s in ("标题", "副标题"):
        return "# "
    if "List Bullet" in s or "List Paragraph" in s or s.startswith("列表"):
        return "- "
    return ""


def _docx_table_lines(table) -> list[str]:
    """表格按行还原成 Markdown 表格，而不是把单元格平铺成一列（跨列语义会丢）。"""
    rows: list[list[str]] = []
    for row in table.rows:
        rows.append([c.text.replace("\n", " ").strip() for c in row.cells])
    if not rows:
        return []
    width = max(len(r) for r in rows)
    lines = ["| " + " | ".join(rows[0]) + " |",
             "| " + " | ".join(["---"] * width) + " |"]
    for r in rows[1:]:
        lines.append("| " + " | ".join(r) + " |")
    return lines


def _read_docx(path: Path) -> ReadResult:
    try:
        import docx  # python-docx
        from docx.table import Table
        from docx.text.paragraph import Paragraph
    except ImportError as exc:  # pragma: no cover
        raise ExternalFailureError(
            ErrorCode.AIF004,
            "缺少 python-docx，无法解析 DOCX（uv add python-docx）",
            {"path": str(path)},
        ) from exc

    parts: list[str] = []
    table_rows = 0
    table_cells = 0
    notes: list[str] = []
    try:
        document = docx.Document(str(path))
        # iter_inner_content 按文档真实顺序交替给出段落与表格。
        # 老写法分别遍历 paragraphs / tables 会把表格全挤到文末，正文顺序失真。
        if hasattr(document, "iter_inner_content"):
            blocks = list(document.iter_inner_content())
        else:  # pragma: no cover - python-docx < 1.1 的兜底，并如实标注
            blocks = list(document.paragraphs) + list(document.tables)
            notes.append("python-docx 版本过旧：表格未保序，建议升级到 >=1.1")
        for block in blocks:
            if isinstance(block, Paragraph):
                raw = block.text.strip()
                if raw:
                    style = block.style.name if block.style is not None else ""
                    parts.append(_heading_prefix(style) + raw)
            elif isinstance(block, Table):
                lines = _docx_table_lines(block)
                if lines:
                    parts.extend(lines)
                    table_rows += len(lines) - 2  # 去掉表头与分隔行
                    table_cells += sum(len(r.cells) for r in block.rows)
    except Exception as exc:
        raise ExternalFailureError(
            ErrorCode.AIF004, f"DOCX 解析失败：{type(exc).__name__}", {"path": str(path)}
        ) from exc

    text = "\n".join(parts)
    if len(text.strip()) < MIN_USABLE_CHARS:
        raise BusinessError(ErrorCode.AIB002, "DOCX 提取不到文本", {"path": str(path)})
    if table_rows:
        notes.append(f"表格 {table_rows} 行 / {table_cells} 单元格：已按行还原为 Markdown 表格")
    return ReadResult(text=text, doc_type="docx", notes=notes)


def _tableish(text: str) -> bool:
    """粗判表格版式：连续行里出现多个等距分隔符。"""
    hits = 0
    for line in text.splitlines()[:200]:
        if line.count("\t") >= 2 or line.count(" | ") >= 2:
            hits += 1
    return hits >= 5
