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
} from '@tanstack/react-router'
import axios, { type InternalAxiosRequestConfig } from 'axios'
import { afterEach, expect, test, vi } from 'vitest'

import { appPath, normalizeAppBasePath } from './app-base-path'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
  window.localStorage.clear()
})

test('empty base preserves root deployment and configured paths reject foreign origins and traversal', () => {
  expect(normalizeAppBasePath(undefined)).toBe('')
  expect(normalizeAppBasePath('/')).toBe('')
  expect(normalizeAppBasePath(' /ecommerce-admin/ ')).toBe('/ecommerce-admin')
  for (const value of [
    'https://foreign.example',
    '//foreign.example',
    '/admin?secret=1',
    '/admin#x',
    '/../other',
    '/safe/%2e%2e',
    '/safe\\other',
  ]) {
    expect(() => normalizeAppBasePath(value)).toThrow()
  }
  expect(appPath('/api/status', '')).toBe('/api/status')
  expect(appPath('/api/status?x=1', '/ecommerce-admin')).toBe(
    '/ecommerce-admin/api/status?x=1'
  )
  expect(appPath('/ecommerce-admin/api/status', '/ecommerce-admin')).toBe(
    '/ecommerce-admin/api/status'
  )
  for (const url of [
    'https://vendor.example/image.png',
    '//cdn.example/image.png',
    'blob:local-image',
    'data:image/png;base64,AA==',
    '#local',
    'relative',
  ]) {
    expect(appPath(url, '/ecommerce-admin')).toBe(url)
  }
})

test('router keeps internal route guards and navigation while browser URLs stay under the deployment prefix', async () => {
  const root = createRootRoute()
  const dashboard = createRoute({
    getParentRoute: () => root,
    path: '/dashboard',
  })
  const channels = createRoute({
    getParentRoute: () => root,
    path: '/channels',
  })
  const history = createMemoryHistory({
    initialEntries: ['/ecommerce-admin/dashboard'],
  })
  const router = createRouter({
    routeTree: root.addChildren([dashboard, channels]),
    basepath: '/ecommerce-admin',
    history,
  })
  await router.load()
  expect(router.state.location.pathname).toBe('/dashboard')
  await router.navigate({ to: '/channels' })
  expect(history.location.pathname).toBe('/ecommerce-admin/channels')
  expect(router.state.location.pathname).toBe('/channels')
  await router.navigate({ href: '/ecommerce-admin/dashboard?view=grid' })
  expect(history.location.href).toBe('/ecommerce-admin/dashboard?view=grid')
})

test('authenticated API and refresh transports use the same prefix without changing credentials or HTTP-only refresh semantics', async () => {
  vi.stubGlobal('__APP_BASE_PATH__', '/ecommerce-admin')
  vi.resetModules()
  const captured: InternalAxiosRequestConfig[] = []
  const originalAdapter = axios.defaults.adapter
  axios.defaults.adapter = async (config) => {
    captured.push(config)
    return {
      status: 401,
      statusText: 'Unauthorized',
      data: {},
      headers: {},
      config,
    }
  }
  try {
    const { api } = await import('./http-client')
    expect(api.getUri({ url: '/api/status' })).toBe(
      '/ecommerce-admin/api/status'
    )
    const { refreshAuthentication } = await import('./auth-session')
    await refreshAuthentication()
    expect(captured).toHaveLength(1)
    expect(captured[0].url).toBe('/api/user/auth/refresh')
    expect(captured[0].baseURL).toBe('/ecommerce-admin')
    expect(captured[0].withCredentials).toBe(true)
  } finally {
    axios.defaults.adapter = originalAdapter
  }
})

test('OAuth callbacks, branding and cache namespaces stay in the admin app without deleting another same-origin app cache', async () => {
  vi.stubGlobal('__APP_BASE_PATH__', '/ecommerce-admin')
  vi.resetModules()
  const { APP_BASE_PATH, appStorageKey } = await import('./app-base-path')
  expect(APP_BASE_PATH).toBe('/ecommerce-admin')
  const { buildDiscordOAuthUrl, buildOIDCOAuthUrl } = await import('./oauth')
  expect(
    new URL(buildDiscordOAuthUrl('client', 'state')).searchParams.get(
      'redirect_uri'
    )
  ).toBe(`${window.location.origin}/ecommerce-admin/oauth/discord`)
  expect(
    new URL(
      buildOIDCOAuthUrl('https://identity.example/authorize', 'client', 'state')
    ).searchParams.get('redirect_uri')
  ).toBe(`${window.location.origin}/ecommerce-admin/oauth/oidc`)
  const { DEFAULT_LOGO } = await import('./constants')
  expect(DEFAULT_LOGO).toBe('/ecommerce-admin/yunshu-brand.svg')
  window.localStorage.setItem('other-business-wallet', 'preserved')
  window.localStorage.setItem('status', 'original-admin-status')
  window.localStorage.setItem(appStorageKey('stale-cache'), 'remove')
  const { initializeFrontendCache } = await import('./frontend-cache')
  initializeFrontendCache()
  expect(window.localStorage.getItem('other-business-wallet')).toBe('preserved')
  expect(window.localStorage.getItem('status')).toBe('original-admin-status')
  expect(window.localStorage.getItem(appStorageKey('stale-cache'))).toBeNull()
})
