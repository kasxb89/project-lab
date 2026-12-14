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
import { act, cleanup, render } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { CosmicSky } from '../cosmic-sky'

type ResourceKind = 'shader' | 'program' | 'buffer' | 'texture' | 'framebuffer'
let resources: Record<ResourceKind, object[]>
let frames: Map<number, FrameRequestCallback>
let frameId: number
let visible: DocumentVisibilityState
let disconnect: ReturnType<typeof vi.fn>

function allocate(kind: ResourceKind): object {
  const resource = { kind, id: resources[kind].length }
  resources[kind].push(resource)
  return resource
}

// Keep the real owner and shader setup; replace only browser GPU commands.
const gpu = {
  VERTEX_SHADER: 35633,
  FRAGMENT_SHADER: 35632,
  COMPILE_STATUS: 35713,
  LINK_STATUS: 35714,
  ARRAY_BUFFER: 34962,
  STATIC_DRAW: 35044,
  FLOAT: 5126,
  TRIANGLES: 4,
  POINTS: 0,
  DEPTH_TEST: 2929,
  CULL_FACE: 2884,
  BLEND: 3042,
  SRC_ALPHA: 770,
  ONE: 1,
  FRAMEBUFFER: 36160,
  FRAMEBUFFER_COMPLETE: 36053,
  COLOR_ATTACHMENT0: 36064,
  TEXTURE_2D: 3553,
  TEXTURE0: 33984,
  RGBA: 6408,
  UNSIGNED_BYTE: 5121,
  TEXTURE_MIN_FILTER: 10241,
  TEXTURE_MAG_FILTER: 10240,
  TEXTURE_WRAP_S: 10242,
  TEXTURE_WRAP_T: 10243,
  LINEAR: 9729,
  CLAMP_TO_EDGE: 33071,
  COLOR_BUFFER_BIT: 16384,
  createShader: vi.fn(() => allocate('shader')),
  shaderSource: vi.fn(),
  compileShader: vi.fn(),
  getShaderParameter: vi.fn(() => true),
  getShaderInfoLog: vi.fn(() => ''),
  deleteShader: vi.fn(),
  createProgram: vi.fn<() => object | null>(() => allocate('program')),
  attachShader: vi.fn(),
  bindAttribLocation: vi.fn(),
  linkProgram: vi.fn(),
  getProgramParameter: vi.fn(() => true),
  getProgramInfoLog: vi.fn(() => ''),
  deleteProgram: vi.fn(),
  useProgram: vi.fn(),
  getAttribLocation: vi.fn(() => 0),
  getUniformLocation: vi.fn((_program: unknown, name: string) => ({ name })),
  uniform1f: vi.fn<(_location: { name: string }, _value: number) => void>(),
  uniform2f: vi.fn(),
  uniform1i: vi.fn(),
  createBuffer: vi.fn(() => allocate('buffer')),
  bindBuffer: vi.fn(),
  bufferData: vi.fn(),
  deleteBuffer: vi.fn(),
  enableVertexAttribArray: vi.fn(),
  disableVertexAttribArray: vi.fn(),
  vertexAttribPointer: vi.fn(),
  createTexture: vi.fn(() => allocate('texture')),
  bindTexture: vi.fn(),
  texParameteri: vi.fn(),
  texImage2D: vi.fn(),
  deleteTexture: vi.fn(),
  activeTexture: vi.fn(),
  createFramebuffer: vi.fn(() => allocate('framebuffer')),
  bindFramebuffer: vi.fn(),
  framebufferTexture2D: vi.fn(),
  checkFramebufferStatus: vi.fn(() => 36053),
  deleteFramebuffer: vi.fn(),
  viewport: vi.fn(),
  clearColor: vi.fn(),
  clear: vi.fn(),
  enable: vi.fn(),
  disable: vi.fn(),
  blendFunc: vi.fn(),
  drawArrays: vi.fn(),
  flush: vi.fn(),
  getExtension: vi.fn(),
}
const loseContext = vi.fn()

beforeEach(() => {
  resources = {
    shader: [],
    program: [],
    buffer: [],
    texture: [],
    framebuffer: [],
  }
  frames = new Map()
  frameId = 0
  visible = 'visible'
  disconnect = vi.fn()
  loseContext.mockReset()
  gpu.createProgram.mockImplementation(() => allocate('program'))
  gpu.getShaderParameter.mockReturnValue(true)
  gpu.getProgramParameter.mockReturnValue(true)
  gpu.getExtension.mockImplementation((name: string) =>
    name === 'WEBGL_lose_context' ? { loseContext } : null
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    gpu as unknown as WebGLRenderingContext
  )
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 1280, 720)
  )
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible)
  const media = window.matchMedia('(prefers-reduced-motion: reduce)')
  vi.spyOn(window, 'matchMedia').mockReturnValue({ ...media, matches: false })
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    const id = ++frameId
    frames.set(id, callback)
    return id
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    frames.delete(id)
  })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn()
      disconnect = disconnect
    }
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function frame(timestamp: number): void {
  const callbacks = [...frames.values()]
  frames.clear()
  act(() => callbacks.forEach((callback) => callback(timestamp)))
}

function expectOwnedResourcesReleased(): void {
  const deletions = {
    shader: gpu.deleteShader,
    program: gpu.deleteProgram,
    buffer: gpu.deleteBuffer,
    texture: gpu.deleteTexture,
    framebuffer: gpu.deleteFramebuffer,
  }
  for (const [kind, owned] of Object.entries(resources)) {
    for (const resource of owned) {
      expect(deletions[kind as ResourceKind]).toHaveBeenCalledWith(resource)
    }
  }
}

it('retains one static frame when initially paused without scheduling animation', () => {
  const view = render(<CosmicSky running={false} />)
  const canvas = view.container.querySelector('[data-slot="cosmic-sky"]')
  expect(canvas).toHaveAttribute('data-ready', 'true')
  expect(canvas).toHaveAttribute('aria-hidden', 'true')
  expect(canvas).not.toHaveAttribute('tabindex')
  expect(gpu.drawArrays).toHaveBeenCalled()
  expect(frames.size).toBe(0)
  const draws = gpu.drawArrays.mock.calls.length
  frame(60_000)
  expect(gpu.drawArrays).toHaveBeenCalledTimes(draws)
})

it('keeps low-frame-rate scene time accurate while publishing diagnostics at most once per second', () => {
  const view = render(<CosmicSky running />)
  const canvas = view.container.querySelector('canvas')
  const initial = canvas?.dataset.sceneTime
  frame(0)
  frame(400)
  const beforeOneSecond = canvas?.dataset.sceneTime
  frame(900)
  const stillBeforeOneSecond = canvas?.dataset.sceneTime
  frame(1500)

  const drawnTime = [...gpu.uniform1f.mock.calls]
    .reverse()
    .find(([location]) => /time/i.test(location.name))?.[1]
  expect(drawnTime).toBeCloseTo(1.5)
  expect([initial, beforeOneSecond, stillBeforeOneSecond]).toEqual([
    '0.000',
    '0.000',
    '0.000',
  ])
  expect(canvas).toHaveAttribute('data-scene-time', '1.500')
  frame(1900)
  expect(canvas).toHaveAttribute('data-scene-time', '1.500')
  frame(2500)
  expect(canvas).toHaveAttribute('data-scene-time', '2.500')

  view.rerender(<CosmicSky running={false} />)
  frame(300_000)
  expect(canvas).toHaveAttribute('data-scene-time', '2.500')
  view.rerender(<CosmicSky running />)
  frame(300_050)
  frame(300_100)
  expect(canvas).toHaveAttribute('data-scene-time', '2.500')
  frame(301_100)
  expect(canvas).toHaveAttribute('data-scene-time', '3.550')
})

it('stops drawing while paused or hidden and resumes the same sky without a time jump', () => {
  const view = render(<CosmicSky running />)
  const canvas = view.container.querySelector('canvas')
  frame(0)
  frame(50)
  const programs = resources.program.length
  view.rerender(<CosmicSky running={false} />)
  const draws = gpu.drawArrays.mock.calls.length
  frame(300_000)
  expect(gpu.drawArrays).toHaveBeenCalledTimes(draws)
  expect(frames.size).toBe(0)

  view.rerender(<CosmicSky running />)
  frame(300_050)
  frame(300_100)
  expect(gpu.drawArrays.mock.calls.length).toBeGreaterThan(draws)
  act(() => {
    visible = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
  })
  const hiddenAt = gpu.drawArrays.mock.calls.length
  frame(600_000)
  expect(gpu.drawArrays).toHaveBeenCalledTimes(hiddenAt)
  expect(frames.size).toBe(0)

  act(() => {
    visible = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
  })
  frame(600_050)
  frame(600_100)
  expect(gpu.drawArrays.mock.calls.length).toBeGreaterThan(hiddenAt)
  expect(view.container.querySelector('canvas')).toBe(canvas)
  expect(resources.program).toHaveLength(programs)
  const times = gpu.uniform1f.mock.calls
    .filter(([location]) => /time/i.test(location.name))
    .map(([, value]) => value)
  expect(times.length).toBeGreaterThan(0)
  expect(Math.max(...times)).toBeLessThan(1)
})

it('rebuilds a lost context and releases every owned GPU resource and observer on unmount', async () => {
  const view = render(<CosmicSky running />)
  const canvas = view.container.querySelector('canvas')
  const programs = resources.program.length
  const lost = new Event('webglcontextlost', { cancelable: true })
  act(() => canvas?.dispatchEvent(lost))
  expect(lost.defaultPrevented).toBe(true)
  expect(canvas).toHaveAttribute('data-ready', 'false')
  expect(frames.size).toBe(0)
  act(() => canvas?.dispatchEvent(new Event('webglcontextrestored')))
  expect(canvas).toHaveAttribute('data-ready', 'true')
  expect(resources.program.length).toBeGreaterThan(programs)
  const restoredPrograms = resources.program.length
  const removeCanvasListener = vi.spyOn(
    HTMLCanvasElement.prototype,
    'removeEventListener'
  )
  await act(async () => view.unmount())

  expect(frames.size).toBe(0)
  expect(disconnect).toHaveBeenCalled()
  expectOwnedResourcesReleased()
  expect(removeCanvasListener).toHaveBeenCalledWith(
    'webglcontextlost',
    expect.any(Function)
  )
  expect(removeCanvasListener).toHaveBeenCalledWith(
    'webglcontextrestored',
    expect.any(Function)
  )
  const draws = gpu.drawArrays.mock.calls.length
  act(() => {
    canvas?.dispatchEvent(new Event('webglcontextrestored'))
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('resize'))
  })
  frame(60_000)
  expect(gpu.drawArrays).toHaveBeenCalledTimes(draws)
  expect(resources.program).toHaveLength(restoredPrograms)
  expect(frames.size).toBe(0)
})

it('keeps StrictMode replay usable without losing the connected canvas context', async () => {
  let contextLost = false
  loseContext.mockImplementation(() => {
    contextLost = true
  })
  gpu.createProgram.mockImplementation(() =>
    contextLost ? null : allocate('program')
  )
  const view = render(
    <StrictMode>
      <CosmicSky running />
    </StrictMode>
  )
  await act(async () => {})

  expect(view.container.querySelector('canvas')).toHaveAttribute(
    'data-ready',
    'true'
  )
  expect(contextLost).toBe(false)
  expect(frames.size).toBe(1)
  const draws = gpu.drawArrays.mock.calls.length
  frame(0)
  frame(50)
  expect(gpu.drawArrays.mock.calls.length).toBeGreaterThan(draws)

  await act(async () => view.unmount())
  expect(frames.size).toBe(0)
  expectOwnedResourcesReleased()
})

it.each(['unavailable', 'shader compilation fails'] as const)(
  'keeps the static fallback without scheduling frames when WebGL is %s',
  (failure) => {
    if (failure === 'unavailable') {
      vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null)
    } else {
      gpu.getShaderParameter.mockReturnValue(false)
    }
    const view = render(<CosmicSky running />)
    expect(view.container.querySelector('canvas')).toHaveAttribute(
      'data-ready',
      'false'
    )
    expect(frames.size).toBe(0)
    expect(gpu.drawArrays).not.toHaveBeenCalled()
    expectOwnedResourcesReleased()
  }
)
