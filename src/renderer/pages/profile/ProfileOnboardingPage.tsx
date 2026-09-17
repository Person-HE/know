import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { UserRoundCog, Sparkles } from 'lucide-react';
import { cn } from '@/utils/cn';
import { Button } from '@/components/ui/Button/Button';

export function ProfileOnboardingPage() {
  const navigate = useNavigate();
  const [phase] = useState<'welcome' | 'chatting' | 'finalizing' | 'failed'>('welcome');

  return (
    <div className="flex h-full items-center justify-center overflow-y-auto bg-bg p-8">
      <div className="w-full max-w-[720px] overflow-hidden rounded-lg bg-surface shadow-md">
        <div className="px-8 pt-16">
          <div className="flex flex-col items-center text-center">
            <UserRoundCog className="mb-4 h-6 w-6 text-primary-fg" />
            <h1 className="text-h1 font-semibold text-text-primary">
              构建您的用户画像
            </h1>
            <p className="mt-2 text-body text-text-secondary">
              通过简短的对话，帮助 AI 更好地理解您的需求和偏好
            </p>
          </div>
        </div>

        <div className="flex flex-col items-center px-8 py-10">
          {phase === 'welcome' && (
            <div className="flex flex-col items-center gap-6">
              <div className="flex items-center gap-2 text-body-sm text-text-secondary">
                <span>完成约 5 轮对话</span>
                <span className="text-text-tertiary">·</span>
                <span>耗时约 2 分钟</span>
              </div>
              <div className="flex gap-3">
                <Button onClick={() => navigate('/profile')}>
                  开始引导
                </Button>
                <Button variant="ghost" onClick={() => navigate('/profile')}>
                  以后再说
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

ProfileOnboardingPage.displayName = 'ProfileOnboardingPage';
