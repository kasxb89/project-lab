<script setup>
import { computed, onMounted, ref, watch } from 'vue'

// A film effect, evaluated entirely from source time. No RAF, random clock,
// accumulated particles or CSS animation can change a rendered frame.
const props = defineProps({
  time: { type: Number, default: 0 },
  mode: { type: String, default: 'auto' },
  intensity: { type: Number, default: 1 },
  reducedMotion: { type: Boolean, default: false },
})
const canvas = ref(null)
const W = 1920, H = 1080
const clamp = (n, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n))
const mix = (a, b, p) => a + (b - a) * p
const hash = n => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x) }
const TAU = Math.PI * 2
const phases = [
  ['blades', 30.2, 33.3],
  ['operations', 43.54, 49],
  ['layers', 56.09, 62.226],
  ['typography', 62.226, 65.17],
  ['tunnel', 68.05, 73.37],
]
const shot = computed(() => phases.find(([, start, end]) => props.time >= start && props.time < end))
const activePhase = computed(() => props.mode === 'auto' ? shot.value?.[0] || 'none' : props.mode)
const drawTime = ref(-1)
let context, glyphs = []

// Existing explanatory motion tokens: strong ease-out and strong ease-in-out.
function curve(p, x1 = .23, y1 = 1, x2 = .32, y2 = 1) {
  p = clamp(p)
  if (p === 0 || p === 1) return p
  const b = (t, a, z) => 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t * t * z + t ** 3
  let lo = 0, hi = 1, t = p
  for (let i = 0; i < 12; i++) { if (b(t, x1, x2) < p) lo = t; else hi = t; t = (lo + hi) / 2 }
  return b(t, y1, y2)
}
const envelope = (time, start, end, enter = .35, exit = .3) => curve((time - start) / enter) * (1 - curve((time - end + exit) / exit))
const screen = (x, y, z, cx = 960, cy = 540) => { const s = 820 / Math.max(150, z); return [cx + x * s, cy + y * s, s] }

function line(points, color, width = 1, alpha = 1) {
  context.globalAlpha = alpha
  context.strokeStyle = color
  context.lineWidth = width
  context.beginPath()
  points.forEach(([x, y], i) => i ? context.lineTo(x, y) : context.moveTo(x, y))
  context.stroke()
}

function buildGlyphs() {
  const mask = document.createElement('canvas')
  mask.width = W; mask.height = H
  const c = mask.getContext('2d', { willReadFrequently: true })
  c.font = '600 146px "PingFang SC", "Hiragino Sans GB", sans-serif'
  c.fillStyle = '#fff'; c.textBaseline = 'alphabetic'
  c.fillText('把想法，', 150, 390)
  c.fillText('剪进画面。', 150, 575)
  const pixels = c.getImageData(0, 0, W, H).data, points = []
  for (let y = 225; y < 605; y += 9) for (let x = 140; x < 1300; x += 9) {
    if (pixels[(y * W + x) * 4 + 3] > 150) points.push([x, y])
  }
  // A bounded deterministic subset; never more than 950 glyph particles.
  glyphs = Array.from({ length: Math.min(950, points.length) }, (_, i) => points[Math.floor(i * points.length / Math.min(950, points.length))])
}

function blades(t, alpha) {
  const p = props.reducedMotion ? .5 : curve((t - 30.25) / 2.6, .77, 0, .175, 1)
  for (let i = 0; i < 6; i++) {
    const stagger = curve((p - i * .055) / .64)
    const x = mix(-1000 - i * 195, 2400 + i * 140, stagger)
    const fade = Math.sin(clamp(stagger) * Math.PI) * alpha
    context.globalAlpha = fade * .32
    const gradient = context.createLinearGradient(x - 190, 0, x + 230, 0)
    gradient.addColorStop(0, '#7bd8df00'); gradient.addColorStop(.72, '#c7e5dc22'); gradient.addColorStop(.96, '#e6ffff88'); gradient.addColorStop(1, '#f5d7a900')
    context.fillStyle = gradient
    context.beginPath(); context.moveTo(x - 300, -80); context.lineTo(x + 90, -80); context.lineTo(x + 620, H + 80); context.lineTo(x + 220, H + 80); context.closePath(); context.fill()
    line([[x + 90, -80], [x + 620, H + 80]], i % 2 ? '#f8cd96' : '#b8f4f0', 1.3, fade * .65)
  }
}

function spatialRails(t, alpha, exploded = false) {
  const originX = exploded ? 1040 : 1420
  const originY = exploded ? 540 : 450
  const motion = props.reducedMotion ? 0 : t
  const spin = .16 * Math.sin(motion * .45)
  for (let j = 0; j < 3; j++) {
    const z = 660 + j * 460
    const y = -175 + j * 195
    const points = [[-700, y, z], [700, y, z], [700, y + 22, z + 520], [-700, y + 22, z + 520], [-700, y, z]].map(([x, py, pz]) => screen(x, py + x * spin, pz, originX, originY))
    line(points, j === 1 ? '#f2bc7c' : '#78d0cb', .9, alpha * (.3 - j * .045))
    const progress = ((motion * .42 + j * .27) % 1 + 1) % 1
    const a = screen(mix(-700, 700, progress), y + mix(-700, 700, progress) * spin, z, originX, originY)
    const b = screen(mix(-700, 700, Math.max(0, progress - .24)), y + mix(-700, 700, Math.max(0, progress - .24)) * spin, z, originX, originY)
    line([b, a], j === 1 ? '#ffe0a6' : '#a7fff2', 2.6, alpha * .8)
    context.globalAlpha = alpha * .8; context.fillStyle = j === 1 ? '#ffdfab' : '#b0fff3'
    context.fillRect(a[0] - 3, a[1] - 3, 6, 6)
  }
  // Short connective streams reveal depth between the three editable layers.
  for (let i = 0; i < 72; i++) {
    const s = hash(i + 1), q = ((motion * .27 + hash(i + 102)) % 1 + 1) % 1
    const x = mix(-720, 720, s), y = mix(-190, 240, q), z = mix(680, 1680, q)
    const a = screen(x, y + x * spin, z, originX, originY)
    const b = screen(x, y - 9 + x * spin, z + 42, originX, originY)
    line([b, a], i % 3 ? '#8cd9cf' : '#efc28f', 1, alpha * Math.sin(q * Math.PI) * .55)
  }
}

function typography(t, alpha) {
  const local = props.reducedMotion ? 1.4 : t - 62.226
  const settle = curve((local - .08) / 1.05)
  const disperse = curve((local - 2.48) / .46)
  const amber = context.createLinearGradient(100, 230, 1280, 650)
  amber.addColorStop(0, '#edfaf2'); amber.addColorStop(.55, '#fff4d5'); amber.addColorStop(1, '#efb16f')
  glyphs.forEach(([gx, gy], i) => {
    const delay = hash(i + 201) * .14
    const p = curve((local - delay) / 1.03)
    const theta = hash(i + 7) * TAU
    const radius = 1400 + hash(i + 11) * 1600
    const originX = 1230 + Math.cos(theta) * radius
    const originY = 480 + Math.sin(theta) * radius * .7
    const x = mix(originX, gx, p) + Math.sin(p * Math.PI) * (hash(i + 17) - .5) * 320 + disperse * (gx - 960) * .25
    const y = mix(originY, gy, p) + Math.sin(p * Math.PI) * (hash(i + 19) - .5) * 160 - disperse * 45
    const prevP = Math.max(0, p - .017 * (1 - p))
    const prevX = mix(originX, gx, prevP), prevY = mix(originY, gy, prevP)
    const opacity = alpha * (.45 + hash(i + 23) * .55) * (1 - disperse)
    if (p < .98) line([[prevX, prevY], [x, y]], i % 5 ? '#a5ece4' : '#ffd29a', 1.1, opacity * .65)
    context.globalAlpha = opacity * (1 - curve((local - 1.05) / .35) * .5)
    context.fillStyle = i % 4 ? '#e5f8ee' : '#ffd29a'
    const size = mix(2.3, 1.5, settle) + (i % 3) * .35
    context.fillRect(x, y, size, size)
  })
  context.globalAlpha = alpha * curve((local - .76) / .45) * (1 - disperse)
  context.fillStyle = amber; context.font = '600 146px "PingFang SC", "Hiragino Sans GB", sans-serif'
  context.textBaseline = 'alphabetic'
  context.fillText('把想法，', 150, 390 - disperse * 45)
  context.fillText('剪进画面。', 150, 575 - disperse * 45)
  // A single orbit delivers the particles to the typography, then clears it.
  const travel = curve(local / 1.05)
  const x = mix(1790, 115, travel), y = 690 - Math.sin(travel * Math.PI) * 175
  if (local < 1.15) {
    const glow = context.createRadialGradient(x, y, 0, x, y, 150)
    glow.addColorStop(0, '#ffe7b9aa'); glow.addColorStop(.08, '#c5fff055'); glow.addColorStop(1, '#a3ede500')
    context.globalAlpha = alpha * Math.sin(travel * Math.PI); context.fillStyle = glow; context.fillRect(x - 150, y - 150, 300, 300)
    line([[x - 140, y + 18], [x, y], [x + 170, y - 8]], '#eafff3', 1.5, alpha * .65)
  }
}

function tunnel(t, alpha) {
  const local = props.reducedMotion ? 1.8 : t - 68.05
  const cx = 960 + Math.sin(local * .9) * 140, cy = 520 + Math.cos(local * .7) * 65
  const sweep = .12 * Math.sin(local * .8)
  // The camera flies through a finite stack of light gates. Only corners are
  // drawn, keeping the actual sea/forest footage visible through the center.
  for (let j = 0; j < 16; j++) {
    const depth = ((j * .29 - local * .9) % 4.7 + 4.7) % 4.7
    const z = 240 + depth * 690
    const angle = sweep + depth * .035
    const c = Math.cos(angle), s = Math.sin(angle)
    const project = (x, y) => screen(x * c - y * s, x * s + y * c, z, cx, cy)
    const corners = [[-760, -440], [760, -440], [760, 440], [-760, 440]]
    const a = alpha * Math.sin(depth / 4.7 * Math.PI) * .52
    corners.forEach(([x, y]) => {
      line([project(x * .82, y), project(x, y), project(x, y * .79)], j % 4 ? '#a9ede0' : '#f4ca92', 1.1 + 220 / z, a)
    })
  }
  // Three directed streams, not a random particle wallpaper.
  for (let i = 0; i < 330; i++) {
    const ribbon = i % 3
    const q = ((hash(i + 1) - local * (.21 + ribbon * .014)) % 1 + 1) % 1
    const z = 230 + q * 3900
    const theta = ribbon * TAU / 3 + q * 1.7 + local * .17
    const r = 620 + hash(i + 15) * 180
    const x = Math.cos(theta) * r, y = Math.sin(theta) * r * .67
    const a = screen(x, y, z, cx, cy), b = screen(x, y, z + 90 + hash(i + 21) * 65, cx, cy)
    line([b, a], ribbon === 1 ? '#efc38f' : '#a5efe2', 1 + a[2] * .34, alpha * Math.sin(q * Math.PI) * .74)
  }
  const glow = context.createRadialGradient(cx, cy, 0, cx, cy, 330)
  glow.addColorStop(0, '#b2f5e50b'); glow.addColorStop(.35, '#8ce2d405'); glow.addColorStop(1, '#7ad9d000')
  context.globalAlpha = alpha; context.fillStyle = glow; context.fillRect(cx - 330, cy - 330, 660, 660)
}

function draw() {
  if (!context) return
  context.clearRect(0, 0, W, H)
  context.save(); context.globalCompositeOperation = 'source-over'
  const t = Number(props.time) || 0
  const phase = shot.value
  const alpha = clamp(props.intensity, 0, 1.5) * (phase ? envelope(t, phase[1], phase[2]) : 1)
  const mode = activePhase.value
  if (mode === 'blades') blades(t, alpha)
  else if (mode === 'operations') spatialRails(t, alpha * .8)
  else if (mode === 'layers') spatialRails(t, alpha, true)
  else if (mode === 'typography') typography(t, alpha)
  else if (mode === 'tunnel') tunnel(t, alpha)
  context.restore(); drawTime.value = t
}

watch(() => [props.time, props.mode, props.intensity, props.reducedMotion], draw, { flush: 'post' })
onMounted(() => {
  context = canvas.value.getContext('2d', { alpha: true })
  buildGlyphs(); draw()
  document.fonts?.ready.then(() => { buildGlyphs(); draw() })
})
</script>

<template>
  <canvas ref="canvas" width="1920" height="1080" class="cinematic-fx" :data-fx-phase="activePhase" :data-fx-draw-time="drawTime" :data-glyph-particles="glyphs.length" aria-hidden="true"></canvas>
</template>

<style scoped>
.cinematic-fx { position: absolute; inset: 0; width: 100%; height: 100%; display: block; pointer-events: none; z-index: 3; }
</style>
