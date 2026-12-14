import { canAccessAdminRoute } from '@/lib/admin-permissions'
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
import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import {
  workbenchConcurrencySchema,
  workbenchTaskSchema,
  workbenchTasksSchema,
  type WorkbenchLimitUpdate,
} from './schema'

const endpoint = '/api/yunshu-video/workbench'
export function currentWorkbenchScope(): string {
  const auth = useAuthStore.getState().auth
  return `${auth.user?.id ?? 0}:${auth.user?.role ?? 0}:${auth.session?.sid ?? ''}`
}
export function canWriteWorkbench(scope: string): boolean {
  const user = useAuthStore.getState().auth.user
  return (
    scope === currentWorkbenchScope() &&
    Boolean(
      user &&
      user.role >= ROLE.SUPER_ADMIN &&
      canAccessAdminRoute(user, '/media-operations')
    )
  )
}
export async function getWorkbenchConcurrency(signal?: AbortSignal) {
  const response = await api.get(`${endpoint}/concurrency`, {
    signal,
    disableDuplicate: true,
  })
  return workbenchConcurrencySchema.parse(
    requireServerSuccess(response.data).data
  )
}
export async function saveWorkbenchConcurrency(
  input: WorkbenchLimitUpdate,
  scope: string
) {
  if (!canWriteWorkbench(scope)) throw new Error('Access denied')
  const response = await api.put(`${endpoint}/concurrency`, input)
  return workbenchConcurrencySchema.parse(
    requireServerSuccess(response.data).data
  )
}
export async function getWorkbenchTasks(
  page: number,
  pageSize: number,
  status: string,
  signal?: AbortSignal
) {
  const response = await api.get(`${endpoint}/tasks`, {
    params: { page, pageSize, ...(status !== 'all' ? { status } : {}) },
    signal,
    disableDuplicate: true,
  })
  return workbenchTasksSchema.parse(requireServerSuccess(response.data).data)
}
export async function cancelWorkbenchTask(id: string, scope: string) {
  if (!canWriteWorkbench(scope)) throw new Error('Access denied')
  const response = await api.post(
    `${endpoint}/tasks/${encodeURIComponent(id)}/cancel`,
    {}
  )
  return workbenchTaskSchema.parse(requireServerSuccess(response.data).data)
}
