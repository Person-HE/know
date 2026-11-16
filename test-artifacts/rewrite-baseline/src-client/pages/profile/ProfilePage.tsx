import { AppShell } from '@/app/layout/AppShell';
import { EmptyState } from '@/ui/EmptyState';
import { UserRound } from 'lucide-react';

/** 个人画像（占位） */
export function ProfilePage() {
  return (
    <AppShell>
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          icon={<UserRound />}
          title="个人画像"
          description="认知偏好、覆盖矩阵与主题册。"
        />
      </div>
    </AppShell>
  );
}

ProfilePage.displayName = 'ProfilePage';
