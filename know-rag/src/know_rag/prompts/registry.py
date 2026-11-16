"""卡 17：提示词版本化——模板出库、调用记版本。

TS 版 `PromptBuilder.ts` 是代码里的字符串数组 join：改了一句话，git 里只有一行 diff，
但**所有历史评测数字当场作废**且无从归因——「召回没变但答案变差」到底是谁干的，
答不出。版本化把提示词变成可管理、可 A/B、可回归的对象，价值不在存储格式，
在于「每次调用记录用了哪个版本」这条账能进 trace。

规矩（都在这一个文件里执法）：
- 模板一律放 `prompts/templates/<name>_v<N>.md`，文件名即身份；
- 业务码不许内嵌提示词字符串（阶段 7 gate 1 用 grep 验证这条）；
- `get(name)` 默认取最新版，但**落 trace 的是具体版本号**，不许写「最新」；
- 改提示词 = 加新版本文件，不改旧文件——旧版本是历史评测数字的解码钥匙。

格式约定：模板内用 `--- system ---` / `--- user ---` 两个标记分段，可以只有其一。
user 段是 `str.format` 模板——要输出字面花括号（比如给模型的 JSON 示例）必须写 `{{}}`。
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import structlog

log = structlog.get_logger(__name__)

_TEMPLATES_DIR = Path(__file__).resolve().parent / "templates"
_SYSTEM_MARK = "--- system ---"
_USER_MARK = "--- user ---"
_FNAME = re.compile(r"^(?P<name>[a-z][a-z0-9_]*)_v(?P<version>\d+)\.md$")


@dataclass(frozen=True)
class Prompt:
    name: str
    version: int
    system: str
    user_tpl: str
    filename: str

    def render_user(self, **kw: object) -> str:
        """user 段套参数。缺参/多参直接 KeyError——模板与调用点的契约不许静默。"""
        if not self.user_tpl:
            raise ValueError(f"{self.name}_v{self.version} 没有 user 段")
        return self.user_tpl.format(**kw)

    def as_trace_row(self) -> dict[str, object]:
        return {"name": self.name, "version": self.version}


def _split_sections(text: str, path: Path) -> tuple[str, str]:
    """按标记切 system/user 两段；非法结构直接抛错而不是宽容地猜。"""
    has_s = _SYSTEM_MARK in text
    has_u = _USER_MARK in text
    if not has_s and not has_u:
        raise ValueError(f"{path.name}: 模板必须含 {_SYSTEM_MARK} 或 {_USER_MARK} 分段标记")
    i_s, i_u = text.find(_SYSTEM_MARK), text.find(_USER_MARK)
    first = min(x for x in (i_s, i_u) if x != -1)
    if text[:first].strip():
        raise ValueError(f"{path.name}: 分段标记之前不许有正文")
    if has_s and has_u:
        if i_s > i_u:
            raise ValueError(f"{path.name}: {_SYSTEM_MARK} 必须出现在 {_USER_MARK} 之前")
        return (
            text[i_s + len(_SYSTEM_MARK) : i_u].strip(),
            text[i_u + len(_USER_MARK) :].strip(),
        )
    if has_s:
        return text[i_s + len(_SYSTEM_MARK) :].strip(), ""
    return "", text[i_u + len(_USER_MARK) :].strip()


@lru_cache(maxsize=1)
def _load_all() -> dict[tuple[str, int], Prompt]:
    out: dict[tuple[str, int], Prompt] = {}
    for path in sorted(_TEMPLATES_DIR.glob("*.md")):
        m = _FNAME.match(path.name)
        if m is None:
            raise ValueError(f"{path.name}: 模板文件名必须形如 <name>_v<N>.md")
        key = (m["name"], int(m["version"]))
        if key in out:
            raise ValueError(f"重复的模板身份：{key}")
        system, user_tpl = _split_sections(path.read_text(encoding="utf-8"), path)
        out[key] = Prompt(
            name=m["name"], version=int(m["version"]), system=system,
            user_tpl=user_tpl, filename=path.name,
        )
    if not out:
        raise FileNotFoundError(f"模板目录为空：{_TEMPLATES_DIR}")
    return out


def get(name: str, version: int | None = None) -> Prompt:
    """取模板。version=None 取最新版，但日志落**具体版本号**（卡的硬要求）。"""
    reg = _load_all()
    found = sorted(v for (n, v) in reg if n == name)
    if not found:
        raise KeyError(f"未登记的提示词：{name}（现有：{sorted({n for (n, _v) in reg})}）")
    if version is not None and version not in found:
        raise KeyError(f"提示词 {name} 没有 v{version}（现有版本：{found}）")
    # 显式指定就用指定的版本——「默认取最新」只在参数缺省时成立。
    # 这里曾经写过 chosen = found[-1] 无条件收尾：A/B 评测传 v1 却拿到 v2，
    # 两张对照表会变成同一张表的两次复制，且没有任何报错。
    chosen = version if version is not None else found[-1]
    log.info("prompt.selected", name=name, version=chosen,
             explicit=version is not None)
    return reg[(name, chosen)]


def versions(name: str) -> list[int]:
    return sorted(v for (n, v) in _load_all() if n == name)


def reload_templates() -> None:
    """清缓存重扫——给测试和「改模板不发版重启进程」的场景；线上链路不调它。"""
    _load_all.cache_clear()
