#!/usr/bin/env python3
"""consistency_probe.py —— 「同一件事被说了几遍」的机器对账（离线，不碰模型/不占卡）。

域15 ⑥ 第 10~15 节的所有数字由这一个脚本当场产出，输出落 _audit/consistency_probe_20261020.txt。
它查五件事，全是**静态读盘 + 纯计算**，没有一条会连 Ollama、没有一条会碰 GPU：

  1 错误码 → HTTP 状态映射的覆盖差集（登记表里有、映射表里没有 → 落默认 500）
  2 requires_ollama 标记的真身有几条，vs test_stage0.py 文档字符串声称的「两条」
  3 配置里的 gold 默认路径在不在盘上（默认值指向不存在的文件 = 每条命令都得带 --gold）
  4 两把 token 尺子（context/tokens.py 与 ingest/chunker.py 的 estimate_tokens）
    对同一串文本给出的数是否相等，不等在哪类字符上
  5 依赖声明有没有版本上界 vs 锁文件里实际钉住的版本

跑法：uv run python _audit/consistency_probe.py
"""

from __future__ import annotations

import re
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "src" / "know_rag"
TESTS = ROOT / "tests"

import sys

sys.path.insert(0, str(ROOT / "src"))

from know_rag import errors as E  # noqa: E402
from know_rag.config import get_settings  # noqa: E402
from know_rag.context import tokens as tk  # noqa: E402
from know_rag.ingest import chunker as ck  # noqa: E402


def section(title: str) -> None:
    print(f"\n===== {title} =====")


def probe_error_map() -> None:
    section("1 错误码登记表 vs HTTP 映射表")
    codes = [
        name for name in dir(E.ErrorCode)
        if name.startswith(("AIP", "AIB", "AIF")) and isinstance(getattr(E.ErrorCode, name), str)
    ]
    print(f"登记表 ErrorCode 里的码数：{len(codes)}")
    print(f"_HTTP_MAP 里的条目数：{len(E._HTTP_MAP)}")
    missing = [c for c in codes if c not in E._HTTP_MAP]
    print(f"登记了但映射表没有的码：{missing or '（无）'}")
    for code in missing:
        eff = E.KnowError(code, "探针").http_status
        print(f"  {code} -> 实际出口 {int(eff)}（默认分支，未在人话表里登记）")
    print("逐码明细：")
    for code in codes:
        eff = int(E.KnowError(code, "探针").http_status)
        print(f"  {code} {eff}{'  (默认)' if code in missing else ''}")


def probe_markers() -> None:
    section("2 requires_ollama 的真身")
    total_decorated = 0
    for path in sorted(TESTS.glob("*.py")):
        text = path.read_text(encoding="utf-8")
        # 只数装饰器行，不数 `requires_ollama = pytest.mark.requires_ollama` 这行赋值
        decorated = len(re.findall(r"^@pytest\.mark\.requires_ollama$", text, re.MULTILINE))
        total_decorated += decorated
        if decorated:
            print(f"  {path.name}: {decorated}")
    print(f"合计打标记的用例数：{total_decorated}")
    claim = re.search(r"需要本机 Ollama 在跑的(\S+?)测试", (TESTS / "test_stage0.py")
                      .read_text(encoding="utf-8"))
    print(f"test_stage0.py 文档字符串声称：「需要本机 Ollama 在跑的{claim.group(1)}测试」"
          if claim else "声称：（未找到）")


def probe_gold_path() -> None:
    section("3 gold 默认路径")
    s = get_settings()
    print(f"settings.gold_path = {s.gold_path}  存在={s.gold_path.exists()}")
    for p in sorted((ROOT / "eval_data").glob("gold*")):
        n = len([ln for ln in p.read_text(encoding="utf-8").splitlines() if ln.strip()])
        print(f"  盘上有：{p.name}  非空行数={n}")


def probe_token_scales() -> None:
    section("4 三把 token 尺子")
    print(f"真实分词器可用（count_tokens 走 tiktoken 还是退到估算）：{tk.real_tokenizer_available()}")
    probes = [
        ("汉字", "断点续传与任务状态序列化"),
        ("ASCII", "checkpoint resume for long tasks"),
        ("中文标点", "——「」。（）、"),
        ("全角字母", "ＲＡＧ检索"),
        ("混合", "RAG 检索（bm25）+ 精排"),
        ("emoji", "检索链路可用🙂"),
    ]
    print(f"{'样本':<10}{'tokens.py':>10}{'chunker.py':>11}{'count_tokens':>13}{'估算差':>8}")
    for name, text in probes:
        a = tk.estimate_tokens(text)
        b = ck.estimate_tokens(text)
        c = tk.count_tokens(text)
        print(f"{name:<10}{a:>10}{b:>11}{c:>13}{a - b:>8}")
    print(f"tokens.py 判 CJK 的码位区间数：{len(tk._CJK_RANGES)} -> {tk._CJK_RANGES}")
    src = (SRC / "ingest" / "chunker.py").read_text(encoding="utf-8")
    print("chunker.py 内联判据（逐字取自源码）："
          f"{re.search(r'cjk = sum.*', src).group(0).strip()}")


def probe_discipline_names() -> None:
    section("6 纪律原文点名的类型名在不在盘上")
    text = (SRC / "errors.py").read_text(encoding="utf-8")
    named = sorted(set(re.findall(r"`([A-Z][A-Za-z]*Result)`", text)))
    print(f"errors.py 顶部纪律里用反引号点名的 *Result 类型：{named or '（无）'}")
    for name in named:
        py_files = [p for base in (SRC, TESTS, ROOT / "scripts", ROOT / "practice")
                    if base.is_dir() for p in base.rglob("*.py")]
        defined = [
            p.relative_to(ROOT).as_posix() for p in py_files
            if re.search(rf"^(class|def) {name}\b", p.read_text(encoding="utf-8"), re.MULTILINE)
        ]
        print(f"  {name}: 盘上有定义吗 -> {defined or '零命中（这个名字只出现在纪律句里）'}")
    carrier = re.findall(r"degraded: bool", (SRC / "domain" / "types.py").read_text(encoding="utf-8"))
    print(f"实际承载「显式降级」这一位的字段：domain/types.py 里 `degraded: bool` × {len(carrier)}")


def probe_version_bounds() -> None:
    section("5 依赖上界 vs 锁文件")
    data = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    deps = data["project"]["dependencies"]
    bounded = [d for d in deps if re.search(r",\s*(<=|<)\s*[\d.]+", d) or d.startswith("uv_build")]
    print(f"声明的运行时依赖数：{len(deps)}")
    print(f"其中带版本上界的：{bounded or '（无——全部只有下界）'}")
    print(f"build-system requires：{data['build-system']['requires']}")
    lock = (ROOT / "uv.lock").read_text(encoding="utf-8")
    for pkg in ("sqlite-vec", "flagembedding", "torch", "jieba"):
        m = re.search(rf'\[\[package\]\]\nname = "{pkg}"\nversion = "([^"]+)"', lock)
        print(f"  锁文件里 {pkg} = {m.group(1) if m else '（未找到）'}")


def main() -> int:
    probe_error_map()
    probe_markers()
    probe_gold_path()
    probe_token_scales()
    probe_version_bounds()
    probe_discipline_names()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
