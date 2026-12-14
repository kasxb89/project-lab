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
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { t } from 'i18next'

import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import { retailBookSchema, type RetailBook } from './types'

export const retailEndpoint = '/api/yunshu-video/retail-prices'
export function retailErrorMessage(error: unknown): string {
  if (isAxiosError(error)) {
    const code: unknown = error.response?.data?.code
    if (code === 'SALE_PRICE_CHANGED') return t('SALE_PRICE_CHANGED')
    if (code === 'SALE_QUOTE_EXPIRED') return t('SALE_QUOTE_EXPIRED')
    if (code === 'SALE_QUOTE_INVALID') return t('SALE_QUOTE_INVALID')
  }
  return t('SALE_PRICE_UNAVAILABLE')
}
export function useWorkbenchPrices() {
  const user = useAuthStore((state) => state.auth.user)
  const allowed = Boolean(user && user.role >= ROLE.ADMIN)
  const queryKey = ['workbench-retail-prices', user?.id ?? 0, user?.role ?? 0]
  const client = useQueryClient()
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const response = await api.get(retailEndpoint, { signal })
      return retailBookSchema.parse(requireServerSuccess(response.data).data)
    },
    enabled: allowed,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    retry: false,
    meta: { errorToast: false },
  })
  const save = useMutation({
    mutationFn: async (request: {
      book: RetailBook
      id: string
      priceCny: string
    }) => {
      if (useAuthStore.getState().auth.user?.role !== ROLE.SUPER_ADMIN) {
        throw new Error('Access denied')
      }
      const response = await api.put(retailEndpoint, {
        expectedRevision: request.book.revision,
        entries: request.book.entries.map((entry) => ({
          id: entry.id,
          priceCny: entry.id === request.id ? request.priceCny : entry.priceCny,
        })),
      })
      return retailBookSchema.parse(requireServerSuccess(response.data).data)
    },
    onSuccess: (book) => client.setQueryData(queryKey, book),
    meta: { errorToast: false },
  })
  return {
    query,
    save,
    allowed,
    canEdit: user?.role === ROLE.SUPER_ADMIN,
    userId: user?.id ?? 0,
  }
}
