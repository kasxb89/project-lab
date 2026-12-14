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
import { getCoreRowModel, useReactTable } from '@tanstack/react-table'
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { useAuthStore, type AuthUser } from '@/stores/auth-store'

import { CommonLogsFilterBar } from '../common-logs-filter-bar'
import { UsageLogsProvider } from '../usage-logs-provider'

const clients: QueryClient[] = []
const pointerCaptureDescriptor = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  'setPointerCapture'
)
beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
})
const admin: AuthUser = {
  id: 42,
  username: 'log-reader',
  role: ROLE.ADMIN,
  permissions: {
    admin_permissions: { diagnostics: { read: true }, channel: { read: true } },
  },
}
const rows = [{ model_name: 'retired-row-model' }]

function Fixture() {
  const table = useReactTable({
    data: rows,
    columns: [{ accessorKey: 'model_name' }],
    getCoreRowModel: getCoreRowModel(),
  })
  return (
    <UsageLogsProvider>
      <CommonLogsFilterBar table={table} />
    </UsageLogsProvider>
  )
}

async function renderFilter(
  options: {
    user?: AuthUser
    entry?: string
    mobile?: boolean
    catalogFailure?: boolean
  } = {}
) {
  useAuthStore.getState().auth.setUser(options.user ?? admin)
  if (options.mobile) {
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
      configurable: true,
      value: vi.fn(),
    })
    const matchMedia = window.matchMedia
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === '(max-width: 640px)',
    }))
  }
  const get = vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url === '/api/channel/models' || url === '/api/user/models') {
      if (options.catalogFailure) throw new Error('Model catalog unavailable')
      return {
        data: {
          success: true,
          data:
            url === '/api/channel/models'
              ? [
                  { id: 'zeta-model' },
                  { id: 'alpha-model' },
                  { id: 'alpha-model' },
                ]
              : ['personal-model'],
        },
      }
    }
    if (url === '/api/group/') return { data: { success: true, data: [] } }
    if (url === '/api/user/self/groups') {
      return { data: { success: true, data: {} } }
    }
    return { data: { success: true, data: { quota: 0, rpm: 0, tpm: 0 } } }
  })
  const root = createRootRoute()
  const auth = createRoute({ getParentRoute: () => root, id: '_authenticated' })
  const logs = createRoute({
    getParentRoute: () => auth,
    path: '/usage-logs/$section',
    component: Fixture,
    validateSearch: (search: Record<string, unknown>) => search,
  })
  const router = createRouter({
    routeTree: root.addChildren([auth.addChildren([logs])]),
    history: createMemoryHistory({
      initialEntries: [options.entry ?? '/usage-logs/common'],
    }),
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  clients.push(client)
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  if (options.mobile) {
    await userEvent.click(
      await screen.findByRole('button', { name: /^Filter/ })
    )
  }
  await screen.findByRole('combobox', { name: 'Model Name' })
  return { router, get }
}

afterEach(() => {
  cleanup()
  clients.splice(0).forEach((client) => client.clear())
  vi.restoreAllMocks()
  useAuthStore.getState().auth.reset()
  if (pointerCaptureDescriptor) {
    Object.defineProperty(
      HTMLElement.prototype,
      'setPointerCapture',
      pointerCaptureDescriptor
    )
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, 'setPointerCapture')
  }
})

it('offers catalog and historical row models without typing, then applies only on Search', async () => {
  const { router } = await renderFilter()
  const input = screen.getByRole('combobox', { name: 'Model Name' })
  await userEvent.click(input)
  const option = await screen.findByRole('option', { name: 'alpha-model' })
  expect(screen.getAllByRole('option', { name: 'alpha-model' })).toHaveLength(1)
  expect(
    screen.getByRole('option', { name: 'retired-row-model' })
  ).toBeVisible()
  await userEvent.click(option)
  expect(input).toHaveValue('alpha-model')
  expect(router.state.location.search).not.toHaveProperty('model')
  await userEvent.click(screen.getByRole('button', { name: 'Search' }))
  await waitFor(() =>
    expect(router.state.location.search).toMatchObject({
      model: 'alpha-model',
      page: 1,
    })
  )
})

it('keeps the model popup wider than its field and bounded by the viewport', async () => {
  await renderFilter()
  await userEvent.click(screen.getByRole('combobox', { name: 'Model Name' }))
  await screen.findByRole('option', { name: 'alpha-model' })
  const popup = screen
    .getByRole('listbox')
    .closest('[data-slot="combobox-content"]')
  expect(popup).toHaveClass('w-[min(30rem,calc(100vw-2rem))]')
  expect(popup).toHaveClass('max-w-(--available-width)', 'min-w-0')
})

it('searches candidates and selects by keyboard without submitting a stale model', async () => {
  const { router } = await renderFilter()
  const input = screen.getByRole('combobox', { name: 'Model Name' })
  await userEvent.click(input)
  await screen.findByRole('option', { name: 'zeta-model' })
  await userEvent.type(input, 'zeta')
  expect(
    screen.queryByRole('option', { name: 'alpha-model' })
  ).not.toBeInTheDocument()
  await userEvent.keyboard('{ArrowDown}{Enter}')
  expect(input).toHaveValue('zeta-model')
  expect(router.state.location.search).not.toHaveProperty('model')
  await userEvent.click(screen.getByRole('button', { name: 'Search' }))
  await waitFor(() =>
    expect(router.state.location.search).toMatchObject({ model: 'zeta-model' })
  )
})

it('keeps URL-only historical models when the catalog fails and clears them through All models', async () => {
  const { router } = await renderFilter({
    entry: '/usage-logs/common?model=archived-only',
    catalogFailure: true,
  })
  const input = screen.getByRole('combobox', { name: 'Model Name' })
  expect(input).toHaveValue('archived-only')
  await userEvent.click(input)
  expect(
    await screen.findByRole('option', { name: 'archived-only' })
  ).toBeVisible()
  await userEvent.click(screen.getByRole('option', { name: 'All models' }))
  await userEvent.click(screen.getByRole('button', { name: 'Search' }))
  await waitFor(() =>
    expect(router.state.location.search).not.toHaveProperty('model')
  )
})

it('uses personal model access when a diagnostics administrator has no channel permission', async () => {
  const user = {
    ...admin,
    permissions: { admin_permissions: { diagnostics: { read: true } } },
  }
  const { get } = await renderFilter({ user })
  await userEvent.click(screen.getByRole('combobox', { name: 'Model Name' }))
  expect(
    await screen.findByRole('option', { name: 'personal-model' })
  ).toBeVisible()
  expect(get.mock.calls.some(([url]) => url === '/api/channel/models')).toBe(
    false
  )
})

it('drops broad catalog options immediately when channel permission is revoked', async () => {
  await renderFilter()
  const input = screen.getByRole('combobox', { name: 'Model Name' })
  await userEvent.click(input)
  await screen.findByRole('option', { name: 'alpha-model' })
  await act(async () =>
    useAuthStore.getState().auth.setUser({
      ...admin,
      permissions: { admin_permissions: { diagnostics: { read: true } } },
    })
  )
  await screen.findByRole('option', { name: 'personal-model' })
  expect(
    screen.queryByRole('option', { name: 'alpha-model' })
  ).not.toBeInTheDocument()
})

it('offers model choices inside the mobile drawer and retains the chosen model after Search', async () => {
  const { router } = await renderFilter({ mobile: true })
  const dialog = screen.getByRole('dialog', { name: 'Filter' })
  await userEvent.click(
    within(dialog).getByRole('combobox', { name: 'Model Name' })
  )
  await userEvent.click(
    await within(dialog).findByRole('option', { name: 'alpha-model' })
  )
  await userEvent.click(within(dialog).getByRole('button', { name: 'Search' }))
  await waitFor(() =>
    expect(router.state.location.search).toMatchObject({
      model: 'alpha-model',
      page: 1,
    })
  )
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  )
})
