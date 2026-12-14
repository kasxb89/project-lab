/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { useQuery } from '@tanstack/react-query'
import { isAxiosError } from 'axios'

import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import { yunshuCatalogSchema } from './types'

export async function getYunshuCatalog(signal?: AbortSignal) {
  try {
    const response = await api.get('/api/yunshu-video/model-catalog', {
      signal,
    })
    return yunshuCatalogSchema.parse(requireServerSuccess(response.data).data)
  } catch (error) {
    if (isAxiosError(error) && error.response?.status === 404) return null
    throw error
  }
}

export function useYunshuCatalog() {
  const user = useAuthStore((state) => state.auth.user)
  const allowed = Boolean(user && user.role >= ROLE.ADMIN)
  const query = useQuery({
    queryKey: ['yunshu-model-catalog', user?.id ?? 0, user?.role ?? 0],
    queryFn: ({ signal }) => getYunshuCatalog(signal),
    enabled: allowed,
    gcTime: 0,
    staleTime: 5 * 60 * 1000,
    retry: false,
    refetchOnWindowFocus: false,
    meta: { errorToast: false },
  })
  return {
    ...query,
    data: allowed ? query.data : undefined,
    allowed,
    userId: user?.id ?? 0,
  }
}
