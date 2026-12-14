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
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { mediaPayload } from '@/features/media-operations/__tests__/fixtures'
import { videoPayload } from '@/features/video-usage/__tests__/fixtures'
import en from '@/i18n/locales/en.json'
import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { Route as ManagementRoute } from '@/routes/_authenticated/media-management'
import { Route as OperationsRoute } from '@/routes/_authenticated/media-operations'
import { useAuthStore } from '@/stores/auth-store'

import { MediaManagementPage } from '..'

const i18n = createInstance()
const clients: QueryClient[] = []
const limits = {
  schema: 1,
  revision: 'a'.repeat(64),
  tasks: 2,
  generation: 2,
  localMedia: 1,
}
const workbenchState = {
  desired: limits,
  connected: true,
  pending: false,
  runtime: {
    schema: 1,
    source: 'yunshu-workbench',
    applied: limits,
    channelRevision: 'b'.repeat(64),
    channelUpdatePending: false,
    queue: { concurrency: 2, active: 0, queued: 0 },
    generation: {
      maximum: 2,
      active: 0,
      queued: 0,
      unresolved: 0,
      creationPaused: false,
    },
    localMedia: { maximum: 1, active: 0, queued: 0 },
  },
}
function mockReports() {
  return vi.spyOn(api, 'get').mockImplementation(async (url) => {
    let data: unknown
    if (url === '/api/yunshu-video/workbench/tasks') {
      data = {
        schema: 1,
        source: 'yunshu-workbench',
        page: 1,
        pageSize: 20,
        total: 0,
        items: [],
      }
    } else if (url === '/api/yunshu-video/workbench/concurrency') {
      data = workbenchState
    } else if (url === '/api/media-operations') data = mediaPayload
    else if (url === '/api/video-usage') data = videoPayload
    else if (url === '/api/media-concurrency') {
      data = {
        schema_version: 1,
        revision: 'gateway',
        defaults: { video: 4, image: 10 },
        pool_overrides: [],
        pools: [],
      }
    } else throw new Error(`Unexpected API path: ${url}`)
    return { data: { success: true, data } }
  })
}
async function renderActualRoutes(path: string) {
  const root = createRootRoute()
  const management = createRoute({
    getParentRoute: () => root,
    path: '/media-management',
    validateSearch: ManagementRoute.options.validateSearch,
    beforeLoad: (context) =>
      ManagementRoute.options.beforeLoad?.(context as never),
    component: MediaManagementPage,
  })
  const alias = createRoute({
    getParentRoute: () => root,
    path: '/media-operations',
    validateSearch: OperationsRoute.options.validateSearch,
    beforeLoad: (context) =>
      OperationsRoute.options.beforeLoad?.(context as never),
    component: () => null,
  })
  const forbidden = createRoute({
    getParentRoute: () => root,
    path: '/403',
    component: () => <h1>Forbidden</h1>,
  })
  const router = createRouter({
    routeTree: root.addChildren([management, alias, forbidden]),
    basepath: '/ecommerce-admin',
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  await router.load()
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  clients.push(client)
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>
  )
  return router
}
beforeEach(async () => {
  await i18n.init({
    lng: 'en',
    fallbackLng: 'en',
    keySeparator: false,
    nsSeparator: false,
    resources: { en },
  })
  useAuthStore
    .getState()
    .auth.setUser({ id: 1, username: 'root', role: ROLE.SUPER_ADMIN })
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  clients.splice(0).forEach((client) => client.clear())
  useAuthStore.getState().auth.reset()
  vi.restoreAllMocks()
})

it.each([
  '/ecommerce-admin/media-operations?tab=workbench',
  '/ecommerce-admin/media-management?tab=workbench',
])(
  'the actual route %s reaches workbench management and preserves the deployed admin prefix',
  async (path) => {
    const get = mockReports()
    const router = await renderActualRoutes(path)
    expect(router.state.location.pathname).toBe('/media-management')
    expect(router.history.location.pathname).toBe(
      '/ecommerce-admin/media-management'
    )
    expect(router.state.location.search).toEqual({ tab: 'workbench' })
    expect(
      await screen.findByRole('tab', {
        name: 'Workbench tasks and concurrency',
      })
    ).toHaveAttribute('aria-selected', 'true')
    expect(
      await screen.findByLabelText('Workbench task concurrency')
    ).toHaveValue('2')
    expect(get.mock.calls.map((call) => call[0])).toEqual(
      expect.arrayContaining([
        '/api/yunshu-video/workbench/tasks',
        '/api/yunshu-video/workbench/concurrency',
      ])
    )
    expect(get.mock.calls.map((call) => call[0])).not.toContain(
      '/api/media-operations'
    )
  }
)

it('the deployed canonical page keeps its three gateway views and navigates to the working workbench tab', async () => {
  const get = mockReports()
  const router = await renderActualRoutes(
    '/ecommerce-admin/media-management?tab=tasks'
  )
  await screen.findByRole('table', { name: 'Current task records' })
  const tabs = within(
    screen.getByRole('tablist', { name: 'Image and video management sections' })
  )
  expect(tabs.getAllByRole('tab')).toHaveLength(4)
  for (const name of [
    'Task monitoring',
    'Concurrency settings',
    'Video statistics',
  ]) {
    expect(tabs.getByRole('tab', { name })).toBeInTheDocument()
  }
  await userEvent.click(
    tabs.getByRole('tab', { name: 'Workbench tasks and concurrency' })
  )
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ tab: 'workbench' })
  )
  expect(
    await screen.findByLabelText('Workbench task concurrency')
  ).toHaveValue('2')
  expect(get.mock.calls.map((call) => call[0])).not.toContain(
    '/api/media-concurrency'
  )
})

it('a video-only administrator cannot enter the workbench through the actual canonical route', async () => {
  useAuthStore.getState().auth.setUser({
    id: 2,
    username: 'video-admin',
    role: ROLE.ADMIN,
    permissions: {
      admin_permissions: {
        media_operations: { read: false },
        video_usage: { read: true },
      },
    },
  })
  const get = mockReports()
  const router = await renderActualRoutes(
    '/ecommerce-admin/media-management?tab=workbench'
  )
  await screen.findByRole('table', { name: 'Current video task records' })
  expect(router.state.location.search).toEqual({ tab: 'video' })
  expect(
    screen.queryByRole('tab', { name: 'Workbench tasks and concurrency' })
  ).not.toBeInTheDocument()
  expect(get.mock.calls.map((call) => call[0])).not.toContain(
    '/api/yunshu-video/workbench/tasks'
  )
})
