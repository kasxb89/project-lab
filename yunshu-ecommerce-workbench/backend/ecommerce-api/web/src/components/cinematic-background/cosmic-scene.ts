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
  nebulaFragmentSource,
  skyFragmentSource,
  skyVertexSource,
  starsFragmentSource,
  starsVertexSource,
} from './cosmic-shaders'

function createProgram(
  gl: WebGLRenderingContext,
  vertexSource: string,
  fragmentSource: string
): WebGLProgram {
  const program = gl.createProgram()
  if (!program) throw new Error('Cosmic program unavailable')
  const shaders: WebGLShader[] = []
  try {
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertexSource],
      [gl.FRAGMENT_SHADER, fragmentSource],
    ] as const) {
      const shader = gl.createShader(type)
      if (!shader) throw new Error('Cosmic shader unavailable')
      shaders.push(shader)
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        throw new Error('Cosmic shader could not compile')
      }
      gl.attachShader(program, shader)
    }
    gl.bindAttribLocation(program, 0, 'a_position')
    gl.bindAttribLocation(program, 1, 'a_star')
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error('Cosmic program could not link')
    }
    return program
  } catch (error) {
    gl.deleteProgram(program)
    throw error
  } finally {
    for (const shader of shaders) gl.deleteShader(shader)
  }
}

/** One context, one cached cloud volume, and two inexpensive draws per frame. */
export function createCosmicScene(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: 'low-power',
  })
  if (!gl) throw new Error('WebGL unavailable')

  const programs: WebGLProgram[] = []
  const buffers: WebGLBuffer[] = []
  let texture: WebGLTexture | null = null
  let framebuffer: WebGLFramebuffer | null = null
  let disposed = false
  const dispose = (releaseContext = false) => {
    if (disposed) return
    disposed = true
    for (const program of programs) gl.deleteProgram(program)
    for (const buffer of buffers) gl.deleteBuffer(buffer)
    if (texture) gl.deleteTexture(texture)
    if (framebuffer) gl.deleteFramebuffer(framebuffer)
    if (releaseContext) gl.getExtension('WEBGL_lose_context')?.loseContext()
  }

  try {
    const skyProgram = createProgram(gl, skyVertexSource, skyFragmentSource)
    programs.push(skyProgram)
    const starProgram = createProgram(
      gl,
      starsVertexSource,
      starsFragmentSource
    )
    programs.push(starProgram)
    const cloudProgram = createProgram(
      gl,
      skyVertexSource,
      nebulaFragmentSource
    )
    programs.push(cloudProgram)
    const quad = gl.createBuffer()
    if (!quad) throw new Error('Cosmic geometry unavailable')
    buffers.push(quad)
    gl.bindBuffer(gl.ARRAY_BUFFER, quad)
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    )

    const mobile = window.innerWidth <= 640
    const tiers = mobile
      ? [
          { count: 3300, size: 1.45, light: 0.18, depth: 0.3 },
          { count: 250, size: 3.2, light: 0.42, depth: 0.7 },
          { count: 10, size: 14, light: 0.78, depth: 1.5 },
        ]
      : [
          { count: 9000, size: 1.45, light: 0.18, depth: 0.3 },
          { count: 750, size: 3.2, light: 0.42, depth: 0.7 },
          { count: 32, size: 14, light: 0.78, depth: 1.5 },
        ]
    const starCount = tiers.reduce((count, tier) => count + tier.count, 0)
    const vertices = new Float32Array(starCount * 6)
    let seed = 312041
    let offset = 0
    const random = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed / 4294967296
    }
    for (const tier of tiers) {
      for (let index = 0; index < tier.count; index++) {
        const x = random() * 2.2 - 1.1
        let y = random() * 2.2 - 1.1
        if (tier.depth < 0.5 && index % 3 === 0) {
          y = x * 0.56 - 0.1 + (random() + random() + random() - 1.5) * 0.65
        }
        vertices[offset++] = x
        vertices[offset++] = y
        vertices[offset++] = tier.size * (0.65 + random() * 0.7)
        vertices[offset++] = tier.light * (0.4 + random() * 0.9)
        vertices[offset++] =
          random() < 0.12 ? 0.7 + random() * 0.3 : random() * 0.22
        vertices[offset++] = tier.depth
      }
    }
    const stars = gl.createBuffer()
    if (!stars) throw new Error('Cosmic star field unavailable')
    buffers.push(stars)
    gl.bindBuffer(gl.ARRAY_BUFFER, stars)
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW)

    texture = gl.createTexture()
    framebuffer = gl.createFramebuffer()
    if (!texture || !framebuffer) throw new Error('Cosmic volume unavailable')
    const cloudWidth = mobile ? 384 : 640
    const cloudHeight = mobile ? 240 : 400
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      cloudWidth,
      cloudHeight,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null
    )
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      texture,
      0
    )
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('Cosmic volume target unavailable')
    }
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.CULL_FACE)
    gl.disable(gl.BLEND)
    gl.useProgram(cloudProgram)
    gl.bindBuffer(gl.ARRAY_BUFFER, quad)
    gl.disableVertexAttribArray(1)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.viewport(0, 0, cloudWidth, cloudHeight)
    gl.drawArrays(gl.TRIANGLES, 0, 6)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.deleteFramebuffer(framebuffer)
    framebuffer = null
    gl.deleteProgram(cloudProgram)
    programs.pop()

    const skyTime = gl.getUniformLocation(skyProgram, 'u_time')
    const skyScale = gl.getUniformLocation(skyProgram, 'u_scale')
    const resolution = gl.getUniformLocation(skyProgram, 'u_resolution')
    const sampler = gl.getUniformLocation(skyProgram, 'u_nebula')
    const starTime = gl.getUniformLocation(starProgram, 'u_time')
    const starScale = gl.getUniformLocation(starProgram, 'u_scale')
    const starResolution = gl.getUniformLocation(starProgram, 'u_resolution')
    let pixelScale = 1

    return {
      resize(width: number, height: number) {
        // Frame plus cached volume stays below 1.3M pixels, even on Retina.
        const budget = mobile ? 320_000 : 1_000_000
        pixelScale = Math.min(
          window.devicePixelRatio || 1,
          mobile ? 1 : 1.25,
          Math.sqrt(budget / Math.max(1, width * height))
        )
        const nextWidth = Math.max(1, Math.floor(width * pixelScale))
        const nextHeight = Math.max(1, Math.floor(height * pixelScale))
        if (canvas.width !== nextWidth) canvas.width = nextWidth
        if (canvas.height !== nextHeight) canvas.height = nextHeight
      },
      render(elapsed: number) {
        if (disposed) return
        gl.viewport(0, 0, canvas.width, canvas.height)
        gl.disable(gl.BLEND)
        gl.disableVertexAttribArray(1)
        gl.useProgram(skyProgram)
        gl.bindBuffer(gl.ARRAY_BUFFER, quad)
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
        gl.activeTexture(gl.TEXTURE0)
        gl.bindTexture(gl.TEXTURE_2D, texture)
        gl.uniform1i(sampler, 0)
        gl.uniform2f(resolution, canvas.width, canvas.height)
        gl.uniform1f(skyScale, pixelScale)
        gl.uniform1f(skyTime, elapsed)
        gl.drawArrays(gl.TRIANGLES, 0, 6)

        gl.enable(gl.BLEND)
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE)
        gl.useProgram(starProgram)
        gl.bindBuffer(gl.ARRAY_BUFFER, stars)
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 24, 0)
        gl.enableVertexAttribArray(1)
        gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 24, 8)
        gl.uniform1f(starTime, elapsed)
        gl.uniform1f(starScale, pixelScale)
        gl.uniform2f(starResolution, canvas.width, canvas.height)
        gl.drawArrays(gl.POINTS, 0, starCount)
        gl.flush()
      },
      dispose,
    }
  } catch (error) {
    dispose(true)
    throw error
  }
}

export type CosmicScene = ReturnType<typeof createCosmicScene>
