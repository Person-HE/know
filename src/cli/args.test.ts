import { describe, expect, it } from 'vitest';
import { parseArgs, strFlag, boolFlag } from './args';

describe('cli parseArgs', () => {
  it('解析位置参数与 --flag value', () => {
    const a = parseArgs(['what is DemoKB', '--kb-name', 'DemoKB']);
    expect(a.positionals).toEqual(['what is DemoKB']);
    expect(strFlag(a, 'kb-name')).toBe('DemoKB');
  });

  it('解析布尔 flag（无取值）', () => {
    const a = parseArgs(['graph', 'export', '--format', 'json', '--watch']);
    expect(boolFlag(a, 'watch')).toBe(true);
  });

  it('支持 --flag=value 内联形式', () => {
    const a = parseArgs(['--kb-name=KB1', 'foo']);
    expect(strFlag(a, 'kb-name')).toBe('KB1');
    expect(a.positionals).toEqual(['foo']);
  });

  it('未提供的 flag 返回 undefined/false', () => {
    const a = parseArgs(['hello']);
    expect(strFlag(a, 'kb-name')).toBeUndefined();
    expect(boolFlag(a, 'json')).toBe(false);
  });

  it('子命令分派：graph 后跟子命令（消费位）', () => {
    const a = parseArgs(['generate', '--kb-name', 'KB']);
    expect(a.positionals).toEqual(['generate']);
    expect(strFlag(a, 'kb-name')).toBe('KB');
  });
});
