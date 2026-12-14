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
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AxiosError } from 'axios'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import { WorkbenchPricing } from '..'
import { YunshuCatalog } from '../..'
import { retailEndpoint } from '../api'
import {
  retailBookSchema,
  retailPriceSchema,
  retailEntrySchema,
} from '../types'

const seed = JSON.parse(
  readFileSync(
    resolve(process.cwd(), '../model/workbench_retail_seed.json'),
    'utf8'
  )
)
const book = retailBookSchema.parse({
  ...seed,
  entries: seed.entries.filter((entry: { id: string }) =>
    entry.id.startsWith('native:')
  ),
  revision: 'a'.repeat(64),
})
const clients: QueryClient[] = []
const image = retailEntrySchema.parse(
  book.entries.find((entry) => entry.kind === 'image')
)
const nativeVideo = retailEntrySchema.parse(
  book.entries.find((entry) => entry.unit === 'second')
)
const fixedVideo = retailEntrySchema.parse(
  seed.entries.find((entry: { unit: string }) => entry.unit === 'task')
)

beforeEach(() => {
  useAuthStore
    .getState()
    .auth.setUser({ id: 7, username: 'pricing-root', role: ROLE.SUPER_ADMIN })
})
afterEach(() => {
  cleanup()
  clients.splice(0).forEach((client) => client.clear())
  useAuthStore.getState().auth.reset()
  vi.restoreAllMocks()
})
function renderPrices(
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  catalog = false
) {
  clients.push(client)
  render(
    <QueryClientProvider client={client}>
      {catalog ? <YunshuCatalog /> : <WorkbenchPricing />}
    </QueryClientProvider>
  )
  return client
}
function respond() {
  return vi
    .spyOn(api, 'get')
    .mockResolvedValue({ data: { success: true, data: book } })
}
async function editImage(price: string) {
  await userEvent.type(
    await screen.findByRole('textbox', {
      name: 'Search workbench models and specifications',
    }),
    image.modelId
  )
  await userEvent.click(
    screen.getAllByRole('button', { name: /Edit sale price:/ })[0]
  )
  const input = screen.getByRole('textbox', { name: /Sale price \(CNY\)/ })
  await userEvent.clear(input)
  await userEvent.type(input, price)
  return input
}
it('shows only available API specifications, distinguishes image/second/fixed-video units and filters resolutions', async () => {
  expect(book.entries).toHaveLength(10)
  vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: { ...book, entries: [...book.entries, fixedVideo] },
    },
  })
  renderPrices()
  expect(await screen.findByText('aaaaaaaaaaaa')).toBeVisible()
  expect(screen.getAllByText('CNY / output second').length).toBeGreaterThan(0)
  const search = screen.getByRole('textbox', {
    name: 'Search workbench models and specifications',
  })
  await userEvent.type(search, fixedVideo.modelId)
  expect(
    screen.getAllByText('CNY / video (fixed specification)').length
  ).toBeGreaterThan(0)
  await userEvent.clear(search)
  await userEvent.type(search, image.modelId)
  expect(screen.getAllByText('CNY / image').length).toBeGreaterThan(0)
  await userEvent.selectOptions(
    screen.getByRole('combobox', { name: 'Resolution' }),
    '1080p'
  )
  expect(screen.getByText('No matching sale prices')).toBeVisible()
})
it('saves only the 9 available ids with only price fields and adopts the returned effective version without native pricing requests', async () => {
  const get = respond()
  const next = {
    ...book,
    revision: 'b'.repeat(64),
    entries: book.entries.map((entry) =>
      entry.id === image.id ? { ...entry, priceCny: '0.3' } : entry
    ),
  }
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true, data: next } })
  renderPrices()
  await editImage('0.3')
  await userEvent.click(screen.getByRole('button', { name: 'Save sale price' }))
  expect(await screen.findByText('bbbbbbbbbbbb')).toBeVisible()
  expect(put).toHaveBeenCalledWith(retailEndpoint, {
    expectedRevision: book.revision,
    entries: book.entries.map((entry) => ({
      id: entry.id,
      priceCny: entry.id === image.id ? '0.3' : entry.priceCny,
    })),
  })
  expect(get.mock.calls.every(([path]) => path === retailEndpoint)).toBe(true)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})
it('keeps a conflicting draft visible and reloads current prices only on explicit recovery', async () => {
  const get = respond()
  const failure = new AxiosError('conflict')
  failure.response = {
    status: 409,
    data: { success: false, code: 'SALE_PRICE_CHANGED' },
  } as never
  vi.spyOn(api, 'put').mockRejectedValue(failure)
  renderPrices()
  await editImage('0.34567')
  await userEvent.click(screen.getByRole('button', { name: 'Save sale price' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'SALE_PRICE_CHANGED'
  )
  expect(
    screen.getByRole('textbox', { name: /Sale price \(CNY\)/ })
  ).toHaveValue('0.34567')
  get.mockResolvedValue({
    data: { success: true, data: { ...book, revision: 'c'.repeat(64) } },
  })
  await userEvent.click(
    screen.getByRole('button', { name: 'Reload current prices' })
  )
  expect(await screen.findByText('cccccccccccc')).toBeVisible()
})
it('shows save failure while retaining the draft and confirmed price version', async () => {
  respond()
  vi.spyOn(api, 'put').mockRejectedValue(new Error('network unavailable'))
  renderPrices()
  await editImage('0.4')
  await userEvent.click(screen.getByRole('button', { name: 'Save sale price' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'SALE_PRICE_UNAVAILABLE'
  )
  expect(
    screen.getByRole('textbox', { name: /Sale price \(CNY\)/ })
  ).toHaveValue('0.4')
  expect(screen.getAllByText('aaaaaaaaaaaa').length).toBeGreaterThan(0)
})
it('blocks zero, exponent syntax, excessive precision and over-bound prices, allowing the exact upper boundary', () => {
  for (const value of [
    '0',
    '-1',
    'NaN',
    'Infinity',
    '1e2',
    '1.000001',
    '21474.83648',
  ]) {
    expect(retailPriceSchema.safeParse(value).success).toBe(false)
  }
  for (const value of ['0.00001', '0.2', '21474.83647']) {
    expect(retailPriceSchema.safeParse(value).success).toBe(true)
  }
})
it('prevents invalid prices from reaching the mutation and marks the input invalid', async () => {
  respond()
  const put = vi.spyOn(api, 'put')
  renderPrices()
  const input = await editImage('0')
  await userEvent.click(screen.getByRole('button', { name: 'Save sale price' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Enter a price greater than zero'
  )
  expect(input).toHaveAttribute('aria-invalid', 'true')
  expect(put).not.toHaveBeenCalled()
})
it('allows administrators to read prices without write controls', async () => {
  useAuthStore
    .getState()
    .auth.setUser({ id: 7, username: 'pricing-admin', role: ROLE.ADMIN })
  respond()
  renderPrices()
  expect(await screen.findByText('aaaaaaaaaaaa')).toBeVisible()
  expect(
    screen.queryByRole('button', { name: /Edit sale price/ })
  ).not.toBeInTheDocument()
})
it('does not request or reveal prices to a non-administrator', () => {
  useAuthStore
    .getState()
    .auth.setUser({ id: 7, username: 'ordinary-user', role: ROLE.USER })
  const get = respond()
  renderPrices()
  expect(get).not.toHaveBeenCalled()
  expect(
    screen.queryByRole('region', { name: 'Workbench sale prices' })
  ).not.toBeInTheDocument()
})
it('fails closed on a fresh read error even when a previous current-price book is cached', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(['workbench-retail-prices', 7, ROLE.SUPER_ADMIN], book)
  vi.spyOn(api, 'get').mockRejectedValue(new Error('offline'))
  renderPrices(client)
  expect(
    await screen.findByText('Failed to load workbench sale prices')
  ).toBeVisible()
  expect(screen.queryByText('aaaaaaaaaaaa')).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: /Edit sale price/ })
  ).not.toBeInTheDocument()
})
it('keeps live prices available when the independent source catalog fails and starts the source section collapsed', async () => {
  vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (path === retailEndpoint) return { data: { success: true, data: book } }
    throw new Error('source unavailable')
  })
  renderPrices(undefined, true)
  expect(await screen.findByText('aaaaaaaaaaaa')).toBeVisible()
  const source = screen.getByRole('button', {
    name: 'Source catalog (read only)',
  })
  expect(source).toHaveAttribute('aria-expanded', 'false')
  await userEvent.click(source)
  expect(
    await screen.findByText('Failed to load Web model catalog')
  ).toBeVisible()
  expect(
    within(
      screen.getByRole('region', { name: 'Workbench sale prices' })
    ).getByText('aaaaaaaaaaaa')
  ).toBeVisible()
})
it('keeps video model identity and all readonly parameters visible while editing', async () => {
  respond()
  renderPrices()
  await screen.findByText('aaaaaaaaaaaa')
  await userEvent.click(
    screen.getByRole('button', {
      name: `Edit sale price: ${nativeVideo.modelName} ${nativeVideo.resolution}`,
    })
  )
  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByText(nativeVideo.modelId)).toBeVisible()
  expect(
    within(dialog).getByText(`resolution: ${nativeVideo.resolution}`)
  ).toBeVisible()
  expect(within(dialog).getAllByRole('textbox')).toHaveLength(1)
})

it('uses a flowing compact list with the price and edit control in each row on narrow screens', async () => {
  respond()
  renderPrices()
  const list = await screen.findByRole('list', {
    name: 'Workbench sale prices',
  })
  const first = within(list).getAllByRole('listitem')[0]
  expect(
    within(first).getByRole('button', { name: /Edit sale price:/ })
  ).toBeVisible()
  expect(within(first).getByText('CNY / output second')).toBeVisible()
  expect(
    screen.getByRole('heading', { name: 'Workbench sale prices' })
  ).toBeVisible()
  await userEvent.click(
    within(first).getByRole('button', { name: /Edit sale price:/ })
  )
  expect(
    await screen.findByRole('dialog', { name: 'Edit workbench sale price' })
  ).toBeVisible()
})

it('shows no quotations or edit controls when the current server availability list is empty', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: { ...book, entries: [] } },
  })
  renderPrices()
  expect(await screen.findByText('No matching sale prices')).toBeVisible()
  expect(
    screen.queryByRole('button', { name: /Edit sale price:/ })
  ).not.toBeInTheDocument()
  expect(screen.queryByText(/HappyWan/)).not.toBeInTheDocument()
})
it('uses a four-column fixed-layout table on wide screens without a nested full-height data page', async () => {
  const original = window.matchMedia
  vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
    query === '(min-width: 1024px)'
      ? { ...original(query), matches: true }
      : original(query)
  )
  respond()
  renderPrices()
  const table = await screen.findByRole('table')
  expect(within(table).getAllByRole('columnheader')).toHaveLength(4)
  expect(table).toHaveClass('table-fixed')
  const buttons = within(table).getAllByRole('button', {
    name: /Edit sale price:/,
  })
  expect(buttons).toHaveLength(10)
  await userEvent.click(buttons[0])
  expect(
    await screen.findByRole('dialog', { name: 'Edit workbench sale price' })
  ).toBeVisible()
})
