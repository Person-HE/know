import type { ReactNode } from 'react';
import { useKbStore } from '@/shared/stores';
import { ROUTES } from '@/shared/constants/routes';
import { Navigate, useLocation } from 'react-router-dom';

export function KbRequiredGuard({ children }: { children: ReactNode }) {
  const currentKbId = useKbStore((s) => s.currentKbId);
  const location = useLocation();
  if (currentKbId == null) {
    const returnUrl = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`${ROUTES.KB_LIST}?returnUrl=${returnUrl}`} replace />;
  }
  return <>{children}</>;
}
