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
import { useEffect, useRef, useState } from 'react'

import { createCosmicScene, type CosmicScene } from './cosmic-scene'

/** A frozen clock survives pauses; React never participates in frame rendering. */
export function CosmicSky(props: { running: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const running = useRef(props.running)
  const controller = useRef<{ sync: () => void } | null>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    running.current = props.running
    controller.current?.sync()
  }, [props.running])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    let mounted = true
    let failed = false
    let contextLost = false
    let scene: CosmicScene | undefined
    let frame = 0
    let elapsed = 0
    let previous: number | undefined
    let sinceDraw = 0
    let width = 0
    let height = 0
    let diagnosedAt: number | undefined

    const draw = () => {
      if (!scene) return
      scene.render(elapsed)
      // Readable playback diagnostics stay outside React's render cycle.
      if (diagnosedAt === undefined || elapsed - diagnosedAt >= 1) {
        const time = elapsed.toFixed(3)
        if (canvas.dataset.sceneTime !== time) canvas.dataset.sceneTime = time
        diagnosedAt = elapsed
      }
    }
    const stop = () => {
      if (frame) window.cancelAnimationFrame(frame)
      frame = 0
      previous = undefined
      sinceDraw = 0
    }
    const fail = () => {
      failed = true
      stop()
      scene?.dispose(true)
      scene = undefined
      if (mounted) setReady(false)
    }
    const tick = (timestamp: number) => {
      frame = 0
      if (
        !mounted ||
        failed ||
        contextLost ||
        !scene ||
        !running.current ||
        document.visibilityState === 'hidden'
      ) {
        stop()
        return
      }
      if (previous !== undefined) {
        // Limit redraw frequency without slowing the active animation clock.
        const delta = (timestamp - previous) / 1000
        elapsed += delta
        sinceDraw += delta
      }
      previous = timestamp
      try {
        if (sinceDraw >= 1 / 24) {
          sinceDraw %= 1 / 24
          draw()
        }
        frame = window.requestAnimationFrame(tick)
      } catch {
        fail()
      }
    }
    const sync = () => {
      if (
        !mounted ||
        failed ||
        contextLost ||
        document.visibilityState === 'hidden'
      ) {
        stop()
        return
      }
      try {
        if (!scene) {
          scene = createCosmicScene(canvas)
          width = 0
          height = 0
        }
        const bounds = canvas.getBoundingClientRect()
        const nextWidth = Math.max(
          1,
          Math.ceil(bounds.width || window.innerWidth)
        )
        const nextHeight = Math.max(
          1,
          Math.ceil(bounds.height || window.innerHeight)
        )
        if (nextWidth !== width || nextHeight !== height) {
          width = nextWidth
          height = nextHeight
          scene.resize(width, height)
          draw()
          setReady(true)
        }
        if (!running.current) {
          stop()
        } else if (!frame) {
          frame = window.requestAnimationFrame(tick)
        }
      } catch {
        fail()
      }
    }
    const contextWasLost = (event: Event) => {
      event.preventDefault()
      contextLost = true
      stop()
      scene?.dispose()
      scene = undefined
      if (mounted) setReady(false)
    }
    const contextWasRestored = () => {
      if (!mounted || !contextLost) return
      contextLost = false
      failed = false
      sync()
    }
    const observer =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(sync)
    controller.current = { sync }
    observer?.observe(canvas)
    window.addEventListener('resize', sync)
    document.addEventListener('visibilitychange', sync)
    canvas.addEventListener('webglcontextlost', contextWasLost)
    canvas.addEventListener('webglcontextrestored', contextWasRestored)
    sync()

    return () => {
      mounted = false
      controller.current = null
      stop()
      observer?.disconnect()
      window.removeEventListener('resize', sync)
      document.removeEventListener('visibilitychange', sync)
      canvas.removeEventListener('webglcontextlost', contextWasLost)
      canvas.removeEventListener('webglcontextrestored', contextWasRestored)
      // StrictMode replays effects on a still-connected canvas. Its next setup
      // must be able to reuse the context after releasing every owned resource.
      scene?.dispose(!canvas.isConnected)
      scene = undefined
    }
  }, [])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden='true'
      data-slot='cosmic-sky'
      data-ready={ready}
      className='ambient-backdrop__canvas'
    />
  )
}
