/** 将 Task.type 映射为简洁标签，供 GlobalTaskBar 展示用 */
export function taskTypeLabel(type: string): string {
  switch (type) {
    case 'import': return '导入';
    case 'parse': return '解析';
    case 'distill_file': return '蒸馏';
    case 'distill_folder': return '寄语';
    case 'graph': return '图谱';
    case 'index': return '索引';
    default: return type;
  }
}
