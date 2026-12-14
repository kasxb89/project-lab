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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { ThemeProvider } from '@/context/theme-provider'
import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { Route as LegacyRoute } from '@/routes/_authenticated/upstream-topups'
import { Route as UsageRoute } from '@/routes/_authenticated/usage-logs/$section'
import { useAuthStore } from '@/stores/auth-store'

import { OperationsOverviewPage } from '..'

vi.mock('@visactor/react-vchart', () => ({ VChart: () => null }))
vi.mock('@visactor/vchart', () => ({
  ThemeManager: { setCurrentTheme: () => undefined },
}))

const clients: QueryClient[] = []
const overview = {
  spent_cents: { CNY: 100 },
  received: { CNY: 20 },
  consumed_quota: 0,
  consumed_quota_today: 0,
  active_users_today: 0,
  calls_today: 0,
  users: { total: 1, new_today: 0, balance_quota: 0 },
  topups: {
    money_total: 20,
    count_total: 1,
    users_total: 1,
    money_today: 0,
    count_today: 0,
    users_today: 0,
  },
  topup_users: [
    {
      user_id: 8,
      username: 'historical-customer',
      money: 20,
      count: 1,
      last_paid_at: 1792771247,
    },
  ],
  recent_topups: [],
  daily: [],
}

function renderOverview(
  capabilities: Record<string, Record<string, boolean>>,
  role: number = ROLE.ADMIN
) {
  useAuthStore.getState().auth.setUser({
    id: 4,
    username: 'finance-reader',
    role,
    permissions: { admin_permissions: capabilities },
  })
  const get = vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url === '/api/operations/overview') {
      return { data: { success: true, data: overview } }
    }
    if (
      url === '/api/yunshu-video/commerce-stats' ||
      url === '/api/yunshu-video/commerce-stats/records'
    ) {
      throw Object.assign(
        new Error('This permissions fixture has no Yunshu ledger'),
        { isAxiosError: true, response: { status: 404 } }
      )
    }
    throw new Error('Unexpected fixture request')
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  clients.push(client)
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <OperationsOverviewPage />
      </ThemeProvider>
    </QueryClientProvider>
  )
  return get
}

afterEach(() => {
  cleanup()
  clients.splice(0).forEach((client) => client.clear())
  vi.restoreAllMocks()
  useAuthStore.getState().auth.reset()
})

it('upstream-only permission cannot read business totals or reach either overview URL', () => {
  const get = renderOverview({
    upstream_topups: { read: true, write: true },
    operations: { read: false },
  })
  expect(screen.getByText('Access denied')).toBeVisible()
  expect(get).not.toHaveBeenCalled()
  expect(() => LegacyRoute.options.beforeLoad?.({} as never)).toThrow()
  expect(() =>
    UsageRoute.options.beforeLoad?.({
      params: { section: 'operations' },
      search: {},
    } as never)
  ).toThrow()
})

it('business overview keeps historical summaries and never loads or renders an upstream recharge form', async () => {
  const get = renderOverview({
    operations: { read: true },
    upstream_topups: { read: true, write: true },
  })
  expect(await screen.findByText('historical-customer')).toBeVisible()
  expect(screen.getByRole('heading', { name: 'Today' })).toBeVisible()
  for (const name of ['Record a top-up', 'Edit', 'Delete', 'Save']) {
    expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
  }
  expect(screen.queryByText('Upstream top-ups')).not.toBeInTheDocument()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(get).toHaveBeenCalledTimes(3)
  expect(get).toHaveBeenCalledWith('/api/operations/overview')
  expect(get).toHaveBeenCalledWith(
    '/api/yunshu-video/commerce-stats',
    expect.objectContaining({ signal: expect.anything() })
  )
})

it('revoking operations permission hides loaded summaries without enabling the old upstream query', async () => {
  const get = renderOverview({
    operations: { read: true },
    upstream_topups: { read: true },
  })
  expect(await screen.findByText('historical-customer')).toBeVisible()
  act(() =>
    useAuthStore.getState().auth.setUser({
      id: 4,
      username: 'finance-reader',
      role: ROLE.ADMIN,
      permissions: { admin_permissions: { upstream_topups: { read: true } } },
    })
  )
  expect(screen.getByText('Access denied')).toBeVisible()
  expect(screen.queryByText('historical-customer')).not.toBeInTheDocument()
  expect(get).toHaveBeenCalledTimes(3)
})

it.each([ROLE.USER, ROLE.ADMIN])(
  'role %s without operations access cannot issue a financial query',
  (role) => {
    const get = renderOverview({}, role)
    expect(screen.getByText('Access denied')).toBeVisible()
    expect(get).not.toHaveBeenCalled()
  }
)

it('legacy upstream links replace history with the operations overview only for a permitted reader', () => {
  renderOverview({ operations: { read: true } })
  try {
    LegacyRoute.options.beforeLoad?.({} as never)
    throw new Error('Expected legacy redirect')
  } catch (result) {
    expect(result).toMatchObject({
      options: {
        to: '/usage-logs/$section',
        params: { section: 'operations' },
        replace: true,
      },
    })
  }
  expect(LegacyRoute.options.component).toBeUndefined()
  expect(() =>
    UsageRoute.options.beforeLoad?.({
      params: { section: 'operations' },
      search: {},
    } as never)
  ).not.toThrow()
})

it('the super administrator reads overview and client statistics without an upstream query or write controls', async () => {
  const get = renderOverview({}, ROLE.SUPER_ADMIN)
  await waitFor(() =>
    expect(get).toHaveBeenCalledWith('/api/operations/overview')
  )
  expect(await screen.findByText('historical-customer')).toBeVisible()
  expect(get).toHaveBeenCalledTimes(3)
  expect(
    screen.queryByRole('button', { name: 'Record a top-up' })
  ).not.toBeInTheDocument()
})
