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
import { useId, useSyncExternalStore } from 'react'

import { useTheme } from '@/context/theme-provider'
import { useMediaQuery } from '@/hooks/use-media-query'

import { CosmicSky } from './cosmic-sky'

import '@/styles/ambient-backdrop.css'

// One path per depth plane keeps a dense, stable sky inexpensive to composite.
const starPlanes = [
  { depth: 'far', count: 280, seed: 8461 },
  { depth: 'middle', count: 110, seed: 14983 },
  { depth: 'near', count: 34, seed: 24809 },
].map((plane) => {
  let seed = plane.seed
  const path = Array.from({ length: plane.count }, () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    const x = (seed % 16000) / 10
    seed = (seed * 1664525 + 1013904223) >>> 0
    const y = (seed % 10000) / 10
    return `M${x} ${y}h.01`
  }).join(' ')
  return { depth: plane.depth, path }
})

const beacons = [
  { x: 214, y: 312 },
  { x: 668, y: 114 },
  { x: 1110, y: 698 },
  { x: 1408, y: 206 },
  { x: 522, y: 874 },
]

function subscribeVisibility(onChange: () => void) {
  document.addEventListener('visibilitychange', onChange)
  return () => document.removeEventListener('visibilitychange', onChange)
}

function pageIsVisible() {
  return document.visibilityState === 'visible'
}

function serverIsVisible() {
  return false
}

/** A single inert scene, shared by the persistent application surface. */
export function AmbientBackdrop(props: { running: boolean }) {
  const id = useId()
  const theme = useTheme()
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const visible = useSyncExternalStore(
    subscribeVisibility,
    pageIsVisible,
    serverIsVisible
  )
  const playing = props.running && visible && !reducedMotion

  return (
    <div
      aria-hidden='true'
      inert
      data-slot='ambient-backdrop'
      data-motion={playing ? 'running' : 'paused'}
      className='ambient-backdrop'
    >
      {theme.resolvedTheme === 'dark' && <CosmicSky running={playing} />}
      <div className='ambient-backdrop__fallback'>
        <div className='ambient-backdrop__nebula ambient-backdrop__nebula--distant' />
        <div className='ambient-backdrop__nebula ambient-backdrop__nebula--cloud' />
        {starPlanes.map((plane) => (
          <svg
            key={plane.depth}
            viewBox='0 0 1600 1000'
            preserveAspectRatio='none'
            fill='none'
            focusable='false'
            className={`ambient-backdrop__stars ambient-backdrop__stars--${plane.depth}`}
          >
            <path
              d={plane.path}
              strokeLinecap='round'
              vectorEffect='non-scaling-stroke'
            />
          </svg>
        ))}
        <svg
          viewBox='0 0 1600 1000'
          preserveAspectRatio='xMidYMid slice'
          fill='none'
          focusable='false'
          className='ambient-backdrop__beacons'
        >
          <defs>
            <radialGradient id={`${id}-starlight`}>
              <stop stopColor='#d9e9ff' stopOpacity='.5' />
              <stop offset='.12' stopColor='#aecbf3' stopOpacity='.2' />
              <stop offset='.45' stopColor='#8da8d3' stopOpacity='.055' />
              <stop offset='1' stopColor='#8da8d3' stopOpacity='0' />
            </radialGradient>
          </defs>
          {beacons.map((star) => (
            <g key={star.x} transform={`translate(${star.x} ${star.y})`}>
              <circle r='36' fill={`url(#${id}-starlight)`} />
              <path
                d='M-7 0H7M0-7V7'
                stroke='#d9e9ff'
                strokeOpacity='.38'
                strokeWidth='.65'
              />
              <circle r='1.35' fill='#eef5ff' />
            </g>
          ))}
        </svg>
        <svg
          viewBox='0 0 1600 1000'
          preserveAspectRatio='xMaxYMax slice'
          fill='none'
          focusable='false'
          className='ambient-backdrop__horizon'
        >
          <defs>
            <linearGradient
              id={`${id}-atmosphere`}
              x1='720'
              y1='1000'
              x2='1600'
              y2='590'
              gradientUnits='userSpaceOnUse'
            >
              <stop stopColor='#a6c6f0' stopOpacity='0' />
              <stop offset='.55' stopColor='#b6d0f5' stopOpacity='.7' />
              <stop offset='1' stopColor='#8da8d3' stopOpacity='0' />
            </linearGradient>
          </defs>
          <path
            d='M742 1110C824 710 1210 482 1720 632'
            stroke={`url(#${id}-atmosphere)`}
            strokeWidth='22'
            strokeOpacity='.055'
          />
          <path
            d='M742 1110C824 710 1210 482 1720 632'
            stroke={`url(#${id}-atmosphere)`}
            strokeWidth='1.3'
          />
        </svg>
        <div className='ambient-backdrop__vignette' />
      </div>
    </div>
  )
}
