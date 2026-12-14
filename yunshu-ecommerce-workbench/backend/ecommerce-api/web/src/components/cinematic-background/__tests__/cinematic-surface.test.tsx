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
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { initializeFrontendCache } from '@/lib/frontend-cache'

import { AMBIENT_PAUSED_KEY } from '../ambient-motion-context'
import { AmbientMotionToggle } from '../ambient-motion-toggle'
import { CinematicSurface } from '../cinematic-surface'

const preference = vi.hoisted(() => ({ reduced: false }))
vi.mock('@/hooks/use-media-query', () => ({
  useMediaQuery: () => preference.reduced,
}))

beforeEach(() => {
  preference.reduced = false
  localStorage.clear()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  })
})
afterEach(() => {
  Reflect.deleteProperty(document, 'visibilityState')
  Reflect.deleteProperty(document, 'fullscreenElement')
})

it('keeps native channel controls usable above one inert underlay and persists pause across remount', async () => {
  const user = userEvent.setup()
  const openChannel = vi.fn()
  const { container } = render(
    <CinematicSurface>
      <AmbientMotionToggle />
      <a href='/channels'>Channels</a>
      <button type='button' onClick={openChannel}>
        Add channel
      </button>
    </CinematicSurface>
  )
  expect(screen.getByRole('link', { name: 'Channels' })).toHaveAttribute(
    'href',
    '/channels'
  )
  await user.click(screen.getByRole('button', { name: 'Add channel' }))
  expect(openChannel).toHaveBeenCalledOnce()
  const backdrop = container.querySelector('[data-slot="ambient-backdrop"]')
  expect(
    container.querySelectorAll('[data-slot="ambient-backdrop"]')
  ).toHaveLength(1)
  expect(backdrop?.querySelectorAll('canvas').length ?? 0).toBeLessThanOrEqual(
    1
  )
  expect(backdrop).toHaveAttribute('aria-hidden', 'true')
  expect(backdrop).toHaveAttribute('inert')
  expect(backdrop).toHaveAttribute('data-motion', 'running')
  screen.getByRole('button', { name: 'Pause background animation' }).focus()
  await user.keyboard('{Enter}')
  expect(backdrop).toHaveAttribute('data-motion', 'paused')
  expect(localStorage.getItem(AMBIENT_PAUSED_KEY)).toBe('true')
  expect(
    screen.getByRole('button', { name: 'Resume background animation' })
  ).toHaveAttribute('aria-pressed', 'true')
})

it('keeps a saved pause through frontend cache initialization and an auth-to-console remount', () => {
  localStorage.setItem(AMBIENT_PAUSED_KEY, 'true')
  initializeFrontendCache()
  const first = render(
    <CinematicSurface>
      <AmbientMotionToggle />
    </CinematicSurface>
  )
  expect(
    screen.getByRole('button', { name: 'Resume background animation' })
  ).toHaveAttribute('aria-pressed', 'true')
  first.unmount()
  render(
    <CinematicSurface>
      <AmbientMotionToggle />
    </CinematicSurface>
  )
  expect(
    screen.getByRole('button', { name: 'Resume background animation' })
  ).toHaveAttribute('aria-pressed', 'true')
})

it('respects system reduced motion without overwriting the manual playback preference', () => {
  preference.reduced = true
  const { container } = render(
    <CinematicSurface>
      <AmbientMotionToggle />
    </CinematicSurface>
  )
  expect(
    screen.getByRole('button', {
      name: 'Background animation follows reduced motion preference',
    })
  ).toBeDisabled()
  expect(
    container.querySelector('[data-slot="ambient-backdrop"]')
  ).toHaveAttribute('data-motion', 'paused')
  expect(localStorage.getItem(AMBIENT_PAUSED_KEY)).toBeNull()
})

it('moves the single underlay into the fullscreen target while preserving shared pause control', async () => {
  const user = userEvent.setup()
  const { container } = render(
    <CinematicSurface>
      <section aria-label='Operational screen'>
        <AmbientMotionToggle />
      </section>
    </CinematicSurface>
  )
  const target = screen.getByRole('region', { name: 'Operational screen' })
  Object.defineProperty(document, 'fullscreenElement', {
    configurable: true,
    value: target,
  })
  act(() => document.dispatchEvent(new Event('fullscreenchange')))
  expect(
    target.querySelector('[data-slot="ambient-backdrop"]')
  ).toBeInTheDocument()
  expect(
    container.querySelectorAll('[data-slot="ambient-backdrop"]')
  ).toHaveLength(1)
  await user.click(
    within(target).getByRole('button', { name: 'Pause background animation' })
  )
  expect(
    target.querySelector('[data-slot="ambient-backdrop"]')
  ).toHaveAttribute('data-motion', 'paused')
})
