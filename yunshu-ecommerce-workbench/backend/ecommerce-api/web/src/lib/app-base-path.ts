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
export function normalizeAppBasePath(value: string | undefined): string {
  const path = (value || '').trim().replace(/\/+$/, '')
  if (!path) return ''
  if (
    !/^\/(?:[A-Za-z0-9_~-][A-Za-z0-9._~-]*)(?:\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*$/.test(
      path
    )
  ) {
    throw new Error('VITE_APP_BASE_PATH must be a local URL path')
  }
  return path
}

// Rsbuild defines this value from VITE_APP_BASE_PATH for the browser bundle.
// The same module is also imported by the Node-side build configuration.
declare const __APP_BASE_PATH__: string | undefined
export const APP_BASE_PATH = normalizeAppBasePath(
  typeof __APP_BASE_PATH__ === 'undefined' ? '' : __APP_BASE_PATH__
)

/** Prefix only application-owned root paths; leave remote and blob URLs intact. */
export function appPath(path: string, basePath = APP_BASE_PATH): string {
  if (!basePath || !path.startsWith('/') || path.startsWith('//')) return path
  if (
    path === basePath ||
    path.startsWith(`${basePath}/`) ||
    path.startsWith(`${basePath}?`) ||
    path.startsWith(`${basePath}#`)
  ) {
    return path
  }
  return `${basePath}${path}`
}

export function appSiteUrl(origin: string): string {
  return `${origin.replace(/\/+$/, '')}${APP_BASE_PATH}`
}

export const APP_STORAGE_PREFIX = APP_BASE_PATH
  ? `newapi:${APP_BASE_PATH}:`
  : ''

export function appStorageKey(key: string): string {
  return `${APP_STORAGE_PREFIX}${key}`
}
