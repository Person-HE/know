"""实算设计系统 v2 的 WCAG 对比度（Oklab → linear sRGB → relative luminance）。

不依赖浏览器，纯数值；输出 test-artifacts/rewrite-baseline/contrast-v2.json。
用途：证明「正文 ≥ 4.5:1」是算出来的，不是写在设计说明里的承诺。
"""
from __future__ import annotations

import json
import math
import pathlib

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def oklch_to_linear_rgb(L: float, C: float, h: float) -> tuple[float, float, float]:
    a = C * math.cos(math.radians(h))
    b = C * math.sin(math.radians(h))
    l_ = L + 0.3963377774 * a + 0.2158037573 * b
    m_ = L - 0.1055613458 * a - 0.0638541728 * b
    s_ = L - 0.0894841775 * a - 1.2914855480 * b
    l, m, s = l_ ** 3, m_ ** 3, s_ ** 3
    return (
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    )


def gamma(u: float) -> float:
    u = max(0.0, min(1.0, u))
    return 12.92 * u if u <= 0.0031308 else 1.055 * (u ** (1 / 2.4)) - 0.055


def luminance(L: float, C: float, h: float) -> float:
    r, g, b = oklch_to_linear_rgb(L, C, h)
    return 0.2126 * gamma(r) + 0.7152 * gamma(g) + 0.0722 * gamma(b)


def contrast(fg: tuple[float, float, float], bg: tuple[float, float, float]) -> float:
    a, b = luminance(*fg), luminance(*bg)
    hi, lo = max(a, b), min(a, b)
    return (hi + 0.05) / (lo + 0.05)


# 与 tokens.css v2 严格一致（L, C, h）
LIGHT = {
    "bg": (0.962, 0.011, 82),
    "surface": (0.990, 0.005, 85),
    "surface-raised": (0.998, 0.003, 85),
    "text": (0.185, 0.016, 65),
    "text-secondary": (0.225, 0.016, 62),
    "text-tertiary": (0.255, 0.014, 60),
    "text-muted": (0.285, 0.012, 60),
    "text-disabled": (0.600, 0.010, 65),
    "text-link": (0.285, 0.100, 250),
    "primary": (0.430, 0.165, 28),
    "fg-on-solid": (0.990, 0.005, 85),
}
DARK = {
    "bg": (0.180, 0.010, 70),
    "surface": (0.205, 0.012, 70),
    "surface-raised": (0.230, 0.013, 70),
    "text": (0.960, 0.006, 80),
    "text-secondary": (0.895, 0.008, 78),
    "text-tertiary": (0.835, 0.010, 76),
    "text-muted": (0.780, 0.010, 74),
    "text-disabled": (0.520, 0.010, 72),
    "text-link": (0.830, 0.085, 250),
    "primary": (0.720, 0.125, 30),
    "fg-on-solid": (0.180, 0.010, 70),
}

BODY_KEYS = ["text", "text-secondary", "text-tertiary", "text-muted", "text-link"]


def matrix(t: dict) -> dict:
    out = {}
    for key in BODY_KEYS + ["text-disabled"]:
        out[key] = {
            bg: round(contrast(t[key], t[bg]), 2)
            for bg in ("bg", "surface", "surface-raised")
        }
    out["primary-on-solid"] = round(contrast(t["fg-on-solid"], t["primary"]), 2)
    out["primary-on-bg"] = round(contrast(t["primary"], t["bg"]), 2)
    return out


def max_L_for_aa(bg: tuple[float, float, float], C: float, h: float, target: float = 4.5) -> float:
    """反解：在给定底色上，文字要达到 target 对比度，Oklch L 最大能取多少。"""
    best = 0.0
    L = 0.10
    while L <= 1.0:
        if contrast((L, C, h), bg) >= target:
            best = L
        L += 0.002
    return round(best, 3)

SOLVE = {
    "light_max_L_for_4.5_on_bg": max_L_for_aa(LIGHT["bg"], 0.014, 60),
    "light_max_L_for_4.5_on_surface": max_L_for_aa(LIGHT["surface"], 0.014, 60),
    "light_max_L_for_4.5_on_raised": max_L_for_aa(LIGHT["surface-raised"], 0.014, 60),
    "light_max_L_for_7_on_bg": max_L_for_aa(LIGHT["bg"], 0.014, 60, 7.0),
    "dark_min_L_for_4.5_on_bg": 1 - max_L_for_aa(DARK["bg"], 0.010, 74, 4.5),
    "cinnabar_max_L_for_white_aa": max_L_for_aa((0.990, 0.005, 85), 0.165, 28, 4.5),
}

light_m, dark_m = matrix(LIGHT), matrix(DARK)
aa_body = all(
    light_m[k][bg] >= 4.5 and dark_m[k][bg] >= 4.5
    for k in BODY_KEYS
    for bg in ("bg", "surface", "surface-raised")
)
aa_solid = light_m["primary-on-solid"] >= 4.5 and dark_m["primary-on-solid"] >= 4.5

result = {
    "method": "Oklab->linear sRGB (Björn Ottosson) + WCAG 2.1 relative luminance",
    "tokenSource": "src/client/design/tokens.css (v2)",
    "threshold": 4.5,
    "light": light_m,
    "dark": dark_m,
    "solve": SOLVE,
    "bodyTextAA": aa_body,
    "solidButtonAA": aa_solid,
    "pass": bool(aa_body and aa_solid),
}
(HERE / "contrast-v2.json").write_text(
    json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8"
)
print(json.dumps(result, ensure_ascii=False, indent=2))
print("CONTRAST_V2_PASS" if result["pass"] else "CONTRAST_V2_FAIL")
