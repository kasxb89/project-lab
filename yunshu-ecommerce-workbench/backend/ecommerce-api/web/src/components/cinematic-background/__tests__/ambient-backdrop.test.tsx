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
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

import { ThemeProvider, useTheme } from '@/context/theme-provider'

import { AmbientBackdrop } from '../ambient-backdrop'

let visible = true
let reduced = false
let notifyReduced: () => void

beforeEach(() => {
  visible = true
  reduced = false
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const listeners = new Set<() => void>()
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() =>
    visible ? 'visible' : 'hidden'
  )
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query) =>
      ({
        media: query,
        get matches() {
          return query === '(prefers-reduced-motion: reduce)' && reduced
        },
        addEventListener: (_type: string, listener: () => void) =>
          listeners.add(listener),
        removeEventListener: (_type: string, listener: () => void) =>
          listeners.delete(listener),
      }) as unknown as MediaQueryList
  )
  notifyReduced = () => listeners.forEach((listener) => listener())
})

it('renders an inert decorative layer without exposing controls or meaningful content', () => {
  const { container } = render(<AmbientBackdrop running />)
  const backdrop = container.querySelector('[data-slot="ambient-backdrop"]')
  expect(backdrop).toHaveAttribute('aria-hidden', 'true')
  expect(backdrop).toHaveAttribute('inert')
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
  expect(screen.queryByRole('img')).not.toBeInTheDocument()
  expect(container.querySelector('canvas')).toHaveAttribute(
    'aria-hidden',
    'true'
  )
})

it('pauses and resumes the same scene when the global playback control changes', () => {
  const { container, rerender } = render(<AmbientBackdrop running />)
  const backdrop = container.querySelector('[data-slot="ambient-backdrop"]')
  expect(backdrop).toHaveAttribute('data-motion', 'running')
  rerender(<AmbientBackdrop running={false} />)
  expect(backdrop).toHaveAttribute('data-motion', 'paused')
  rerender(<AmbientBackdrop running />)
  expect(container.querySelector('[data-slot="ambient-backdrop"]')).toBe(
    backdrop
  )
  expect(backdrop).toHaveAttribute('data-motion', 'running')
})

it('pauses hidden pages and resumes visible pages without remounting artwork', () => {
  const { container } = render(<AmbientBackdrop running />)
  const backdrop = container.querySelector('[data-slot="ambient-backdrop"]')
  act(() => {
    visible = false
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(backdrop).toHaveAttribute('data-motion', 'paused')
  act(() => {
    visible = true
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(backdrop).toHaveAttribute('data-motion', 'running')
  expect(container.querySelector('[data-slot="ambient-backdrop"]')).toBe(
    backdrop
  )
})

it('keeps reduced-motion users on a static frame even when global playback is enabled', () => {
  const { container } = render(<AmbientBackdrop running />)
  const backdrop = container.querySelector('[data-slot="ambient-backdrop"]')
  act(() => {
    reduced = true
    notifyReduced()
  })
  expect(backdrop).toHaveAttribute('data-motion', 'paused')
  act(() => {
    reduced = false
    notifyReduced()
  })
  expect(backdrop).toHaveAttribute('data-motion', 'running')
})

it('retains a deliberate pause when a hidden tab becomes visible again', () => {
  const { container } = render(<AmbientBackdrop running={false} />)
  act(() => {
    visible = false
    document.dispatchEvent(new Event('visibilitychange'))
    visible = true
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(
    container.querySelector('[data-slot="ambient-backdrop"]')
  ).toHaveAttribute('data-motion', 'paused')
})

function ThemePreview() {
  const theme = useTheme()
  return (
    <>
      <button type='button' onClick={() => theme.setTheme('dark')}>
        Dark
      </button>
      <button type='button' onClick={() => theme.setTheme('light')}>
        Light
      </button>
      <AmbientBackdrop running />
    </>
  )
}

it('allocates a dark canvas only in dark mode and removes it when returning to light', () => {
  const storageKey = 'ambient-backdrop-theme-test'
  const previousClass = document.documentElement.className
  localStorage.removeItem(storageKey)
  const { container, unmount } = render(
    <ThemeProvider defaultTheme='light' storageKey={storageKey}>
      <ThemePreview />
    </ThemeProvider>
  )
  try {
    expect(container.querySelector('canvas')).not.toBeInTheDocument()
    expect(HTMLCanvasElement.prototype.getContext).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Dark' }))
    const canvas = container.querySelector('canvas')
    expect(canvas).toBeInTheDocument()
    expect(HTMLCanvasElement.prototype.getContext).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Light' }))
    expect(canvas).not.toBeInTheDocument()
    expect(container.querySelector('canvas')).not.toBeInTheDocument()
    expect(HTMLCanvasElement.prototype.getContext).toHaveBeenCalledTimes(1)
  } finally {
    unmount()
    localStorage.removeItem(storageKey)
    document.documentElement.className = previousClass
  }
})
