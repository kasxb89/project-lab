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
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { canAccessAdminRoute } from '@/lib/admin-permissions'
import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { Route } from '@/routes/_authenticated/artifact-library'
import { useAuthStore } from '@/stores/auth-store'

import { ArtifactLibraryPage } from '..'

const clients: QueryClient[] = []
const artifact = {
  id: 'a'.repeat(64),
  sourceId: 'local',
  ownerId: 'owner-a',
  namespace: 'outputs',
  resourceId: 'shot.png',
  type: 'image',
  mime: 'image/png',
  name: 'Generated shot',
  size: 1048576,
  width: 1024,
  height: 1536,
  status: 'archived',
  createdAt: '2026-10-27T10:20:30Z',
  uploadedAt: '2026-10-27T10:20:35Z',
  refs: { taskId: 'original-task-id' },
}
const signed = () => ({
  url: 'https://oss.example.invalid/generated/shot.png?Signature=temporary',
  expiresAt: new Date(Date.now() + 300000).toISOString(),
})
const list = (items = [artifact], total = items.length) => ({
  items,
  total,
  page: 1,
  pageSize: 20,
  since: '2026-10-27T00:00:00Z',
})

beforeEach(() => {
  useAuthStore
    .getState()
    .auth.setUser({ id: 1, username: 'root', role: ROLE.SUPER_ADMIN })
})
afterEach(() => {
  cleanup()
  clients.splice(0).forEach((client) => client.clear())
  useAuthStore.getState().auth.reset()
  vi.restoreAllMocks()
})
function renderLibrary() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  clients.push(client)
  return render(
    <QueryClientProvider client={client}>
      <ArtifactLibraryPage />
    </QueryClientProvider>
  )
}

it('admin and ordinary users cannot enter the route or request the root library', () => {
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValue({ data: { success: true, data: list() } })
  for (const role of [ROLE.USER, ROLE.ADMIN]) {
    useAuthStore.getState().auth.setUser({ id: 2, username: 'non-root', role })
    expect(() => (Route.options.beforeLoad as () => void)()).toThrow()
    expect(
      canAccessAdminRoute(
        useAuthStore.getState().auth.user,
        '/artifact-library'
      )
    ).toBe(false)
    const view = renderLibrary()
    expect(screen.getByText('Access denied')).toBeVisible()
    view.unmount()
  }
  expect(get).not.toHaveBeenCalled()
})

it('metadata loads without signed media and the shared card/table switch retains task and dimensions', async () => {
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValue({ data: { success: true, data: list() } })
  renderLibrary()
  await screen.findByText('Generated shot')
  expect(screen.getByText('original-task-id')).toBeVisible()
  expect(screen.getByText('1,024 × 1,536')).toBeVisible()
  expect(document.querySelector('img,video,audio,iframe')).toBeNull()
  expect(get).toHaveBeenCalledTimes(1)
  await userEvent.click(screen.getByRole('button', { name: 'Table view' }))
  const table = screen.getByRole('table')
  expect(within(table).getByText('Generated shot')).toBeVisible()
  expect(
    within(table).getByRole('columnheader', { name: 'Dimensions' })
  ).toBeVisible()
  expect(get).toHaveBeenCalledTimes(1)
})

it('a same-account role downgrade removes loaded metadata and cancels a pending download action', async () => {
  let finish: () => void = () => undefined
  vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (path.endsWith('/link')) {
      await new Promise<void>((resolve) => {
        finish = resolve
      })
      return { data: { success: true, data: signed() } }
    }
    return { data: { success: true, data: list() } }
  })
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => undefined)
  renderLibrary()
  await screen.findByText('Generated shot')
  await userEvent.click(screen.getByRole('button', { name: 'Download' }))
  act(() =>
    useAuthStore
      .getState()
      .auth.setUser({ id: 1, username: 'root', role: ROLE.ADMIN })
  )
  expect(screen.getByText('Access denied')).toBeVisible()
  expect(screen.queryByText('Generated shot')).not.toBeInTheDocument()
  await act(async () => {
    finish()
  })
  expect(click).not.toHaveBeenCalled()
})

it('type status search and pagination are sent to the index only after applying filters', async () => {
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValue({ data: { success: true, data: list([artifact], 41) } })
  renderLibrary()
  await screen.findByText('Generated shot')
  await userEvent.selectOptions(
    screen.getByRole('combobox', { name: 'Type' }),
    'video'
  )
  await userEvent.selectOptions(
    screen.getByRole('combobox', { name: 'Status' }),
    'pending'
  )
  await userEvent.type(
    screen.getByRole('textbox', { name: 'Search' }),
    ' scene '
  )
  expect(get).toHaveBeenCalledTimes(1)
  await userEvent.click(screen.getByRole('button', { name: 'Apply' }))
  await waitFor(() =>
    expect(get).toHaveBeenLastCalledWith(
      '/api/yunshu-video/artifacts',
      expect.objectContaining({
        params: expect.objectContaining({
          type: 'video',
          status: 'pending',
          search: 'scene',
          page: 1,
        }),
      })
    )
  )
  await userEvent.click(screen.getByRole('button', { name: 'Go to next page' }))
  await waitFor(() =>
    expect(get).toHaveBeenLastCalledWith(
      '/api/yunshu-video/artifacts',
      expect.objectContaining({ params: expect.objectContaining({ page: 2 }) })
    )
  )
  await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
  expect(
    get.mock.calls.filter(([path]) => path === '/api/yunshu-video/artifacts')
      .length
  ).toBe(4)
})

it('preview requests a temporary link on click and Escape removes the media', async () => {
  const get = vi.spyOn(api, 'get').mockImplementation(async (path) => ({
    data: { success: true, data: path.endsWith('/link') ? signed() : list() },
  }))
  renderLibrary()
  await screen.findByText('Generated shot')
  await userEvent.click(screen.getByRole('button', { name: 'Preview' }))
  const dialog = await screen.findByRole('dialog', { name: 'Artifact preview' })
  const image = await within(dialog).findByRole('img', {
    name: 'Generated shot',
  })
  expect(image).toHaveAttribute('src', signed().url)
  expect(get).toHaveBeenLastCalledWith(
    `/api/yunshu-video/artifacts/${artifact.id}/link`,
    expect.objectContaining({ params: { download: '0', method: 'GET' } })
  )
  await userEvent.keyboard('{Escape}')
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  )
  expect(document.querySelector('img')).toBeNull()
})

it('download obtains a new attachment link and pending artifacts keep actions disabled', async () => {
  const get = vi.spyOn(api, 'get').mockImplementation(async (path) => ({
    data: { success: true, data: path.endsWith('/link') ? signed() : list() },
  }))
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => undefined)
  renderLibrary()
  await screen.findByText('Generated shot')
  await userEvent.click(screen.getByRole('button', { name: 'Download' }))
  await waitFor(() => expect(click).toHaveBeenCalledTimes(1))
  expect(get).toHaveBeenLastCalledWith(
    `/api/yunshu-video/artifacts/${artifact.id}/link`,
    expect.objectContaining({ params: { download: '1', method: 'GET' } })
  )
  cleanup()
  get.mockResolvedValue({
    data: {
      success: true,
      data: list([{ ...artifact, id: 'b'.repeat(64), status: 'pending' }]),
    },
  })
  renderLibrary()
  await screen.findByText('Generated shot')
  expect(screen.getByRole('button', { name: 'Preview' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Download' })).toBeDisabled()
})

it('empty and failed lists explain retention and offer a successful retry', async () => {
  const get = vi
    .spyOn(api, 'get')
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValue({ data: { success: true, data: list([]) } })
  renderLibrary()
  await screen.findByText('Artifact library is unavailable')
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('No artifacts yet')).toBeVisible()
  expect(
    screen.getByText(
      'Future generated images, videos and audio will appear here automatically. Local processing files are retained.'
    )
  ).toBeVisible()
  expect(get).toHaveBeenCalledTimes(2)
})

it('invalid signed URLs show a preview error without rendering arbitrary HTML or remote media', async () => {
  vi.spyOn(api, 'get').mockImplementation(async (path) => ({
    data: {
      success: true,
      data: path.endsWith('/link')
        ? { ...signed(), url: 'https://evil.test/private.html' }
        : list([{ ...artifact, name: '<img src=x onerror=alert(1)>' }]),
    },
  }))
  renderLibrary()
  await screen.findByText('<img src=x onerror=alert(1)>')
  await userEvent.click(screen.getByRole('button', { name: 'Preview' }))
  expect(
    await screen.findByText('Failed to load artifact preview')
  ).toBeVisible()
  expect(document.querySelector('iframe,img,video,audio')).toBeNull()
  fireEvent.keyDown(document, { key: 'Escape' })
})

it.each([
  ['video', 'video/mp4'],
  ['audio', 'audio/mpeg'],
])(
  'clicking an archived %s opens a native controlled preview',
  async (type, mime) => {
    vi.spyOn(api, 'get').mockImplementation(async (path) => ({
      data: {
        success: true,
        data: path.endsWith('/link')
          ? signed()
          : list([{ ...artifact, type, mime }]),
      },
    }))
    renderLibrary()
    await screen.findByText('Generated shot')
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Artifact preview',
    })
    const media = await within(dialog).findByLabelText('Generated shot')
    expect(media.tagName.toLowerCase()).toBe(type)
    expect(media).toHaveAttribute('controls')
    expect(media).toHaveAttribute('preload', 'metadata')
    expect(media).toHaveAttribute('src', signed().url)
  }
)
