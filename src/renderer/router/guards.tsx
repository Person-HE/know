import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useKbStore } from '@/stores';
import { useEffect } from 'react';

export function KbRequiredGuard({ children }: { children: React.ReactNode }) {
  const currentKbId = useKbStore((state) => state.currentKbId);
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    if (!currentKbId) {
      const encodedReturnUrl = encodeURIComponent(location.pathname + location.search);
      navigate(`/kb?returnUrl=${encodedReturnUrl}`, { replace: true });
    }
  }, [currentKbId, location.pathname, location.search, navigate]);

  if (!currentKbId) {
    return null;
  }

  return <>{children}</>;
}

export function KbWritableGuard({ children }: { children: React.ReactNode }) {
  const isReadonly = useKbStore((state) => state.isReadonly);
  const currentKbId = useKbStore((state) => state.currentKbId);

  if (!currentKbId) {
    return <Navigate to="/kb" replace />;
  }

  if (isReadonly) {
    return <>{children}</>;
  }

  return <>{children}</>;
}
