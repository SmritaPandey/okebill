import { useQuery } from '@tanstack/react-query';
import { tenantsApi, Branch } from '@/lib/api-client';
import { useAuth } from '@/contexts/AuthContext';

/** The signed-in business's branches (outlets), main branch first. */
export function useBranches() {
  const { user } = useAuth();
  const q = useQuery({ queryKey: ['branches', user?.id], queryFn: tenantsApi.me, enabled: !!user, staleTime: 60000 });
  const all: Branch[] = q.data?.outlets || [];
  const mainId = q.data?.defaultOutletId;
  const branches = [...all].sort((a, b) => (a.id === mainId ? -1 : b.id === mainId ? 1 : a.id - b.id));
  return { branches, active: branches.filter((b) => b.status !== 'inactive'), mainId, isLoading: q.isLoading, refetch: q.refetch };
}
