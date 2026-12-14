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
  getCommerceRecords,
  type CommerceRecordFilters,
} from '../commerce-records-api'
import { CommerceRecordsSection } from '../components/commerce-records'

const endpoint = '/api/yunshu-video/commerce-stats/records'
const clients: QueryClient[] = []
const reader: AuthUser = {
  id: 42,
  username: 'finance',
  role: ROLE.ADMIN,
  permissions: { admin_permissions: { operations: { read: true } } },
}
const defaults: CommerceRecordFilters = {
  kind: 'orders',
  clientSource: 'all',
  status: 'all',
  search: '',
  page: 1,
  pageSize: 20,
}
const createdAt = '2026-10-27T06:00:00.000Z'
const success = (data: unknown) => ({ data: { success: true, data } })
const failure = (status: number) =>
  Object.assign(new Error('Unavailable'), {
    isAxiosError: true,
    response: { status },
  })

function fixture(filters: CommerceRecordFilters = defaults) {
  const source = filters.clientSource === 'all' ? 'web' : filters.clientSource
  const common = {
    schema: 1,
    ledgerSourceId: 'local',
    asOf: createdAt,
    currency: 'CNY',
    creditScale: 100,
    kind: filters.kind,
    filters: {
      clientSource: filters.clientSource,
      status: filters.status,
      search: filters.search,
      from: filters.from,
      to: filters.to,
    },
    page: filters.page,
    pageSize: filters.pageSize,
    total: 21,
    summary: {
      paidOrderCount: 1,
      paidAmountMinor: 12345,
      rechargedCredits: 123450,
      redeemedCredits: 0,
      consumedCredits: 20,
      refundedCredits: 5,
      netConsumedCredits: 15,
    },
  }
  if (filters.kind === 'ledger') {
    return {
      ...common,
      items: [
        {
          id: 'ledger-1',
          ownerId: 'creator-1',
          clientSource: source,
          entryType: 'consume',
          deltaCredits: -20,
          createdAt,
          taskId: 'task-1',
        },
      ],
    }
  }
  return {
    ...common,
    items: [
      {
        id: `order-${source}-${filters.page}`,
        ownerId: 'creator-1',
        clientSource: source,
        status: filters.status === 'all' ? 'paid' : filters.status,
        amountMinor: 12345,
        currency: 'CNY',
        paymentMethod: 'wechat_native',
        offerName: 'Test recharge',
        credits: 123450,
        createdAt,
        updatedAt: createdAt,
        paidAt: createdAt,
      },
    ],
  }
}

function renderRecords(user: AuthUser | null = reader) {
  useAuthStore.getState().auth.setUser(user)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  clients.push(client)
  render(
    <QueryClientProvider client={client}>
      <CommerceRecordsSection />
    </QueryClientProvider>
  )
}

afterEach(() => {
  cleanup()
  clients.splice(0).forEach((client) => client.clear())
  vi.restoreAllMocks()
  useAuthStore.getState().auth.reset()
})

it('keeps Web WeChat payments in the Web source and formats stored CNY minor units', async () => {
  vi.spyOn(api, 'get').mockResolvedValue(success(fixture()))
  renderRecords()
  const row = await screen.findByRole('row', { name: /order-web-1/ })
  expect(within(row).getByText('Web')).toBeVisible()
  expect(within(row).getByText('WeChat Pay')).toBeVisible()
  expect(within(row).getByText('CN¥123.45')).toBeVisible()
  expect(row).not.toHaveTextContent('12,345.00')
  expect(
    screen.getByText(
      'Web payments, including WeChat scan payments, remain attributed to Web.'
    )
  ).toBeVisible()
})

it('switches trusted client source and resets pagination without choosing a payment provider', async () => {
  const get = vi
    .spyOn(api, 'get')
    .mockImplementation(async (_url, config) =>
      success(fixture(config?.params as CommerceRecordFilters))
    )
  renderRecords()
  await screen.findByRole('row', { name: /order-web-1/ })
  await userEvent.click(screen.getByRole('button', { name: 'Go to next page' }))
  await screen.findByRole('row', { name: /order-web-2/ })
  await userEvent.click(
    screen.getByRole('tab', { name: 'WeChat mini program' })
  )
  await screen.findByRole('row', { name: /order-miniapp-1/ })
  expect(get).toHaveBeenLastCalledWith(
    endpoint,
    expect.objectContaining({
      params: expect.objectContaining({
        clientSource: 'miniapp',
        page: 1,
        status: 'all',
      }),
    })
  )
  expect(
    screen.getByRole('tab', { name: 'WeChat mini program' })
  ).toHaveAttribute('aria-selected', 'true')
  expect(
    screen.queryByRole('row', { name: /order-web/ })
  ).not.toBeInTheDocument()
})

it('applies order/account search and creation date only after Search and supports clearing filters', async () => {
  const get = vi
    .spyOn(api, 'get')
    .mockImplementation(async (_url, config) =>
      success(fixture(config?.params as CommerceRecordFilters))
    )
  renderRecords()
  await screen.findByRole('row', { name: /order-web-1/ })
  await userEvent.type(
    screen.getByRole('textbox', { name: 'Order ID or account' }),
    'creator-1'
  )
  await userEvent.click(screen.getByRole('button', { name: 'Date Range' }))
  await userEvent.click(screen.getByRole('button', { name: 'Today' }))
  expect(get).toHaveBeenCalledTimes(1)
  await userEvent.click(screen.getByRole('button', { name: 'Search' }))
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
  expect(get).toHaveBeenLastCalledWith(
    endpoint,
    expect.objectContaining({
      params: expect.objectContaining({
        search: 'creator-1',
        from: expect.any(Number),
        to: expect.any(Number),
        page: 1,
      }),
    })
  )
  await userEvent.click(screen.getByRole('button', { name: 'Reset' }))
  await waitFor(() => expect(get).toHaveBeenCalledTimes(3))
  expect(get).toHaveBeenLastCalledWith(
    endpoint,
    expect.objectContaining({ params: defaults })
  )
})

it('offers creation-unknown separately and switches ledger filters without retaining payment status', async () => {
  const get = vi
    .spyOn(api, 'get')
    .mockImplementation(async (_url, config) =>
      success(fixture(config?.params as CommerceRecordFilters))
    )
  renderRecords()
  await screen.findByRole('row', { name: /order-web-1/ })
  await userEvent.click(
    screen.getByRole('combobox', { name: 'Payment status' })
  )
  await userEvent.click(
    screen.getByRole('option', { name: 'Payment creation unknown' })
  )
  await userEvent.click(screen.getByRole('button', { name: 'Search' }))
  await waitFor(() =>
    expect(get).toHaveBeenLastCalledWith(
      endpoint,
      expect.objectContaining({
        params: expect.objectContaining({ status: 'creation_unknown' }),
      })
    )
  )
  await userEvent.click(screen.getByRole('tab', { name: 'Credit ledger' }))
  const row = await screen.findByRole('row', { name: /ledger-1/ })
  expect(row).toHaveTextContent('-20')
  expect(get).toHaveBeenLastCalledWith(
    endpoint,
    expect.objectContaining({
      params: expect.objectContaining({
        kind: 'ledger',
        status: 'all',
        page: 1,
      }),
    })
  )
})

it('hides previous financial rows and totals when refreshing fails', async () => {
  const get = vi.spyOn(api, 'get').mockResolvedValue(success(fixture()))
  renderRecords()
  await screen.findByRole('row', { name: /order-web-1/ })
  get.mockRejectedValue(failure(503))
  await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
  expect(await screen.findByText('Commerce records unavailable')).toBeVisible()
  expect(
    screen.queryByRole('row', { name: /order-web-1/ })
  ).not.toBeInTheDocument()
  expect(screen.queryByText('CN¥123.45')).not.toBeInTheDocument()
})

it('keeps historical records selectable with the keyboard and shows an explicit empty result', async () => {
  const get = vi.spyOn(api, 'get').mockImplementation(async (_url, config) => {
    const data = fixture(config?.params as CommerceRecordFilters)
    if (data.filters.clientSource === 'unknown') {
      return success({
        ...data,
        total: 0,
        items: [],
        summary: {
          paidOrderCount: 0,
          paidAmountMinor: 0,
          rechargedCredits: 0,
          redeemedCredits: 0,
          consumedCredits: 0,
          refundedCredits: 0,
          netConsumedCredits: 0,
        },
      })
    }
    return success(data)
  })
  renderRecords()
  await screen.findByRole('row', { name: /order-web-1/ })
  screen.getByRole('tab', { name: 'WeChat mini program' }).focus()
  await userEvent.keyboard('{ArrowRight}{Enter}')
  expect(await screen.findByText('No matching payment records')).toBeVisible()
  expect(
    screen.getByRole('tab', { name: 'Historical / unknown' })
  ).toHaveAttribute('aria-selected', 'true')
  expect(get).toHaveBeenLastCalledWith(
    endpoint,
    expect.objectContaining({
      params: expect.objectContaining({ clientSource: 'unknown', page: 1 }),
    })
  )
  expect(screen.getByRole('button', { name: 'Go to next page' })).toBeDisabled()
})

it('does not issue financial requests for an ordinary account carrying a stale operations grant', () => {
  const get = vi.spyOn(api, 'get')
  renderRecords({ ...reader, role: ROLE.USER })
  expect(get).not.toHaveBeenCalled()
  expect(
    screen.queryByRole('region', { name: 'Payment reconciliation' })
  ).not.toBeInTheDocument()
})

it('shows an empty result without rendering a wide fixed-height table', async () => {
  vi.spyOn(api, 'get').mockResolvedValue(
    success({ ...fixture(), total: 0, items: [] })
  )
  renderRecords()
  expect(await screen.findByText('No matching payment records')).toBeVisible()
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
  expect(screen.queryByRole('columnheader')).not.toBeInTheDocument()
})

it('keeps client and payment method visible in a compact list at a 641px viewport', async () => {
  const originalMatchMedia = window.matchMedia
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
    const media = originalMatchMedia(query)
    const maxWidth = /max-width:\s*(\d+)px/.exec(query)
    const minWidth = /min-width:\s*(\d+)px/.exec(query)
    if (!maxWidth && !minWidth) return media
    return {
      ...media,
      matches:
        (!maxWidth || 641 <= Number(maxWidth[1])) &&
        (!minWidth || 641 >= Number(minWidth[1])),
    }
  })
  vi.spyOn(api, 'get').mockResolvedValue(success(fixture()))
  renderRecords()
  expect(await screen.findByText('order-web-1')).toBeVisible()
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
  expect(screen.getByText('Client', { exact: true })).toBeVisible()
  expect(screen.getByText('Payment method', { exact: true })).toBeVisible()
  expect(screen.getByText('WeChat Pay')).toBeVisible()
  expect(screen.getAllByText('Web', { exact: true })).toHaveLength(2)
})

it('blocks financial requests without permission and hides a late reply after access is revoked', async () => {
  let resolveResponse: (value: ReturnType<typeof success>) => void = () =>
    undefined
  const pending = new Promise<ReturnType<typeof success>>((resolve) => {
    resolveResponse = resolve
  })
  const get = vi.spyOn(api, 'get').mockReturnValue(pending)
  renderRecords({ ...reader, permissions: {} })
  expect(get).not.toHaveBeenCalled()
  act(() => useAuthStore.getState().auth.setUser(reader))
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1))
  act(() =>
    useAuthStore.getState().auth.setUser({ ...reader, permissions: {} })
  )
  await act(async () => {
    resolveResponse(success(fixture()))
    await pending
  })
  expect(
    screen.queryByRole('region', { name: 'Payment reconciliation' })
  ).not.toBeInTheDocument()
  expect(screen.queryByText('creator-1')).not.toBeInTheDocument()
})

it('hides an absent feature but rejects malformed currency and mismatched client data', async () => {
  const get = vi.spyOn(api, 'get').mockRejectedValue(failure(404))
  renderRecords()
  await waitFor(() =>
    expect(
      screen.queryByRole('region', { name: 'Payment reconciliation' })
    ).not.toBeInTheDocument()
  )
  await expect(getCommerceRecords(defaults)).resolves.toBeNull()
  get.mockResolvedValue(success({ ...fixture(), currency: 'USD' }))
  await expect(getCommerceRecords(defaults)).rejects.toThrow()
  get.mockResolvedValue(success(fixture()))
  await expect(
    getCommerceRecords({ ...defaults, clientSource: 'miniapp' })
  ).rejects.toThrow()
})

it('rejects a returned row outside the requested payment status or creation period', async () => {
  const selected = { ...defaults, status: 'paid' }
  const data = fixture(selected)
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValue(
      success({ ...data, items: [{ ...data.items[0], status: 'pending' }] })
    )
  await expect(getCommerceRecords(selected)).rejects.toThrow()
  const timed = { ...defaults, from: Date.parse(createdAt) + 1 }
  get.mockResolvedValue(success(fixture(timed)))
  await expect(getCommerceRecords(timed)).rejects.toThrow()
})
