import { useKbStore } from '@/stores';

interface KbWritableResult {
  writable: boolean;
  reason: string | null;
}

export function useKbWritable(): KbWritableResult {
  const isReadonly = useKbStore((state) => state.isReadonly);
  const currentKbId = useKbStore((state) => state.currentKbId);

  if (!currentKbId) {
    return { writable: false, reason: '未选择知识库' };
  }

  if (isReadonly) {
    return { writable: false, reason: '当前知识库为只读模式' };
  }

  return { writable: true, reason: null };
}
