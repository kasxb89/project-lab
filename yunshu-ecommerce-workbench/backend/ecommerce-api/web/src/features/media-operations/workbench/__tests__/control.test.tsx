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
import { AxiosError, AxiosHeaders } from 'axios'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import zh from '@/i18n/locales/zh.json'
import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import { currentWorkbenchScope } from '../api'
import { WorkbenchConcurrencyPanel } from '../concurrency-panel'
import type { WorkbenchConcurrency, WorkbenchTask } from '../schema'
import { WorkbenchTasksPanel } from '../tasks-panel'

const i18n = createInstance()
const clients: QueryClient[] = []
const id = '10000000-0000-4000-8000-000000000001'
const task: WorkbenchTask = {
  id,
  ownerId: 'workspace-owner',
  collection: 'creativeJobs',
  tool: 'video',
  status: 'running',
  progress: 38,
  stage: '执行中',
  modelId: 'happywan',
  mode: 'live',
  createdAt: '2026-12-10T00:00:00.000Z',
  updatedAt: '2026-12-10T00:00:00.000Z',
  outputCount: 0,
}
const limits = {
  schema: 1 as const,
  revision: 'a'.repeat(64),
  tasks: 2,
  generation: 2,
  localMedia: 1,
}
const initial: WorkbenchConcurrency = {
  desired: limits,
  connected: true,
  pending: false,
  runtime: {
    schema: 1,
    source: 'yunshu-workbench',
    applied: limits,
    channelRevision: 'c'.repeat(64),
    channelUpdatePending: false,
    queue: { concurrency: 2, active: 1, queued: 3 },
    generation: {
      maximum: 2,
      active: 1,
      queued: 0,
      unresolved: 1,
      creationPaused: false,
    },
    localMedia: { maximum: 1, active: 0, queued: 0 },
  },
}
const envelope = (data: unknown) => ({ data: { success: true, data } })
function renderPanel(kind: 'tasks' | 'limits', active = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  clients.push(client)
  const scope = currentWorkbenchScope()
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        {kind === 'tasks' ? (
          <WorkbenchTasksPanel active={active} scope={scope} />
        ) : (
          <WorkbenchConcurrencyPanel active={active} scope={scope} />
        )}
      </QueryClientProvider>
    </I18nextProvider>
  )
}
beforeEach(async () => {
  await i18n.init({
    lng: 'en',
    fallbackLng: 'en',
    keySeparator: false,
    nsSeparator: false,
    resources: { en, zhCN: zh },
  })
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

it('an inactive workbench panel does not load the private admin inventory', () => {
  const get = vi.spyOn(api, 'get')
  renderPanel('tasks', false)
  expect(get).not.toHaveBeenCalled()
})

it('an empty successful inventory shows an explicit empty state without task actions', async () => {
  vi.spyOn(api, 'get').mockResolvedValue(
    envelope({
      schema: 1,
      source: 'yunshu-workbench',
      page: 1,
      pageSize: 20,
      total: 0,
      items: [],
    })
  )
  renderPanel('tasks')
  expect(await screen.findByText('No workbench tasks')).toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: /Cancel workbench task/ })
  ).not.toBeInTheDocument()
})

it('inventory pagination requests the next server page without changing task ownership', async () => {
  const get = vi.spyOn(api, 'get').mockResolvedValue(
    envelope({
      schema: 1,
      source: 'yunshu-workbench',
      page: 1,
      pageSize: 20,
      total: 21,
      items: [task],
    })
  )
  renderPanel('tasks')
  await screen.findByText('workspace-owner')
  await userEvent.click(screen.getByRole('button', { name: 'Go to next page' }))
  await waitFor(() =>
    expect(get).toHaveBeenLastCalledWith(
      '/api/yunshu-video/workbench/tasks',
      expect.objectContaining({ params: { page: 2, pageSize: 20 } })
    )
  )
})

it('an inventory failure shows retry instead of an empty or static task list', async () => {
  const get = vi
    .spyOn(api, 'get')
    .mockRejectedValue(new Error('Synthetic service unavailable'))
  renderPanel('tasks')
  expect(
    await screen.findByText('Failed to load workbench tasks')
  ).toBeInTheDocument()
  expect(screen.queryByText('No workbench tasks')).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
})

it('root cancellation requires confirmation and sends the exact original task ID once', async () => {
  const get = vi.spyOn(api, 'get').mockResolvedValue(
    envelope({
      schema: 1,
      source: 'yunshu-workbench',
      page: 1,
      pageSize: 20,
      total: 1,
      items: [task],
    })
  )
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValue(envelope({ ...task, status: 'cancelled' }))
  renderPanel('tasks')
  await userEvent.click(
    await screen.findByRole('button', { name: `Cancel workbench task ${id}` })
  )
  expect(post).not.toHaveBeenCalled()
  expect(screen.getByRole('alertdialog')).toHaveTextContent(
    'Submitted provider tasks may continue running and charging.'
  )
  await userEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Cancel task',
    })
  )
  await waitFor(() =>
    expect(post).toHaveBeenCalledExactlyOnceWith(
      `/api/yunshu-video/workbench/tasks/${id}/cancel`,
      {}
    )
  )
  await waitFor(() =>
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  )
  expect(get).toHaveBeenCalledWith(
    '/api/yunshu-video/workbench/tasks',
    expect.objectContaining({ params: { page: 1, pageSize: 20 } })
  )
})

it('an administrator can inspect tasks but cannot cancel or edit concurrency', async () => {
  useAuthStore
    .getState()
    .auth.setUser({ id: 1, username: 'admin', role: ROLE.ADMIN })
  vi.spyOn(api, 'get').mockResolvedValue(
    envelope({
      schema: 1,
      source: 'yunshu-workbench',
      page: 1,
      pageSize: 20,
      total: 1,
      items: [task],
    })
  )
  const view = renderPanel('tasks')
  expect(await screen.findByText('workspace-owner')).toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: `Cancel workbench task ${id}` })
  ).not.toBeInTheDocument()
  view.unmount()
  vi.mocked(api.get).mockResolvedValue(envelope(initial))
  renderPanel('limits')
  expect(
    await screen.findByLabelText('Workbench task concurrency')
  ).toBeDisabled()
  expect(
    screen.queryByRole('button', { name: 'Save workbench concurrency' })
  ).not.toBeInTheDocument()
})

it('invalid limits cannot submit, while a confirmed valid change carries the current CAS revision', async () => {
  vi.spyOn(api, 'get').mockResolvedValue(envelope(initial))
  const changed: WorkbenchConcurrency = {
    ...initial,
    desired: { ...limits, tasks: 3, revision: 'b'.repeat(64) },
    pending: true,
    connected: false,
    runtime: undefined,
  }
  const put = vi.spyOn(api, 'put').mockResolvedValue(envelope(changed))
  renderPanel('limits')
  const input = await screen.findByLabelText('Workbench task concurrency')
  fireEvent.change(input, { target: { value: '17' } })
  await userEvent.click(
    screen.getByRole('button', { name: 'Save workbench concurrency' })
  )
  expect(
    await screen.findByText('Enter a whole number in the allowed range')
  ).toBeInTheDocument()
  expect(put).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: '3' } })
  await userEvent.click(
    screen.getByRole('button', { name: 'Save workbench concurrency' })
  )
  expect(put).not.toHaveBeenCalled()
  await userEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Confirm',
    })
  )
  await waitFor(() =>
    expect(put).toHaveBeenCalledExactlyOnceWith(
      '/api/yunshu-video/workbench/concurrency',
      {
        expectedRevision: limits.revision,
        tasks: 3,
        generation: 2,
        localMedia: 1,
      }
    )
  )
  expect(
    await screen.findByText(
      'The concurrency settings are saved and waiting for the workbench to reconnect.'
    )
  ).toBeInTheDocument()
  expect(screen.getByLabelText('Workbench task concurrency')).toHaveValue('3')
})

it('a stale revision is shown without replaying the update and reload can fetch a fresh version', async () => {
  const get = vi.spyOn(api, 'get').mockResolvedValue(envelope(initial))
  const put = vi.spyOn(api, 'put').mockRejectedValue(
    new AxiosError('conflict', 'ERR_BAD_REQUEST', undefined, undefined, {
      status: 409,
      statusText: 'Conflict',
      headers: {},
      config: { headers: new AxiosHeaders() },
      data: {
        success: false,
        message: 'Configuration changed, reload first',
      },
    })
  )
  renderPanel('limits')
  fireEvent.change(await screen.findByLabelText('Workbench task concurrency'), {
    target: { value: '3' },
  })
  await userEvent.click(
    screen.getByRole('button', { name: 'Save workbench concurrency' })
  )
  await userEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Confirm',
    })
  )
  expect(
    await screen.findByText('Configuration changed, reload first')
  ).toBeInTheDocument()
  expect(put).toHaveBeenCalledTimes(1)
  get.mockResolvedValue(
    envelope({
      ...initial,
      desired: { ...limits, tasks: 4, revision: 'd'.repeat(64) },
    })
  )
  await userEvent.click(
    screen.getByRole('button', { name: 'Reload configuration' })
  )
  await waitFor(() =>
    expect(screen.getByLabelText('Workbench task concurrency')).toHaveValue('4')
  )
})

it('revoking root access after opening confirmation prevents a queued administrative write', async () => {
  vi.spyOn(api, 'get').mockResolvedValue(envelope(initial))
  const put = vi.spyOn(api, 'put')
  renderPanel('limits')
  fireEvent.change(await screen.findByLabelText('Workbench task concurrency'), {
    target: { value: '3' },
  })
  await userEvent.click(
    screen.getByRole('button', { name: 'Save workbench concurrency' })
  )
  act(() =>
    useAuthStore
      .getState()
      .auth.setUser({ id: 1, username: 'admin', role: ROLE.ADMIN })
  )
  await userEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Confirm',
    })
  )
  expect(put).not.toHaveBeenCalled()
})

it('switching the interface language updates workbench labels and form validation', async () => {
  vi.spyOn(api, 'get').mockResolvedValue(envelope(initial))
  renderPanel('limits')
  await screen.findByLabelText('Workbench task concurrency')
  await act(async () => i18n.changeLanguage('zhCN'))
  expect(screen.getByLabelText('任务执行并发')).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('任务执行并发'), {
    target: { value: '0' },
  })
  await userEvent.click(screen.getByRole('button', { name: '保存工作台并发' }))
  expect(await screen.findByText('请输入允许范围内的整数')).toBeInTheDocument()
})
