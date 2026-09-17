import { AppShell } from '@/app/layout/AppShell';
import { EmptyState } from '@/ui/EmptyState';
import { Compass } from 'lucide-react';

/** 画像引导 · 多轮追问（占位） */
export function ProfileOnboardingPage() {
  return (
    <AppShell>
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          icon={<Compass />}
          title="画像引导"
          description="通过几轮追问，勾勒出你的认知坐标。"
        />
      </div>
    </AppShell>
  );
}

ProfileOnboardingPage.displayName = 'ProfileOnboardingPage';
