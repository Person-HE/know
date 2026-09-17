// src/server/graph/services/GraphSerializer.ts
import type { GraphDataDto } from '../dto/GraphDataDto';
import type { GraphNodeDto } from '../dto/GraphNodeDto';
import type { GraphEdgeDto } from '../dto/GraphEdgeDto';

/** 图谱序列化工具（JSON / DOT 格式） */
export class GraphSerializer {
  /** 导出为 JSON 字符串（缩进 2 空格） */
  public static toJson(data: GraphDataDto): string {
    return JSON.stringify(data, null, 2);
  }

  /** 导出为 Graphviz DOT 格式 */
  public static toDot(data: GraphDataDto, title?: string): string {
    const lines: string[] = [];
    const graphTitle = title ?? 'Knowledge Graph';
    lines.push(`graph ${escapeDotId(graphTitle)} {`);
    lines.push('  rankdir=LR;');
    lines.push('  node [shape=box, style=filled, fillcolor="#e8f4fd"];');
    lines.push('');

    // 节点
    for (const node of data.nodes) {
      lines.push(`  ${escapeDotId(node.id)} [label="${escapeDotLabel(node.label)}"];`);
    }
    lines.push('');

    // 边
    for (const edge of data.edges) {
      const edgeLabel = `${edge.relationType}\\n${edge.confidence.toFixed(2)}`;
      const style = edge.isDirected ? '->' : '--';
      lines.push(`  ${escapeDotId(edge.source)} ${style} ${escapeDotId(edge.target)} [label="${edgeLabel}"];`);
    }

    lines.push('}');
    return lines.join('\n');
  }

  /**
   * 导出为 CSV。
   * - 默认导出边表（关系分析最常用），并附带两端节点标签
   * - 无边时回退导出节点表，避免生成「只有表头」的空文件
   * - 带 UTF-8 BOM，Excel 直接打开不乱码；行尾用 CRLF
   */
  public static toCsv(data: GraphDataDto): string {
    if (data.edges.length === 0) {
      const rows = ['id,label,degree'];
      for (const node of data.nodes) {
        rows.push([escapeCsv(node.id), escapeCsv(node.label), String(node.degree ?? 0)].join(','));
      }
      return BOM + rows.join('\r\n');
    }

    const labelById = new Map<string, string>();
    for (const node of data.nodes) labelById.set(node.id, node.label);

    const rows = ['source_id,source_label,target_id,target_label,relation_type,confidence,directed'];
    for (const edge of data.edges) {
      rows.push(
        [
          escapeCsv(edge.source),
          escapeCsv(labelById.get(edge.source) ?? ''),
          escapeCsv(edge.target),
          escapeCsv(labelById.get(edge.target) ?? ''),
          escapeCsv(edge.relationType),
          edge.confidence.toFixed(2),
          edge.isDirected ? '1' : '0',
        ].join(','),
      );
    }
    return BOM + rows.join('\r\n');
  }
}

/** UTF-8 BOM，保证 Excel 打开时中文不乱码 */
const BOM = '\uFEFF';

/** 转义 DOT 格式标识符 */
function escapeDotId(id: string): string {
  return `"${id.replace(/"/g, '\\"')}"`;
}

/** 转义 DOT 格式标签（双反斜杠换行） */
function escapeDotLabel(label: string): string {
  return label
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n');
}

/** CSV 字段转义：含逗号/引号/换行时用双引号包裹，内部引号加倍 */
function escapeCsv(value: string): string {
  if (!/[",\r\n]/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}
