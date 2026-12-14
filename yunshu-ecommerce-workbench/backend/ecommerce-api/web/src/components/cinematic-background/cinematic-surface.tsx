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
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'

import { useMediaQuery } from '@/hooks/use-media-query'
import { cn } from '@/lib/utils'

import { AmbientBackdrop } from './ambient-backdrop'
import {
  AMBIENT_PAUSED_KEY,
  AmbientMotionContext,
} from './ambient-motion-context'

import '@/styles/cinematic-background.css'

// One full-viewport underlay persists while the native route content changes.
export function CinematicSurface(props: {
  children: React.ReactNode
  className?: string
}) {
  const [paused, setPaused] = useState(() => {
    try {
      return window.localStorage.getItem(AMBIENT_PAUSED_KEY) === 'true'
    } catch {
      return false
    }
  })
  const [fullscreen, setFullscreen] = useState<Element | null>(null)
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const toggle = useCallback(() => {
    const next = !paused
    setPaused(next)
    try {
      window.localStorage.setItem(AMBIENT_PAUSED_KEY, String(next))
    } catch {
      /* Playback remains usable when storage is unavailable. */
    }
  }, [paused])
  useEffect(() => {
    const syncFullscreen = () => setFullscreen(document.fullscreenElement)
    const syncPreference = (event: StorageEvent) => {
      if (event.key === AMBIENT_PAUSED_KEY) setPaused(event.newValue === 'true')
    }
    syncFullscreen()
    document.addEventListener('fullscreenchange', syncFullscreen)
    window.addEventListener('storage', syncPreference)
    return () => {
      document.removeEventListener('fullscreenchange', syncFullscreen)
      window.removeEventListener('storage', syncPreference)
    }
  }, [])
  const motion = useMemo(
    () => ({ paused, reducedMotion, toggle }),
    [paused, reducedMotion, toggle]
  )
  const backdrop = <AmbientBackdrop running={!paused && !reducedMotion} />

  return (
    <AmbientMotionContext value={motion}>
      <div className={cn('cinematic-surface', props.className)}>
        {fullscreen ? createPortal(backdrop, fullscreen) : backdrop}
        <div className='cinematic-surface-content'>{props.children}</div>
      </div>
    </AmbientMotionContext>
  )
}
