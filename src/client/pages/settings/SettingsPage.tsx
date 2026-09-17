import { AppShell } from '@/app/layout/AppShell';
import { EmptyState } from '@/ui/EmptyState';
import { Settings } from 'lucide-react';

/** 应用设置（占位） */
export function SettingsPage() {
  return (
    <AppShell>
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          icon={<Settings />}
          title="设置"
          description="模型、路径、外观与系统状态。"
        />
      </div>
    </AppShell>
  );
}

SettingsPage.displayName = 'SettingsPage';
