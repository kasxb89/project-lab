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

import { appPath } from '@/lib/app-base-path'

const artwork = appPath('/assets/obsidian-ring.png')
const vertexSource = `attribute vec2 position; varying vec2 uv;
void main(){uv=position*.5+.5;gl_Position=vec4(position,0.,1.);}`
const fragmentSource = `precision highp float;
uniform sampler2D photo;uniform vec2 size;uniform float time;varying vec2 uv;
void main(){
  vec2 p=uv-.5;p/=1.30;float angle=sin(time*.17)*.035;
  p=mat2(cos(angle),-sin(angle),sin(angle),cos(angle))*p;
  p.x+=sin(time*.12)*.025*p.y;
  float ratio=size.x/size.y;
  vec2 q=p*vec2(max(1.,ratio/(2./3.)),max(1.,(2./3.)/ratio))+.5;
  vec3 bg=vec3(.0314,.0431,.0471);
  if(q.x<0.||q.x>1.||q.y<0.||q.y>1.){gl_FragColor=vec4(bg,1.);return;}
  vec3 color=texture2D(photo,q).rgb;
  float metal=smoothstep(.06,.55,dot(color,vec3(.299,.587,.114)));
  float light=pow(max(0.,cos(atan(q.y-.5,q.x-.5)-time*.34)),28.);
  color*=1.02+.04*sin(time*.2)+light*.7*metal;
  float edge=smoothstep(0.,.05,min(min(q.x,1.-q.x),min(q.y,1.-q.y)));
  gl_FragColor=vec4(mix(bg,color,edge),1.);
}`

export function CinematicRing(props: { playing: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const playbackRef = useRef<(() => void) | null>(null)
  const playingRef = useRef(props.playing)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    playingRef.current = props.playing
    playbackRef.current?.()
  }, [props.playing])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const gl = canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      powerPreference: 'low-power',
    })
    if (!gl) return

    let stopped = false
    let frame = 0
    let last = 0
    let elapsed = 0
    let texture: WebGLTexture | null = null
    let observer: ResizeObserver | undefined
    const shaders: WebGLShader[] = []
    const program = gl.createProgram()
    const buffer = gl.createBuffer()
    const image = new Image()
    let sizeLocation: WebGLUniformLocation | null = null
    let timeLocation: WebGLUniformLocation | null = null

    const paint = () => {
      if (!texture || stopped) return
      gl.viewport(0, 0, canvas.width, canvas.height)
      gl.uniform2f(sizeLocation, canvas.width, canvas.height)
      gl.uniform1f(timeLocation, elapsed)
      gl.drawArrays(gl.TRIANGLES, 0, 6)
    }
    const resize = () => {
      const bounds = canvas.getBoundingClientRect()
      const scale = Math.min(window.devicePixelRatio || 1, 1.25)
      canvas.width = Math.max(1, Math.round(bounds.width * scale))
      canvas.height = Math.max(1, Math.round(bounds.height * scale))
      paint()
    }
    const tick = (stamp: number) => {
      if (stopped) return
      if (!last) last = stamp
      if (stamp - last >= 33) {
        elapsed += Math.min((stamp - last) / 1000, 0.1)
        last = stamp
        paint()
      }
      frame = requestAnimationFrame(tick)
    }
    const updatePlayback = () => {
      cancelAnimationFrame(frame)
      last = 0
      if (!stopped && texture && playingRef.current && !document.hidden) {
        frame = requestAnimationFrame(tick)
      }
    }
    const contextLost = (event: Event) => {
      event.preventDefault()
      stopped = true
      cancelAnimationFrame(frame)
      setReady(false)
    }
    const cleanup = () => {
      stopped = true
      image.removeEventListener('load', loadArtwork)
      cancelAnimationFrame(frame)
      observer?.disconnect()
      document.removeEventListener('visibilitychange', updatePlayback)
      canvas.removeEventListener('webglcontextlost', contextLost)
      playbackRef.current = null
      if (texture) gl.deleteTexture(texture)
      if (buffer) gl.deleteBuffer(buffer)
      if (program) gl.deleteProgram(program)
      for (const shader of shaders) gl.deleteShader(shader)
    }

    try {
      if (!program || !buffer) throw new Error('Background unavailable')
      for (const [type, source] of [
        [gl.VERTEX_SHADER, vertexSource],
        [gl.FRAGMENT_SHADER, fragmentSource],
      ] as const) {
        const shader = gl.createShader(type)
        if (!shader) throw new Error('Background unavailable')
        shaders.push(shader)
        gl.shaderSource(shader, source)
        gl.compileShader(shader)
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
          throw new Error('Background unavailable')
        }
        gl.attachShader(program, shader)
      }
      gl.linkProgram(program)
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error('Background unavailable')
      }
      gl.useProgram(program)
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
        gl.STATIC_DRAW
      )
      const position = gl.getAttribLocation(program, 'position')
      gl.enableVertexAttribArray(position)
      gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0)
      sizeLocation = gl.getUniformLocation(program, 'size')
      timeLocation = gl.getUniformLocation(program, 'time')
      image.addEventListener('load', loadArtwork)
      image.src = artwork
    } catch {
      cleanup()
    }

    function loadArtwork() {
      if (!program || !gl || !canvas || stopped) return
      texture = gl.createTexture()
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image)
      gl.uniform1i(gl.getUniformLocation(program, 'photo'), 0)
      resize()
      setReady(true)
      observer = new ResizeObserver(resize)
      observer.observe(canvas)
      document.addEventListener('visibilitychange', updatePlayback)
      canvas.addEventListener('webglcontextlost', contextLost)
      playbackRef.current = updatePlayback
      updatePlayback()
    }
    return cleanup
  }, [])

  return (
    <div className='cinematic-ring' data-playing={props.playing}>
      <img src={artwork} alt='' className='cinematic-ring-image' />
      <canvas
        ref={canvasRef}
        className='cinematic-ring-canvas'
        data-ready={ready}
      />
    </div>
  )
}
