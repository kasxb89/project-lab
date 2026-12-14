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
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'

import { AuthLayout } from '../auth-layout'
import { UserAuthForm } from '../sign-in/components/user-auth-form'

const mocks = vi.hoisted(() => ({ login: vi.fn(), handleLoginResult: vi.fn() }))
vi.mock('@/features/auth/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/auth/api')>()),
  login: mocks.login,
}))
vi.mock('@/features/auth/hooks/use-auth-redirect', () => ({
  useAuthRedirect: () => ({ handleLoginResult: mocks.handleLoginResult }),
}))
vi.mock('@/hooks/use-system-config', () => ({
  useSystemConfig: () => ({
    systemName: 'Commerce API',
    logo: '/logo.svg',
    loading: false,
  }),
}))
vi.mock('@/hooks/use-status', () => ({
  useStatus: () => ({
    status: { password_login_enabled: true },
    loading: false,
  }),
}))

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  mocks.login.mockReset()
  mocks.handleLoginResult.mockReset().mockResolvedValue(false)
})
afterEach(() => vi.restoreAllMocks())

it('preserves native validation, password visibility and MFA handoff within the paper layout', async () => {
  const user = userEvent.setup()
  const challenge = {
    require_verification: true,
    flow_token: 'test-flow',
    expires_at: 9999999999,
    methods: [{ method: '2fa', available: true }],
  }
  mocks.login.mockResolvedValue({ success: true, data: challenge })
  const root = createRootRoute({ component: Outlet })
  const signIn = createRoute({
    getParentRoute: () => root,
    path: '/sign-in',
    component: () => (
      <AuthLayout>
        <UserAuthForm redirectTo='/channels' />
      </AuthLayout>
    ),
  })
  const forgotPassword = createRoute({
    getParentRoute: () => root,
    path: '/forgot-password',
    component: () => null,
  })
  const home = createRoute({
    getParentRoute: () => root,
    path: '/',
    component: () => null,
  })
  const router = createRouter({
    routeTree: root.addChildren([signIn, forgotPassword, home]),
    history: createMemoryHistory({ initialEntries: ['/sign-in'] }),
  })
  await router.load()
  render(<RouterProvider router={router} />)

  expect(
    await screen.findByRole('heading', { name: 'Commerce API' })
  ).toBeVisible()
  expect(
    screen.getByRole('link', { name: 'Forgot password?' })
  ).toHaveAttribute('href', '/forgot-password')
  await user.click(screen.getByRole('button', { name: 'Sign in' }))
  expect(
    await screen.findByText('Please enter your username or email')
  ).toBeVisible()
  expect(mocks.login).not.toHaveBeenCalled()
  await user.type(
    screen.getByPlaceholderText('Enter your username or email'),
    'ui-test-user'
  )
  const password = screen.getByPlaceholderText('Enter password')
  await user.type(password, 'local-test-password')
  expect(password).toHaveAttribute('type', 'password')
  await user.click(
    screen.getByRole('button', { name: 'Toggle password visibility' })
  )
  expect(password).toHaveAttribute('type', 'text')
  expect(password).toHaveValue('local-test-password')
  await user.click(screen.getByRole('button', { name: 'Sign in' }))
  await waitFor(() =>
    expect(mocks.handleLoginResult).toHaveBeenCalledWith(challenge, '/channels')
  )
  expect(mocks.login).toHaveBeenCalledOnce()
  expect(password).toHaveValue('')
})
