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
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { STATUS_QUERY_KEY } from '@/lib/status-query'
import { Route as WalletRoute } from '@/routes/_authenticated/wallet/'

import { WalletEntry } from '../wallet-entry'

const clients: QueryClient[] = []
const workbenchStatus = {
  wallet_mode: 'workbench',
  workbench_wallet_url: 'https://101.201.122.55/account',
}

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(api, 'post').mockResolvedValue({
    data: { success: true, data: '1' },
  })
})

afterEach(() => {
  cleanup()
  for (const client of clients.splice(0)) client.clear()
  localStorage.clear()
})

function mockRequests(status: Record<string, unknown>) {
  return vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url === '/api/status') {
      return { data: { success: true, data: status } }
    }
    const nativeResponses: Record<string, unknown> = {
      '/api/user/self': { id: 1, quota: 0, used_quota: 0, request_count: 0 },
      '/api/user/aff': 'example',
      '/api/user/topup/info': {
        enable_online_topup: false,
        enable_stripe_topup: false,
        enable_redemption: false,
        pay_methods: [],
        min_topup: 1,
        stripe_min_topup: 1,
        amount_options: [],
        discount: {},
      },
      '/api/subscription/plans': [],
      '/api/subscription/self': { subscriptions: [], all_subscriptions: [] },
    }
    const data = url.startsWith('/api/user/topup/self?')
      ? { items: [], total: 0 }
      : nativeResponses[url]
    if (data === undefined) throw new Error(`Unexpected request: ${url}`)
    return { data: { success: true, data } }
  })
}

function createClient() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  clients.push(client)
  return client
}

function renderEntry(client = createClient()) {
  render(
    <QueryClientProvider client={client}>
      <WalletEntry />
    </QueryClientProvider>
  )
  return client
}

async function renderWalletRoute(initialUrl: string) {
  const client = createClient()
  const root = createRootRoute()
  const authenticated = createRoute({
    getParentRoute: () => root,
    id: '_authenticated',
  })
  const wallet = createRoute({
    getParentRoute: () => authenticated,
    path: 'wallet/',
    component: WalletRoute.options.component,
    validateSearch: WalletRoute.options.validateSearch,
  })
  const router = createRouter({
    routeTree: root.addChildren([authenticated.addChildren([wallet])]),
    history: createMemoryHistory({ initialEntries: [initialUrl] }),
  })
  await router.load()
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
}

it('opens the configured workbench wallet without requesting legacy wallet or subscription APIs', async () => {
  const get = mockRequests(workbenchStatus)
  await renderWalletRoute('/wallet')

  expect(
    await screen.findByRole('link', { name: 'Open workbench wallet' })
  ).toHaveAttribute('href', workbenchStatus.workbench_wallet_url)
  expect(get.mock.calls.map(([url]) => url)).toEqual(['/api/status'])
  expect(api.post).not.toHaveBeenCalled()
})

it.each([
  { system_name: 'Console' },
  { wallet_mode: 'native', workbench_wallet_url: '' },
])(
  'waits for a fresh explicit mode instead of mounting a cached wallet',
  async (cachedStatus) => {
    let resolveStatus: ((value: unknown) => void) | undefined
    const get = vi.spyOn(api, 'get').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveStatus = resolve
        })
    )
    const client = createClient()
    client.setQueryData(STATUS_QUERY_KEY, cachedStatus)
    renderEntry(client)

    expect(screen.getByText('Loading wallet settings...')).toBeVisible()
    expect(get.mock.calls.map(([url]) => url)).toEqual(['/api/status'])
    await act(async () => {
      resolveStatus?.({ data: { success: true, data: workbenchStatus } })
    })
    expect(
      await screen.findByRole('link', { name: 'Open workbench wallet' })
    ).toBeVisible()
    expect(get.mock.calls.map(([url]) => url)).toEqual(['/api/status'])
  }
)

it.each([
  ['missing mode', {}],
  ['unsupported mode', { wallet_mode: 'other' }],
  ['missing URL', { wallet_mode: 'workbench' }],
  [
    'executable URL',
    { wallet_mode: 'workbench', workbench_wallet_url: 'javascript:alert(1)' },
  ],
  [
    'relative URL',
    { wallet_mode: 'workbench', workbench_wallet_url: '/account' },
  ],
  [
    'unencrypted URL',
    {
      wallet_mode: 'workbench',
      workbench_wallet_url: 'http://example.com/account',
    },
  ],
  [
    'credential URL',
    {
      wallet_mode: 'workbench',
      workbench_wallet_url: 'https://user:password@example.com/account',
    },
  ],
  [
    'query URL',
    {
      wallet_mode: 'workbench',
      workbench_wallet_url: 'https://example.com/account?token=synthetic',
    },
  ],
  [
    'fragment URL',
    {
      wallet_mode: 'workbench',
      workbench_wallet_url: 'https://example.com/account#synthetic',
    },
  ],
  [
    'bare query URL',
    {
      wallet_mode: 'workbench',
      workbench_wallet_url: 'https://example.com/account?',
    },
  ],
] as const)(
  'shows a retryable error for %s without mounting legacy finance',
  async (_name, status) => {
    const get = mockRequests(status)
    renderEntry()
    expect(await screen.findByText('Wallet is unavailable')).toBeVisible()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(get.mock.calls.map(([url]) => url)).toEqual(['/api/status'])
    get.mockResolvedValue({ data: { success: true, data: workbenchStatus } })

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(
      await screen.findByRole('link', { name: 'Open workbench wallet' })
    ).toBeVisible()
    expect(get.mock.calls.map(([url]) => url)).toEqual([
      '/api/status',
      '/api/status',
    ])
    expect(api.post).not.toHaveBeenCalled()
  }
)

it('shows a retryable request failure and recovers from a fresh server response', async () => {
  const get = vi
    .spyOn(api, 'get')
    .mockRejectedValue(new Error('Status unavailable'))
  renderEntry()
  expect(await screen.findByText('Wallet is unavailable')).toBeVisible()
  expect(screen.getByText('Status unavailable')).toBeVisible()
  get.mockResolvedValue({ data: { success: true, data: workbenchStatus } })

  await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(
    await screen.findByRole('link', { name: 'Open workbench wallet' })
  ).toBeVisible()
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    '/api/status',
    '/api/status',
  ])
})

it('retains the native wallet route and its show_history search option', async () => {
  const get = mockRequests({ wallet_mode: 'native', workbench_wallet_url: '' })
  await renderWalletRoute('/wallet?show_history=true')

  expect(
    await screen.findByRole('dialog', { name: 'Billing History' })
  ).toBeVisible()
  await waitFor(() =>
    expect(get.mock.calls.map(([url]) => url)).toContain('/api/user/topup/info')
  )
  expect(get.mock.calls.map(([url]) => url)).toContain(
    '/api/subscription/plans'
  )
  expect(
    screen.queryByRole('link', { name: 'Open workbench wallet' })
  ).not.toBeInTheDocument()
})
