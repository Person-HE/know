"""图谱导出序列化：JSON / DOT / CSV / GraphML。

对应归档设计 ``src/server/graph/services/GraphSerializer.ts``，并补齐桌面前端
已在使用的 ``graphml`` 格式。CSV 带 UTF-8 BOM + CRLF，Excel 直接打开不乱码；
无边时如实回退导出节点表，避免生成只有表头的空文件。
"""
from __future__ import annotations

import html
import json

BOM = "\ufeff"


def to_json(data: dict) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2)


def _dot_id(value: str) -> str:
    return '"' + str(value).replace("\\", "\\\\").replace('"', '\\"') + '"'


def _dot_label(value: str) -> str:
    return (str(value)
            .replace("\\", "\\\\")
            .replace('"', '\\"')
            .replace("\n", "\\n")
            .replace("\r", ""))


def to_dot(data: dict, title: str = "Knowledge Graph") -> str:
    lines = [
        f"digraph {_dot_id(title)} {{",
        "  rankdir=LR;",
        '  node [shape=box, style=filled, fillcolor="#e8f4fd"];',
        "",
    ]
    for node in data.get("nodes", []):
        lines.append(f"  {_dot_id(node['id'])} [label=\"{_dot_label(node.get('label', ''))}\"];")
    lines.append("")
    for edge in data.get("edges", []):
        label = f"{edge.get('relationType', '')}\\n{float(edge.get('confidence') or 0):.2f}"
        arrow = "->" if edge.get("isDirected") else "--"
        direction = "" if edge.get("isDirected") else ', dir="none"'
        lines.append(
            f"  {_dot_id(edge['source'])} {arrow} {_dot_id(edge['target'])} "
            f"[label=\"{_dot_label(label)}\"{direction}];"
        )
    lines.append("}")
    return "\n".join(lines)


def _csv_cell(value: object) -> str:
    s = "" if value is None else str(value)
    if any(ch in s for ch in ('"', ",", "\r", "\n")):
        return '"' + s.replace('"', '""') + '"'
    return s


def to_csv(data: dict) -> str:
    edges = data.get("edges", [])
    if not edges:
        rows = ["id,label,degree"]
        for node in data.get("nodes", []):
            rows.append(",".join(_csv_cell(v) for v in (
                node.get("id"), node.get("label"), node.get("degree", 0))))
        return BOM + "\r\n".join(rows)

    labels = {n["id"]: n.get("label", "") for n in data.get("nodes", [])}
    rows = ["source_id,source_label,target_id,target_label,relation_type,confidence,directed"]
    for e in edges:
        rows.append(",".join(_csv_cell(v) for v in (
            e.get("source"), labels.get(e.get("source"), ""),
            e.get("target"), labels.get(e.get("target"), ""),
            e.get("relationType"), f"{float(e.get('confidence') or 0):.2f}",
            "1" if e.get("isDirected") else "0",
        )))
    return BOM + "\r\n".join(rows)


def to_graphml(data: dict) -> str:
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<graphml xmlns="http://graphml.graphdrawing.org/xmlns">',
        '  <key id="label" for="node" attr.name="label" attr.type="string"/>',
        '  <key id="relation" for="edge" attr.name="relationType" attr.type="string"/>',
        '  <key id="confidence" for="edge" attr.name="confidence" attr.type="double"/>',
        '  <graph edgedefault="directed">',
    ]
    for node in data.get("nodes", []):
        lines.append(
            f'    <node id="{html.escape(str(node["id"]), quote=True)}">'
            f'<data key="label">{html.escape(str(node.get("label", "")))}</data></node>'
        )
    for i, edge in enumerate(data.get("edges", [])):
        directed = "false" if not edge.get("isDirected") else "true"
        lines.append(
            f'    <edge id="e{i}" source="{html.escape(str(edge["source"]), quote=True)}" '
            f'target="{html.escape(str(edge["target"]), quote=True)}" directed="{directed}">'
            f'<data key="relation">{html.escape(str(edge.get("relationType", "")))}</data>'
            f'<data key="confidence">{float(edge.get("confidence") or 0):.4f}</data></edge>'
        )
    lines += ["  </graph>", "</graphml>"]
    return "\n".join(lines)


FORMATS = {
    "json": ("application/json; charset=utf-8", ".json", to_json),
    "dot": ("text/vnd.graphviz; charset=utf-8", ".dot", lambda d: to_dot(d)),
    "csv": ("text/csv; charset=utf-8", ".csv", to_csv),
    "graphml": ("application/graphml+xml; charset=utf-8", ".graphml", to_graphml),
}


def serialize(data: dict, fmt: str, title: str = "Knowledge Graph") -> tuple[str, str, str]:
    """返回 ``(content, mediaType, filenameSuffix)``；未知格式抛 ValueError。"""
    key = (fmt or "json").lower()
    if key not in FORMATS:
        raise ValueError(f"unsupported graph export format: {fmt}")
    media, suffix, fn = FORMATS[key]
    content = to_dot(data, title) if key == "dot" else fn(data)
    return content, media, suffix


__all__ = ["to_json", "to_dot", "to_csv", "to_graphml", "serialize", "FORMATS"]
