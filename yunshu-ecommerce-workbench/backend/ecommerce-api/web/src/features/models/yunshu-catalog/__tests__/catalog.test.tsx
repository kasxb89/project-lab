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
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AxiosError } from 'axios'
import i18next from 'i18next'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { pricingOptions } from '@/features/model-pricing/pricing'
import { toIntlLocale } from '@/i18n/languages'
import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { Route as ModelsRoute } from '@/routes/_authenticated/models/$section'
import { useAuthStore } from '@/stores/auth-store'

import { YunshuCatalog } from '..'
import { Models } from '../..'
import { getYunshuCatalog } from '../api'
import { CatalogTable } from '../catalog-table'
import { formatCatalogCny } from '../price-format'
import { yunshuModelSchema } from '../types'

const snapshot = JSON.parse(
  readFileSync(
    resolve(process.cwd(), '../yunshu/catalog/model-catalog.json'),
    'utf8'
  )
)
const clients: QueryClient[] = []
const endpoint = '/api/yunshu-video/model-catalog'
const retailBook = {
  ...JSON.parse(
    readFileSync(
      resolve(process.cwd(), '../model/workbench_retail_seed.json'),
      'utf8'
    )
  ),
  revision: 'a'.repeat(64),
}

it('preserves fixed CNY precision across all interface locales while source metadata translates without exposing prices', async () => {
  for (const language of [
    'zhCN',
    'zhTW',
    'en',
    'fr',
    'ja',
    'ru',
    'vi',
    'invalid-language',
  ]) {
    expect(formatCatalogCny(0.123456, toIntlLocale(language))).toContain(
      '123456'
    )
  }
  const model = yunshuModelSchema.parse(
    snapshot.models.find((model: { kind: string }) => model.kind === 'image')
  )
  i18next.addResourceBundle('zhCN', 'translation', { Name: '模型名称' })
  render(<CatalogTable models={[model]} />)
  expect(
    screen.queryByRole('columnheader', { name: 'Retail price' })
  ).not.toBeInTheDocument()
  try {
    await act(async () => {
      await i18next.changeLanguage('zhCN')
    })
    expect(screen.getByText('模型名称')).toBeVisible()
  } finally {
    await act(async () => {
      await i18next.changeLanguage('en')
    })
    i18next.removeResourceBundle('zhCN', 'translation')
  }
})

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  useAuthStore
    .getState()
    .auth.setUser({ id: 7, username: 'catalog-admin', role: ROLE.ADMIN })
})
afterEach(() => {
  cleanup()
  clients.splice(0).forEach((client) => client.clear())
  useAuthStore.getState().auth.reset()
  vi.restoreAllMocks()
})

function respond(data: unknown = snapshot) {
  return vi.spyOn(api, 'get').mockImplementation(async (path) => ({
    data: {
      success: true,
      data: path === '/api/yunshu-video/retail-prices' ? retailBook : data,
    },
  }))
}
function renderCatalog() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  clients.push(client)
  render(
    <QueryClientProvider client={client}>
      <YunshuCatalog />
    </QueryClientProvider>
  )
  fireEvent.click(
    screen.getByRole('button', { name: 'Source catalog (read only)' })
  )
  return client
}
async function renderModels(initialUrl = '/models/web') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  clients.push(client)
  const root = createRootRoute()
  const authenticated = createRoute({
    getParentRoute: () => root,
    id: '_authenticated',
  })
  const models = createRoute({
    getParentRoute: () => authenticated,
    path: 'models/$section',
    component: Models,
  })
  const router = createRouter({
    routeTree: root.addChildren([authenticated.addChildren([models])]),
    history: createMemoryHistory({ initialEntries: [initialUrl] }),
  })
  await router.load()
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  if (initialUrl === '/models/web') {
    fireEvent.click(
      screen.getByRole('button', { name: 'Source catalog (read only)' })
    )
  }
  return router
}

it('validates the real 66-entry retail mirror while retaining all native parameters and billing labels', async () => {
  const get = respond()
  const data = await getYunshuCatalog()
  expect(data?.models).toHaveLength(66)
  expect(data?.models.filter((model) => model.kind === 'image')).toHaveLength(
    10
  )
  expect(data?.models.filter((model) => model.kind === 'video')).toHaveLength(
    13
  )
  expect(data?.models.map((model) => model.id)).toEqual(
    snapshot.models.map((model: { id: string }) => model.id)
  )
  expect(data?.models[0]?.paramSchema).toEqual(snapshot.models[0].paramSchema)
  expect(
    data?.models.every((model) => model.id === `ycapi-${model.upstreamModelId}`)
  ).toBe(true)
  expect(data?.models[0]).toHaveProperty('catalogBillingMode')
  expect(data?.models[0]).not.toHaveProperty('billingMode')
  expect(data?.execution.mjBlendTransport).toEqual(
    snapshot.execution.mjBlendTransport
  )
  expect(data?.execution.mjBlendTransport?.canonical).toContain(
    'count = output count'
  )
  expect(data?.execution.mjBlendTransport?.quote).toContain(
    'image_count = distinct real reference count'
  )
  expect(data?.execution.mjBlendTransport?.invoke).toContain('no image_count')
  expect(data?.execution.mjBlendTransport?.retail).toBe(
    'image_count is reference count only; markup uses output images'
  )
  expect(data?.verification.catalogIntegrationChecks).toEqual(
    snapshot.verification.catalogIntegrationChecks
  )
  expect(data?.models.filter((model) => model.kind === 'text')).toHaveLength(40)
  expect(data?.models.filter((model) => model.kind === 'audio')).toHaveLength(3)
  expect(
    data?.models.reduce(
      (total, model) => total + (model.priceRows?.length || 0),
      0
    )
  ).toBe(160)
  expect(
    data?.models.every((model) =>
      model.priceRows?.every(
        (row) =>
          row.procurementCny < row.retailCny &&
          row.retailCny < row.officialCny &&
          row.laneId.startsWith(`${model.upstreamModelId}@`)
      )
    )
  ).toBe(true)
  expect(data?.verification.sourceChecks).toMatchObject({
    approvedModels: 66,
    parameterPriceRows: 160,
  })
  expect(data?.verification.knownIssues).toEqual([])
  expect(data?.verification.paidGenerationAllModelsVerified).toBe(false)
  expect(get).toHaveBeenCalledWith(
    endpoint,
    expect.objectContaining({ signal: undefined })
  )
})

it('shows the Web tab with only read-only catalog actions and no editable metadata or pricing requests', async () => {
  const get = respond()
  expect(() =>
    ModelsRoute.options.beforeLoad?.({ params: { section: 'web' } } as never)
  ).not.toThrow()
  await renderModels()
  expect(
    await screen.findByRole('tab', { name: 'Web models' })
  ).toHaveAttribute('aria-selected', 'true')
  expect(
    await screen.findByText(
      '66 models · 40 text · 10 image · 13 video · 3 audio'
    )
  ).toBeVisible()
  expect(
    screen.getByText(
      'Source metadata only. Prices are shown only for connected workbench models above.'
    )
  ).toBeVisible()
  expect(
    screen.queryByRole('button', { name: /Add Model|Sync|Edit|Save pricing/ })
  ).not.toBeInTheDocument()
  expect(
    get.mock.calls.every(([path]) =>
      [endpoint, '/api/yunshu-video/retail-prices', '/api/status'].includes(
        String(path)
      )
    )
  ).toBe(true)
})

it('filters images and videos by type and searches both public and upstream identities', async () => {
  respond()
  renderCatalog()
  await screen.findByText('66 models · 40 text · 10 image · 13 video · 3 audio')
  await userEvent.selectOptions(
    within(screen.getByRole('region', { name: 'Web model catalog' })).getByRole(
      'combobox',
      { name: 'Type' }
    ),
    'video'
  )
  await userEvent.type(
    screen.getByRole('textbox', { name: 'Search Web models' }),
    'ycapi-minimax-h3'
  )
  const table = within(
    screen.getByRole('region', { name: 'Web model catalog' })
  ).getByRole('table')
  expect(within(table).getAllByRole('row')).toHaveLength(2)
  expect(within(table).getByText('minimax-h3', { exact: true })).toBeVisible()
  await userEvent.selectOptions(
    within(screen.getByRole('region', { name: 'Web model catalog' })).getByRole(
      'combobox',
      { name: 'Type' }
    ),
    'image'
  )
  expect(await screen.findByText('No matching Web models')).toBeVisible()
})

it('details expose the complete native schema and linkages as read-only text with a dynamic-price warning', async () => {
  const user = userEvent.setup()
  const clipboard = vi
    .spyOn(navigator.clipboard, 'writeText')
    .mockResolvedValue()
  const model = snapshot.models.find(
    (item: { id: string }) => item.id === 'ycapi-seedance-2-5'
  )
  respond()
  renderCatalog()
  await screen.findByText('66 models · 40 text · 10 image · 13 video · 3 audio')
  await userEvent.type(
    screen.getByRole('textbox', { name: 'Search Web models' }),
    model.id
  )
  await userEvent.click(
    screen.getByRole('button', { name: `View parameters: ${model.name}` })
  )
  const dialog = await screen.findByRole('dialog', { name: model.name })
  const editor = await within(dialog).findByRole('textbox', {
    name: 'Native parameter schema',
  })
  expect(editor).toHaveAttribute('aria-readonly', 'true')
  await user.click(
    within(dialog).getByRole('button', { name: 'Copy parameter schema' })
  )
  const copied = JSON.parse(String(clipboard.mock.calls[0]?.[0]))
  expect(copied.paramSchema).toEqual(model.paramSchema)
  expect(copied.linkages).toEqual(model.linkages)
  expect(copied.frameReferenceExclusive).toBe(model.frameReferenceExclusive)
  expect(
    within(dialog).getByText(
      'Source metadata only. Prices are shown only for connected workbench models above.'
    )
  ).toBeVisible()
  expect(
    within(dialog).queryByRole('button', { name: 'Save' })
  ).not.toBeInTheDocument()
  await userEvent.keyboard('{Escape}')
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  )
})

it('copies the Web identity using the shared clipboard action', async () => {
  const user = userEvent.setup()
  const clipboard = vi
    .spyOn(navigator.clipboard, 'writeText')
    .mockResolvedValue()
  respond()
  renderCatalog()
  await screen.findByText('66 models · 40 text · 10 image · 13 video · 3 audio')
  await user.type(
    screen.getByRole('textbox', { name: 'Search Web models' }),
    'ycapi-minimax-h3'
  )
  await user.click(screen.getByRole('button', { name: 'Copy Web model ID' }))
  expect(clipboard).toHaveBeenCalledWith('ycapi-minimax-h3')
})

it('keeps source quote evidence in the parsed snapshot without exposing source prices or pricing detail controls', async () => {
  respond()
  const catalog = await getYunshuCatalog()
  expect(catalog?.verification.paidGenerationAllModelsVerified).toBe(false)
  expect(catalog?.verification.generationCallsThisSync).toBe(0)
  renderCatalog()
  await screen.findByText('66 models · 40 text · 10 image · 13 video · 3 audio')
  expect(
    screen.queryByRole('button', { name: 'Source and pricing details' })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByText(catalog?.pricing.version || 'missing-version')
  ).not.toBeInTheDocument()
  expect(
    screen.queryByText(
      '160 verified price rows. Text and audio input/output are priced separately.'
    )
  ).not.toBeInTheDocument()
})

it('parameter details preserve undeclared frame constraints and prompt limits instead of inventing defaults', async () => {
  const user = userEvent.setup()
  const clipboard = vi
    .spyOn(navigator.clipboard, 'writeText')
    .mockResolvedValue()
  const model = { ...snapshot.models[0] }
  delete model.frameReferenceExclusive
  delete model.maxPromptChars
  respond({ ...snapshot, models: [model, ...snapshot.models.slice(1)] })
  renderCatalog()
  await screen.findByText('66 models · 40 text · 10 image · 13 video · 3 audio')
  await user.type(
    screen.getByRole('textbox', { name: 'Search Web models' }),
    model.id
  )
  await user.click(
    screen.getByRole('button', { name: `View parameters: ${model.name}` })
  )
  const dialog = await screen.findByRole('dialog', { name: model.name })
  await user.click(
    within(dialog).getByRole('button', { name: 'Copy parameter schema' })
  )
  const copied = JSON.parse(String(clipboard.mock.calls[0]?.[0]))
  expect(copied.paramSchema).toEqual(model.paramSchema)
  expect(copied).not.toHaveProperty('frameReferenceExclusive')
  expect(copied).not.toHaveProperty('maxPromptChars')
})

it('keeps the selected Web tab reachable and shows unavailable source when the optional mirror does not exist', async () => {
  vi.spyOn(api, 'get').mockRejectedValue(
    new AxiosError('not found', 'ERR_BAD_REQUEST', undefined, undefined, {
      status: 404,
    } as never)
  )
  await renderModels()
  expect(
    await screen.findByText(
      'Web model catalog is unavailable in this deployment.'
    )
  ).toBeVisible()
  expect(screen.getByRole('tab', { name: 'Web models' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  expect(
    screen.queryByRole('button', { name: 'Add Model' })
  ).not.toBeInTheDocument()
})

it('keeps the metadata page usable when the optional catalog API returns 404', async () => {
  vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (path === endpoint) {
      throw new AxiosError(
        'not found',
        'ERR_BAD_REQUEST',
        undefined,
        undefined,
        { status: 404 } as never
      )
    }
    if (path === '/api/option/model_pricing') {
      return {
        data: {
          success: true,
          data: {
            entries: [],
            options: pricingOptions({}),
            empty_version: 'empty',
          },
        },
      }
    }
    return { data: { success: true, data: { items: [], total: 0 } } }
  })
  await renderModels('/models/metadata')
  expect(await screen.findByText('No Models Found')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Add Model' })).toBeVisible()
  expect(screen.getByRole('tab', { name: 'Models' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  expect(
    screen.queryByRole('tab', { name: 'Web models' })
  ).not.toBeInTheDocument()
})

it('ordinary users never request the catalog even when a cached administrator result exists', () => {
  const get = respond()
  useAuthStore
    .getState()
    .auth.setUser({ id: 7, username: 'catalog-admin', role: ROLE.USER })
  const client = new QueryClient()
  clients.push(client)
  client.setQueryData(['yunshu-model-catalog', 7, ROLE.ADMIN], snapshot)
  render(
    <QueryClientProvider client={client}>
      <YunshuCatalog />
    </QueryClientProvider>
  )
  expect(screen.getByText('Access denied')).toBeVisible()
  expect(
    screen.queryByText('66 models · 40 text · 10 image · 13 video · 3 audio')
  ).not.toBeInTheDocument()
  expect(get).not.toHaveBeenCalled()
  expect(() =>
    ModelsRoute.options.beforeLoad?.({ params: { section: 'web' } } as never)
  ).toThrow()
})

it('logout removes visible details and the old account cache without requesting another identity', async () => {
  const get = respond()
  const client = renderCatalog()
  await screen.findByText('66 models · 40 text · 10 image · 13 video · 3 audio')
  const first = screen.getAllByRole('button', { name: /^View parameters:/ })[0]
  expect(first).toBeDefined()
  if (first) await userEvent.click(first)
  await screen.findByRole('dialog')
  act(() => useAuthStore.getState().auth.reset())
  expect(screen.getByText('Access denied')).toBeVisible()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(
    screen.queryByText('66 models · 40 text · 10 image · 13 video · 3 audio')
  ).not.toBeInTheDocument()
  await waitFor(() =>
    expect(
      client.getQueryData(['yunshu-model-catalog', 7, ROLE.ADMIN])
    ).toBeUndefined()
  )
  expect(get.mock.calls.filter(([path]) => path === endpoint)).toHaveLength(1)
})

it('same-account runtime demotion hides the loaded catalog and removes its private cache', async () => {
  const get = respond()
  const client = renderCatalog()
  await screen.findByText('66 models · 40 text · 10 image · 13 video · 3 audio')
  act(() =>
    useAuthStore
      .getState()
      .auth.setUser({ id: 7, username: 'catalog-admin', role: ROLE.USER })
  )
  expect(screen.getByText('Access denied')).toBeVisible()
  expect(
    screen.queryByText('66 models · 40 text · 10 image · 13 video · 3 audio')
  ).not.toBeInTheDocument()
  await waitFor(() =>
    expect(
      client.getQueryData(['yunshu-model-catalog', 7, ROLE.ADMIN])
    ).toBeUndefined()
  )
  expect(get.mock.calls.filter(([path]) => path === endpoint)).toHaveLength(1)
})

it('switching administrators hides the previous account snapshot while the new request is pending', async () => {
  let complete: () => void = () => undefined
  const get = respond()
  const client = renderCatalog()
  await screen.findByText('66 models · 40 text · 10 image · 13 video · 3 audio')
  get.mockImplementation(async (path) => {
    if (path === '/api/yunshu-video/retail-prices') {
      return { data: { success: true, data: retailBook } }
    }
    await new Promise<void>((resolve) => {
      complete = resolve
    })
    return { data: { success: true, data: snapshot } }
  })
  act(() =>
    useAuthStore
      .getState()
      .auth.setUser({ id: 8, username: 'other-admin', role: ROLE.ADMIN })
  )
  expect(
    screen.queryByText('66 models · 40 text · 10 image · 13 video · 3 audio')
  ).not.toBeInTheDocument()
  await waitFor(() =>
    expect(
      client.getQueryData(['yunshu-model-catalog', 7, ROLE.ADMIN])
    ).toBeUndefined()
  )
  await act(async () => {
    complete()
  })
  await userEvent.click(
    screen.getByRole('button', { name: 'Source catalog (read only)' })
  )
  expect(
    await screen.findByText(
      '66 models · 40 text · 10 image · 13 video · 3 audio'
    )
  ).toBeVisible()
})

it('fails closed for duplicate identities and never promotes directory billing labels into prices', async () => {
  respond({
    ...snapshot,
    models: [snapshot.models[0], snapshot.models[0]],
    count: 2,
  })
  await expect(getYunshuCatalog()).rejects.toThrow()
})

it('retains explicitly declared false and zero metadata without replacing them with defaults', async () => {
  respond({
    ...snapshot,
    models: snapshot.models.map((model: object, index: number) =>
      index === 0
        ? { ...model, frameReferenceExclusive: false, maxPromptChars: 0 }
        : model
    ),
  })
  const catalog = await getYunshuCatalog()
  expect(catalog?.models[0]?.frameReferenceExclusive).toBe(false)
  expect(catalog?.models[0]?.maxPromptChars).toBe(0)
})

it('never exposes prices for unconnected source models even after opening their metadata', async () => {
  respond()
  renderCatalog()
  await screen.findByText('66 models · 40 text · 10 image · 13 video · 3 audio')
  const source = within(
    screen.getByRole('region', { name: 'Web model catalog' })
  )
  expect(
    source.queryByRole('columnheader', { name: 'Retail price' })
  ).not.toBeInTheDocument()
  expect(
    source.queryByRole('columnheader', { name: 'Current procurement cost' })
  ).not.toBeInTheDocument()
  await userEvent.click(
    source.getAllByRole('button', { name: /^View parameters:/ })[0]
  )
  const dialog = await screen.findByRole('dialog')
  expect(
    within(dialog).queryByRole('region', { name: 'Price list by parameters' })
  ).not.toBeInTheDocument()
  expect(
    within(dialog).queryByText(snapshot.models[0].description)
  ).not.toBeInTheDocument()
})
