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
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { useAuthStore, type AuthUser } from '@/stores/auth-store'

import {
  getClientSourceStats,
  type ClientSourceStats,
} from '../client-source-stats-api'
import { ClientSourceStatsSection } from '../components/client-source-stats'

const endpoint = '/api/yunshu-video/commerce-stats'
const clients: QueryClient[] = []
const reader: AuthUser = {
  id: 42,
  username: 'finance-reader',
  role: ROLE.ADMIN,
  permissions: { admin_permissions: { operations: { read: true } } },
}

function fixture(): ClientSourceStats {
  return {
    schema: 1,
    scope: 'all-time',
    ledgerSourceId: 'local-ledger',
    asOf: '2026-10-27T04:00:00.000Z',
    currency: 'CNY',
    creditScale: 100,
    balanceCredits: 186.25,
    sourceTotals: {
      web: {
        paidOrderCount: 2,
        paidAmountMinor: 12345,
        rechargedCredits: 180.5,
        redeemedCredits: 3.25,
        consumedCredits: 10,
        refundedCredits: 2,
        netConsumedCredits: 8,
        pendingReservedCredits: 1,
        reviewCredits: 1,
        settledConsumedCredits: 6,
      },
      miniapp: {
        paidOrderCount: 1,
        paidAmountMinor: 250,
        rechargedCredits: 5,
        redeemedCredits: 1,
        consumedCredits: 3,
        refundedCredits: 0.5,
        netConsumedCredits: 2.5,
        pendingReservedCredits: 1,
        reviewCredits: 0.5,
        settledConsumedCredits: 1,
      },
      unknown: {
        paidOrderCount: 0,
        paidAmountMinor: 0,
        rechargedCredits: 0,
        redeemedCredits: 8,
        consumedCredits: 1,
        refundedCredits: 0,
        netConsumedCredits: 1,
        pendingReservedCredits: 0,
        reviewCredits: 0,
        settledConsumedCredits: 1,
      },
    },
  }
}

function renderStats(user: AuthUser | null = reader) {
  useAuthStore.getState().auth.setUser(user)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  clients.push(client)
  render(
    <QueryClientProvider client={client}>
      <ClientSourceStatsSection />
    </QueryClientProvider>
  )
}

const failure = (status: number) =>
  Object.assign(new Error('Fixture statistics unavailable'), {
    isAxiosError: true,
    response: { status },
  })
const successful = (data: unknown) => ({ data: { success: true, data } })

afterEach(() => {
  cleanup()
  clients.splice(0).forEach((client) => client.clear())
  vi.restoreAllMocks()
  useAuthStore.getState().auth.reset()
})

it('renders three client sources, converts only CNY minor amounts, and displays one shared credit balance', async () => {
  const get = vi.spyOn(api, 'get').mockResolvedValue(successful(fixture()))
  renderStats()
  const table = await screen.findByRole('table', {
    name: 'Client billing breakdown',
  })
  const rows = within(table).getAllByRole('row')
  expect(rows).toHaveLength(4)
  const web = within(table).getByRole('row', { name: /Web/ })
  const webCells = within(web).getAllByRole('cell')
  expect(webCells[1]).toHaveTextContent('123.45')
  expect(webCells[1]).toHaveTextContent('¥')
  expect(webCells[1]).not.toHaveTextContent('12,345')
  expect(webCells[2]).toHaveTextContent('180.5 / 3.25')
  expect(webCells[3]).toHaveTextContent('6')
  expect(webCells[4]).toHaveTextContent('1 / 1')
  expect(webCells[5]).toHaveTextContent('2')
  expect(webCells[6]).toHaveTextContent('10 / 8')
  expect(
    within(table).getByRole('row', { name: /Mini program/ })
  ).toHaveTextContent('2.50')
  expect(
    within(table).getByRole('row', { name: /Historical \/ unknown/ })
  ).toHaveTextContent('0 / 8')
  expect(
    screen.getAllByText('Shared wallet balance: 186.25 Credits')
  ).toHaveLength(1)
  expect(
    screen.getByText(
      'Shared wallet. Recharges and spending are attributed to the originating client.'
    )
  ).toBeVisible()
  expect(
    screen.getByText(/returned credits are not cash refunds/)
  ).toBeVisible()
  expect(get).toHaveBeenCalledTimes(1)
})

it('shows unavailable instead of inventing zero totals when the ledger cannot be read', async () => {
  vi.spyOn(api, 'get').mockRejectedValue(failure(503))
  renderStats()
  expect(
    await screen.findByText('Billing statistics unavailable')
  ).toBeVisible()
  expect(
    screen.getByText(
      'The ledger could not be read. No zero totals are inferred.'
    )
  ).toBeVisible()
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
  expect(screen.queryByText(/Shared wallet balance:/)).not.toBeInTheDocument()
})

it('hides previously loaded totals when refresh fails instead of presenting cached totals as current', async () => {
  const get = vi.spyOn(api, 'get').mockResolvedValue(successful(fixture()))
  renderStats()
  await screen.findByRole('table')
  get.mockRejectedValue(failure(503))
  await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
  expect(
    await screen.findByText('Billing statistics unavailable')
  ).toBeVisible()
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
  expect(screen.queryByText(/Shared wallet balance:/)).not.toBeInTheDocument()
})

it('hides the section on a non-Yunshu 404 without displaying zero or an unavailable card', async () => {
  const get = vi.spyOn(api, 'get').mockRejectedValue(failure(404))
  renderStats()
  await waitFor(() =>
    expect(
      screen.queryByRole('region', { name: 'Client billing breakdown' })
    ).not.toBeInTheDocument()
  )
  expect(get).toHaveBeenCalledTimes(1)
  expect(
    screen.queryByText('Billing statistics unavailable')
  ).not.toBeInTheDocument()
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
})

it.each([
  [
    'permission missing',
    {
      ...reader,
      permissions: { admin_permissions: { operations: { read: false } } },
    },
  ],
  ['ordinary role despite a stale grant', { ...reader, role: ROLE.USER }],
  ['logged out', null],
] as const)('does not request financial data when %s', (_name, user) => {
  const get = vi.spyOn(api, 'get')
  renderStats(user)
  expect(get).not.toHaveBeenCalled()
  expect(
    screen.queryByRole('region', { name: 'Client billing breakdown' })
  ).not.toBeInTheDocument()
})

it.each([
  [
    'operations permission is revoked',
    {
      ...reader,
      permissions: { admin_permissions: { operations: { read: false } } },
    },
  ],
  ['the role is downgraded', { ...reader, role: ROLE.USER }],
  ['the user logs out', null],
] as const)(
  'hides loaded financial cache and stops requests when %s',
  async (_name, user) => {
    const get = vi.spyOn(api, 'get').mockResolvedValue(successful(fixture()))
    renderStats()
    await screen.findByRole('table')
    await act(async () => {
      useAuthStore.getState().auth.setUser(user)
    })
    expect(
      screen.queryByRole('region', { name: 'Client billing breakdown' })
    ).not.toBeInTheDocument()
    expect(screen.queryByText(/Shared wallet balance:/)).not.toBeInTheDocument()
    expect(get).toHaveBeenCalledTimes(1)
  }
)

it('does not reveal a late financial response after permission has been revoked', async () => {
  let resolveResponse: (response: ReturnType<typeof successful>) => void = () =>
    undefined
  const pending = new Promise<ReturnType<typeof successful>>((resolve) => {
    resolveResponse = resolve
  })
  const get = vi.spyOn(api, 'get').mockReturnValue(pending)
  renderStats()
  expect(screen.getByRole('status')).toHaveTextContent('Loading...')
  await act(async () => {
    useAuthStore.getState().auth.setUser({ ...reader, permissions: {} })
  })
  await act(async () => {
    resolveResponse(successful(fixture()))
    await pending
  })
  expect(
    screen.queryByRole('region', { name: 'Client billing breakdown' })
  ).not.toBeInTheDocument()
  expect(screen.queryByText(/Shared wallet balance:/)).not.toBeInTheDocument()
  expect(get).toHaveBeenCalledTimes(1)
})

it('treats a malformed statistics payload as unavailable instead of filling missing totals with zero', async () => {
  const malformed = fixture()
  vi.spyOn(api, 'get').mockResolvedValue(
    successful({
      ...malformed,
      sourceTotals: { web: malformed.sourceTotals.web },
    })
  )
  renderStats()
  expect(
    await screen.findByText('Billing statistics unavailable')
  ).toBeVisible()
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
})

it('requests and validates the public schema while forwarding cancellation to the API boundary', async () => {
  const controller = new AbortController()
  const get = vi.spyOn(api, 'get').mockResolvedValue(successful(fixture()))
  await expect(getClientSourceStats(controller.signal)).resolves.toEqual(
    fixture()
  )
  expect(get).toHaveBeenCalledExactlyOnceWith(endpoint, {
    signal: controller.signal,
  })
})

it.each([
  [
    'wrong cash currency',
    (data: ClientSourceStats) => ({ ...data, currency: 'USD' }),
  ],
  [
    'wrong credit scale',
    (data: ClientSourceStats) => ({ ...data, creditScale: 1 }),
  ],
  [
    'fractional CNY minor amount',
    (data: ClientSourceStats) => ({
      ...data,
      sourceTotals: {
        ...data.sourceTotals,
        web: { ...data.sourceTotals.web, paidAmountMinor: 12.5 },
      },
    }),
  ],
  [
    'missing historical source',
    (data: ClientSourceStats) => ({
      ...data,
      sourceTotals: {
        web: data.sourceTotals.web,
        miniapp: data.sourceTotals.miniapp,
      },
    }),
  ],
])(
  'rejects %s rather than accepting an ambiguous billing unit',
  async (_name, mutate) => {
    vi.spyOn(api, 'get').mockResolvedValue(successful(mutate(fixture())))
    await expect(getClientSourceStats()).rejects.toThrow()
  }
)

it.each([403, 503])(
  'propagates HTTP %s instead of treating it as an absent feature',
  async (status) => {
    const error = failure(status)
    vi.spyOn(api, 'get').mockRejectedValue(error)
    await expect(getClientSourceStats()).rejects.toBe(error)
  }
)

it('returns null only for the missing feature response and rejects an unsuccessful server envelope', async () => {
  const get = vi.spyOn(api, 'get').mockRejectedValue(failure(404))
  await expect(getClientSourceStats()).resolves.toBeNull()
  get.mockResolvedValue({
    data: { success: false, message: 'Fixture ledger unavailable' },
  })
  await expect(getClientSourceStats()).rejects.toThrow()
})
