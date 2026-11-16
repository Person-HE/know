import { useParams } from 'react-router-dom';
import { AppShell } from '@/app/layout/AppShell';
import { EmptyState } from '@/ui/EmptyState';
import { Settings2 } from 'lucide-react';

/** 样方设置（占位） */
export function LibrarySettingsPage() {
  const { kbId } = useParams<{ kbId: string }>();

  return (
    <AppShell>
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          icon={<Settings2 />}
          title="样方设置"
          description={kbId ? `样方 #${kbId} 的参数与重建选项。` : '选择一个样方以配置。'}
        />
      </div>
    </AppShell>
  );
}

LibrarySettingsPage.displayName = 'LibrarySettingsPage';
