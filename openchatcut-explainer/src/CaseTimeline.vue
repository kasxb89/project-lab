<script setup>
import { computed } from 'vue'

const props = defineProps({ time: { type: Number, default: 30 }, reducedMotion: Boolean })
const t = computed(() => Math.max(0, Number(props.time) || 0))
const clamp = n => Math.max(0, Math.min(1, n))
function bezier(p, x1, y1, x2, y2) {
  p = clamp(p)
  if (p === 0 || p === 1) return p
  const point = (n, a, b) => 3 * (1 - n) ** 2 * n * a + 3 * (1 - n) * n * n * b + n ** 3
  let lo = 0, hi = 1, n = p
  for (let i = 0; i < 12; i++) { if (point(n, x1, x2) < p) lo = n; else hi = n; n = (lo + hi) / 2 }
  return point(n, y1, y2)
}
const phase = (a, b, moving = false) => props.reducedMotion ? (t.value >= b ? 1 : 0) : bezier((t.value - a) / (b - a), ...(moving ? [.77, 0, .175, 1] : [.23, 1, .32, 1]))
const phaseName = computed(() => t.value < 42 ? 'original' : t.value < 50 ? 'instruction' : t.value < 57 ? 'operations' : t.value < 63 ? 'remove-repeat' : t.value < 72 ? 'close-gap' : t.value < 87 ? 'restore-breath' : t.value < 94 ? 'correct-caption' : t.value < 99 ? 'duck-music' : t.value < 102 ? 'undo' : 'editable-result')
const phaseLabel = computed(() => ({ original: '原片 · 还没整理', instruction: '把要求说清楚', operations: '要求 → 剪辑操作', 'remove-repeat': '删掉重复的一句', 'close-gap': '空白收紧，后面接上', 'restore-breath': '重点前面，留一点呼吸', 'correct-caption': '字幕，可以逐字改', 'duck-music': '配乐退后，人声优先', undo: '不合适，撤销再调', 'editable-result': '工程保留 · 继续编辑' })[phaseName.value])

const repeatSelected = computed(() => phase(33.1, 33.6))
const pauseSelected = computed(() => phase(36.1, 36.6))
const removed = computed(() => phase(58.1, 58.75, true))
const tightened = computed(() => phase(63.15, 63.8, true))
const restored = computed(() => phase(76.1, 76.75, true))
const gapSeconds = computed(() => 1.8 - tightened.value * 1.68 + restored.value * .28)
const gapWidth = computed(() => 140 - tightened.value * 126 + restored.value * 42)
const mainX = computed(() => 146 * (1 - removed.value))
const gapX = computed(() => mainX.value + 356)
const tailX = computed(() => gapX.value + gapWidth.value + 6)
const usedWidth = computed(() => tailX.value + 258)
const captionOn = computed(() => phase(67.8, 68.35))
const correction = computed(() => phase(90.2, 90.75))
const corrected = computed(() => correction.value > .5)
const ducked = computed(() => phase(95.2, 95.85) * (1 - phase(99.2, 99.65)) + phase(100.3, 100.85))
const musicGain = computed(() => 1 - clamp(ducked.value) * .64)
const instruction = '删重复，收紧长停顿，\n保留完整意思，加上字幕。'
const typedInstruction = computed(() => instruction.slice(0, Math.floor(phase(43, 48.6, true) * instruction.length)))
const operations = [
  { label: '删重复', detail: '对应这句文字', start: 50.05, x: 116, y: 428 },
  { label: '收停顿', detail: '对应这段空白', start: 50.65, x: 582, y: 428 },
  { label: '加字幕', detail: '放到字幕轨道', start: 51.25, x: 116, y: 504 },
]
function operationStyle(op, index) {
  const enter = phase(op.start, op.start + .45)
  const fly = phase(55 + index * .12, 55.65 + index * .12, true)
  return { opacity: enter * (1 - phase(56.65, 57)), transform: `translate3d(${1094 + (op.x - 1094) * fly}px,${475 + index * 58 + (op.y - 475 - index * 58) * fly}px,0) scale(${.96 + .04 * enter})` }
}
const repeatStyle = computed(() => ({ opacity: 1 - removed.value, transform: `translate3d(${-removed.value * 70}px,${props.reducedMotion ? 0 : -removed.value * 80}px,0) rotateZ(${props.reducedMotion ? 0 : -removed.value * 6}deg) scaleX(${1 - removed.value * .12})` }))
const transcriptRepeatStyle = computed(() => ({ opacity: 1 - removed.value, transform: `translate3d(0,${props.reducedMotion ? 0 : -removed.value * 28}px,0)` }))
const sourceTime = computed(() => 8 + ((t.value % 6) + 6) % 6)
const cursor = computed(() => {
  if (props.reducedMotion) return usedWidth.value * .43
  if (t.value >= 72 && t.value < 87) return gapX.value + gapWidth.value * .55
  if (t.value >= 42 && t.value < 57) return 16
  return 14 + (((t.value - 30) % 8 + 8) % 8) / 8 * Math.max(20, usedWidth.value - 28)
})
// Decorative bars for the sample timeline.
const wave = Array.from({length:165}, (_,n)=>.04+Math.abs(Math.sin(.82*n)*Math.sin(.135*n))*.86)
const rightTitle = computed(() => t.value < 42 ? '先听这一条。' : t.value < 57 ? '说清楚，要怎么剪。' : t.value < 72 ? '同一句，再听一遍。' : t.value < 87 ? '这里，别剪得太急。' : t.value < 94 ? '这个字，改一下。' : t.value < 102 ? '听清楚，再决定。' : '这一条，继续改得动。')
const captionText = computed(() => t.value >= 87 && !corrected.value ? '它能帮我先剪口伯。' : '它能帮我先剪口播。')
</script>

<template>
  <div class="case-workspace" :data-case-phase="phaseName" :data-case-gap="gapSeconds.toFixed(3)" :data-case-repeated="removed > .99 ? 'removed' : repeatSelected > .5 ? 'selected' : 'present'" :data-case-caption="corrected ? 'corrected' : 'original'" :data-case-music="musicGain.toFixed(3)">
    <header class="case-topbar">
      <span class="case-app-mark" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
      <strong>口播_take01</strong><span class="case-top-divider"></span><span class="case-status"><i :class="{complete: t >= 102}"></i>{{ phaseLabel }}</span>

    </header>

    <section class="case-transcript" aria-label="同一条示例口播的文字稿">
      <div class="case-section-label"><span>文字稿</span><small>同一句，跟着画面一起改。</small></div>
      <div class="case-sentence case-sentence-first">
        <span class="case-repeated-words" :class="{'is-selected': repeatSelected > .4}" :style="transcriptRepeatStyle">今天我想，<i :style="{transform: `scaleX(${phase(57.35,57.9)})`}"></i></span>
        <span class="case-kept-words" :style="{transform: `translate3d(${-removed * 238}px,0,0)`}">今天我想分享一个工具。</span>
      </div>
      <div class="case-sentence case-sentence-second">
        <span class="case-transcript-gap" :class="{'is-selected': pauseSelected > .4, 'is-restored': restored > .5}" :style="{width: `${gapWidth + 20}px`}"><span v-if="gapWidth > 56">{{ gapSeconds > 1 ? '长停顿' : restored > .5 ? '留一点呼吸' : '停顿' }}</span><small v-if="gapWidth > 56">{{ gapSeconds.toFixed(1) }}s</small></span>
        <span class="case-tail-words" :style="{transform: `translate3d(${-140 + gapWidth}px,0,0)`}">它能帮我先剪口播。</span>
      </div>
      <span class="case-transcript-note" :style="{opacity: phase(58.75,59.1) * (1 - phase(71.6,72))}"><i>✓</i>文字删掉，片段跟着收拢。</span>
    </section>

    <div class="case-sequence-heading"><span>片段与轨道</span><small>{{ t < 57 ? '原始素材保留' : '同一条工程 · 可以撤销' }}</small></div>
    <section class="case-sequence" aria-label="可编辑的片段、字幕和声音轨道">
      <div class="case-ruler"><span v-for="n in 9" :key="n" :style="{left: `${(n-1)*110}px`}">{{ n === 1 ? '00:00' : `0${n-1}` }}</span></div>
      <div class="case-track-label case-label-video"><i></i>画面</div>
      <div class="case-track-label case-label-caption"><b>T</b>字幕</div>
      <div class="case-track-label case-label-voice"><svg viewBox="0 0 22 22" aria-hidden="true"><path d="M3 8v6m4-9v12m4-15v18m4-15v12m4-9v6"/></svg>人声</div>
      <div class="case-track-label case-label-music"><span>♫</span>配乐</div>
      <div class="case-track-area">
        <div class="case-film-row">
          <div class="case-clip case-repeat-clip" :style="repeatStyle"><span>重复的一句</span><small>今天我想，</small><i class="case-remove-slash" :style="{transform: `scaleX(${phase(57.35,57.9)})`}"></i></div>
          <div class="case-clip case-main-clip" :style="{transform: `translate3d(${mainX}px,0,0)`}"><span>今天我想分享一个工具。</span><small>口播 / 01</small><div class="case-clip-ticks"><i v-for="n in 9" :key="n"></i></div></div>
          <div class="case-clip case-gap-clip" :class="{'is-restored':restored > .5}" :style="{width: `${gapWidth}px`, transform: `translate3d(${gapX}px,0,0)`}"><span v-if="gapWidth > 55">{{gapSeconds.toFixed(1)}}s</span><i></i></div>
          <div class="case-clip case-tail-clip" :style="{transform: `translate3d(${tailX}px,0,0)`}"><span>它能帮我先剪口播。</span><small>口播 / 02</small><div class="case-clip-ticks"><i v-for="n in 7" :key="n"></i></div></div>
          <span class="case-breath-bracket" :style="{opacity: phase(74.9,75.4) * (1-phase(86.5,87)), transform: `translate3d(${gapX - 40}px,-31px,0)`}">停顿留一点<i></i></span>
        </div>
        <div class="case-caption-row" :style="{opacity:captionOn}"><div class="case-caption-block" :style="{width:`${Math.min(usedWidth,906)}px`}"><span>今天我想分享一个工具。</span><span>{{ t >= 87 && !corrected ? '它能帮我先剪口伯。' : '它能帮我先剪口播。' }}</span><i class="case-caption-emphasis" :style="{opacity:t>=87&&t<94?1:0}"></i></div></div>
        <div class="case-voice-row" :style="{width:`${Math.min(usedWidth,906)}px`}"><div class="case-voice-wave"><i v-for="(bar,index) in wave" :key="index" :style="{height:`${4+bar*48}px`}"></i></div><span class="case-voice-gap" :style="{width:`${gapWidth}px`,transform:`translate3d(${gapX}px,0,0)`}"></span></div>
        <div class="case-music-row" :style="{width:`${Math.min(usedWidth,906)}px`}"><span>配乐</span><div><i :style="{transform:`scaleY(${musicGain})`}"></i></div><b>{{ Math.round(-6 - (1-musicGain)*18.75) }} dB</b></div>
        <div class="case-playhead" :style="{transform:`translate3d(${cursor}px,0,0)`}"><i></i></div>
      </div>
    </section>

    <aside class="case-preview">
      <div class="case-preview-label"><span>同一条口播</span><small>{{t < 57 ? '剪前' : t < 72 ? '粗剪后' : '继续调整'}}</small></div>
      <div class="case-speaker-screen"><div class="placeholder-clip" aria-label="示例视频占位图">
          <svg viewBox="0 0 360 240" width="100%" height="100%" aria-hidden="true">
            <rect width="360" height="240" fill="#284b48"/>
            <circle cx="185" cy="214" r="103" fill="#173337"/>
            <circle cx="185" cy="76" r="49" fill="#ffe1a8"/>
            <rect x="16" y="212" :width="(sourceTime-8)*54" height="4" fill="#a6eee8"/>
          </svg></div><span class="case-preview-caption" :style="{opacity:captionOn}">{{captionText}}</span></div>
      <h3>{{rightTitle}}</h3>
    </aside>

    <section class="case-instruction">
      <template v-if="t < 57">
        <div class="case-instruction-label"><span>剪辑要求</span><small :style="{opacity:phase(48.6,48.9)}">已提交</small></div>
        <p v-if="t>=42" class="case-command" :style="{opacity:1-phase(49.2,49.8)}">{{typedInstruction}}<i :style="{opacity:t<48.6?1:0}"></i></p>
        <p v-else class="case-original-summary">重复了一句。<br/>这里，又停了一下。</p>
        <span v-if="t >= 50" class="case-operation-count"><b>{{Math.min(3,Math.max(0,Math.floor((t-50.05)/.6)+1))}}</b> 项剪辑操作</span>
      </template>
      <template v-else-if="t < 72"><div class="case-instruction-label"><span>同一句，剪前 / 剪后</span></div><p class="case-result-copy">重复删掉。<br/>空白收紧。<br/><em :style="{opacity:captionOn}">字幕跟上。</em></p><span class="case-editable"><i></i>原始素材和工程都留着。</span></template>
      <template v-else-if="t < 87"><div class="case-instruction-label"><span>继续补一句要求</span></div><p class="case-quote">“这里别剪这么急，<br/><em>停顿留一点。</em>”</p><span class="case-breath-result" :style="{opacity:restored}"><i>✓</i>留住呼吸，再听一遍。</span></template>
      <template v-else-if="t < 94"><div class="case-instruction-label"><span>字幕 / 逐字修改</span></div><div class="case-word-edit"><span>口</span><div><b :style="{opacity:1-correction,transform:`translate3d(0,${props.reducedMotion?0:-correction*30}px,0)`}">伯</b><em :style="{opacity:correction,transform:`translate3d(0,${props.reducedMotion?0:(1-correction)*30}px,0)`}">播</em></div><i :style="{opacity:correction}">✓</i></div><span class="case-editable">改一个字，字幕还是可编辑的。</span></template>
      <template v-else-if="t < 102"><div class="case-instruction-label"><span>{{t>=99?'撤销 / 再调整':'声音 / 人声优先'}}</span></div><div class="case-mini-mix"><span>人声</span><div><i style="transform:scaleX(.84)"></i></div><b>0 dB</b><span>配乐</span><div><i :style="{transform:`scaleX(${musicGain*.8})`}"></i></div><b>{{Math.round(-6-(1-musicGain)*18.75)}} dB</b></div><div class="case-undo-indicator" :style="{opacity:phase(99,99.3)}"><span>↶</span>{{t<100.3?'撤销上一步':'补一句，再调好。'}}</div></template>
      <template v-else><div class="case-instruction-label"><span>这一条，剪顺了。</span></div><p class="case-result-copy">原片保留。<br/>轨道保留。<br/><em>下次，接着改。</em></p><span class="case-editable"><i></i>可编辑工程</span></template>
    </section>
    <div v-if="t>=50 && t<57" class="case-operation-tokens"><div v-for="(op,index) in operations" :key="op.label" :style="operationStyle(op,index)"><span>{{String(index+1).padStart(2,'0')}}</span><strong>{{op.label}}</strong><small>{{op.detail}}</small><i></i></div></div>
  </div>
</template>

<style scoped>
.placeholder-clip{position:absolute;inset:0;background:#284b48}

.case-workspace{--case-caption-ink:color-mix(in srgb,var(--case-caption,#765a31) 26%,#fff1c8);--case-music-ink:color-mix(in srgb,var(--case-music,#2b5365) 22%,#c9edff);position:relative;width:1520px;height:720px;overflow:hidden;background:var(--case-surface,#101817);color:var(--case-ink,#eeeee6);border:1px solid var(--case-line,#7e9a8e36);border-radius:14px;font-family:"PingFang SC","Helvetica Neue",sans-serif;box-shadow:0 32px 80px #0007;isolation:isolate;font-synthesis:none}
.case-workspace *{box-sizing:border-box}.case-workspace p,.case-workspace h3{margin:0}.case-workspace em{font-style:normal}.case-topbar{position:absolute;left:0;right:0;top:0;height:65px;display:flex;align-items:center;gap:17px;padding:0 30px;background:var(--case-toolbar,#15201d);border-bottom:1px solid var(--case-line,#a0bca81b);font-size:21px;color:var(--case-muted,#b1c0b6)}.case-topbar strong{font-weight:500;color:var(--case-ink,#e3e9de);font-size:23px}.case-app-mark{display:grid;grid-template-columns:repeat(2,7px);gap:4px}.case-app-mark i{width:7px;height:7px;background:var(--case-accent,#d1b887)}.case-app-mark i:last-child{opacity:.35}.case-top-divider{height:22px;width:1px;background:var(--case-line,#8da49235);margin:0 3px}.case-status{display:flex;align-items:center;gap:10px;font-size:20px}.case-status>i{width:6px;height:6px;border-radius:50%;background:var(--case-accent,#dbad77)}.case-status>i.complete{background:#99d5b7}
.case-transcript{position:absolute;left:30px;top:98px;width:996px;height:222px}.case-section-label{display:flex;align-items:center;gap:22px;height:30px;color:var(--case-muted,#abbfaf);font-size:22px}.case-section-label small{font-size:17px;color:var(--case-muted,#7c9385);letter-spacing:.5px}.case-sentence{position:absolute;left:0;right:0;height:61px;font-size:37px;line-height:1.55;letter-spacing:-1.2px;white-space:nowrap}.case-sentence-first{top:51px}.case-sentence-second{top:122px}.case-repeated-words{position:absolute;left:0;top:0;padding:0 5px;color:#c4b4a6}.case-repeated-words.is-selected{background:#b0784c25;color:#e1b48c}.case-repeated-words>i{position:absolute;left:0;right:0;top:51%;height:2px;background:#e1a06d;transform-origin:0 50%}.case-kept-words{position:absolute;left:238px;top:0}.case-transcript-gap{position:absolute;left:0;top:7px;height:45px;background:repeating-linear-gradient(135deg,#a9825220,#a9825220 5px,#c9a16c30 5px,#c9a16c30 6px);border-left:1px solid #a9855660;border-right:1px solid #a9855660;display:flex;align-items:center;justify-content:center;gap:7px;color:#c2aa84;overflow:hidden;font-size:21px;letter-spacing:0}.case-transcript-gap small{font:17px 'SF Mono',monospace;color:#cbb58f}.case-transcript-gap.is-selected{border-color:#d3ad77b0}.case-transcript-gap.is-restored{background:#35694c28;border-color:#97bd8b80;color:#bbd5ae}.case-tail-words{position:absolute;left:180px;top:0}.case-transcript-note{position:absolute;left:0;top:195px;display:flex;align-items:center;gap:12px;font-size:19px;color:var(--case-muted,#8daf9a);letter-spacing:.3px}.case-transcript-note i{font-style:normal;font-size:20px;color:#bbd3ae}
.case-sequence-heading{position:absolute;left:30px;top:343px;width:996px;display:flex;align-items:center;justify-content:space-between;font-size:23px;color:var(--case-muted,#b9c9bb)}.case-sequence-heading small{font-size:17px;color:var(--case-muted,#81998a);letter-spacing:.5px}.case-sequence{position:absolute;left:30px;top:388px;width:996px;height:307px}.case-ruler{position:absolute;left:90px;right:0;top:0;height:22px;border-bottom:1px solid var(--case-line,#a5bea51c);font:14px/1 'SF Mono',Consolas,monospace;color:var(--case-muted,#748e7e)}.case-ruler span{position:absolute;top:0}.case-track-label{position:absolute;left:0;display:flex;align-items:center;gap:9px;color:var(--case-muted,#92ab98);font-size:18px;width:78px;height:40px}.case-track-label>i{width:14px;height:11px;border:1px solid var(--case-muted,#99b5a1);display:block}.case-track-label>b{font:20px 'Times New Roman',serif;color:var(--case-caption-ink)}.case-track-label>svg{width:19px;height:19px;stroke:var(--case-muted,#9ebea9);stroke-width:1.5;fill:none}.case-track-label>span{font-size:24px;color:var(--case-music-ink)}.case-label-video{top:36px}.case-label-caption{top:114px}.case-label-voice{top:174px}.case-label-music{top:245px}.case-track-area{position:absolute;left:90px;right:0;top:26px;bottom:0;background:repeating-linear-gradient(90deg,transparent,transparent 109px,#a5bea509 109px,#a5bea509 110px)}.case-film-row{position:absolute;left:0;right:0;top:0;height:74px;overflow:visible}.case-clip{position:absolute;left:0;top:0;height:72px;overflow:hidden;border:1px solid var(--case-line,#87aa9660);background:var(--case-track,#24483f);color:var(--case-ink,#dfebda);padding:10px 13px;transform-origin:0 50%;font-size:22px;line-height:1.2;white-space:nowrap;border-radius:3px}.case-clip>span{position:relative;z-index:2;display:block}.case-clip>small{position:relative;z-index:2;display:block;font-size:14px;color:var(--case-muted,#8fae9b);margin-top:9px;letter-spacing:1px}.case-repeat-clip{width:140px;color:#deb79a;background:#3b3028;border-color:#b181594f;font-size:18px}.case-repeat-clip>small{font-size:16px;color:#bd9f80;letter-spacing:0}.case-main-clip{width:350px}.case-tail-clip{width:258px;background:var(--case-track,#2b5042)}.case-clip-ticks{position:absolute;inset:0;display:flex;gap:5px;align-items:stretch;padding:5px;opacity:.2}.case-clip-ticks>i{flex:1;border-left:1px solid #d4ead1;background:linear-gradient(135deg,#b8d6b12c,#152b2322)}.case-remove-slash{position:absolute;left:0;right:0;top:50%;height:2px;background:#e3a072;transform-origin:0 50%;z-index:3}.case-gap-clip{padding:0;display:flex;align-items:center;justify-content:center;background:repeating-linear-gradient(135deg,#7d65433f,#7d65433f 5px,#b5966750 5px,#b5966750 6px);border-color:#b8945d66;color:#dbbc8e;font:22px 'SF Mono',monospace}.case-gap-clip.is-restored{border-color:#a7c69a99;background:#3b624366;color:#cce4bb}.case-gap-clip>span{font-size:20px}.case-breath-bracket{position:absolute;left:0;top:0;height:26px;color:var(--case-caption-ink);font-size:19px;letter-spacing:.4px;white-space:nowrap}.case-breath-bracket>i{display:block;position:absolute;left:40px;top:27px;height:17px;width:1px;background:var(--case-caption,#d0b481)}.case-caption-row{position:absolute;left:0;right:0;top:85px;height:44px}.case-caption-block{height:41px;background:color-mix(in srgb,var(--case-caption,#765a31) 46%,var(--case-surface,#101817));border:1px solid color-mix(in srgb,var(--case-caption-ink) 48%,transparent);display:flex;align-items:center;gap:18px;padding:0 13px;color:var(--case-caption-ink);font-size:19px;white-space:nowrap;overflow:hidden;border-radius:3px}.case-caption-block>span+span{border-left:1px solid color-mix(in srgb,var(--case-caption-ink) 32%,transparent);padding-left:18px}.case-caption-emphasis{position:absolute;left:0;top:0;height:41px;width:100%;border:2px solid var(--case-caption-ink);pointer-events:none}.case-voice-row{position:absolute;left:0;top:143px;height:63px;border:1px solid var(--case-line,#658b7860);background:color-mix(in srgb,var(--case-track,#24483f) 86%,#0a1c19);border-radius:3px;overflow:hidden}.case-voice-wave{position:absolute;inset:0;display:flex;align-items:center;justify-content:space-between;gap:3px;padding:2px 6px}.case-voice-wave>i{width:4px;flex:none;background:#92b8a0;opacity:.8;border-radius:1px}.case-voice-gap{position:absolute;left:0;top:0;height:100%;background:color-mix(in srgb,var(--case-surface,#101817) 88%,transparent);border-left:1px solid #a6c69935;border-right:1px solid #a6c69935}.case-music-row{position:absolute;left:0;top:220px;height:49px;background:color-mix(in srgb,var(--case-music,#2b5365) 46%,var(--case-surface,#101817));border:1px solid color-mix(in srgb,var(--case-music-ink) 38%,transparent);border-radius:3px;overflow:hidden;display:flex;align-items:center;gap:18px;padding:0 12px;font-size:16px;color:var(--case-music-ink)}.case-music-row>span{flex:none}.case-music-row>div{flex:1;height:22px;position:relative;overflow:hidden}.case-music-row>div>i{position:absolute;inset:0;background:repeating-linear-gradient(90deg,color-mix(in srgb,var(--case-music-ink) 64%,transparent),color-mix(in srgb,var(--case-music-ink) 64%,transparent) 2px,transparent 2px,transparent 13px);transform-origin:50% 50%}.case-music-row>b{font:15px 'SF Mono',monospace;color:var(--case-ink,#bfcdbe);font-weight:400;width:70px;text-align:right}.case-playhead{position:absolute;top:-18px;bottom:0;left:0;width:1px;background:var(--case-accent,#e2b987);z-index:7;pointer-events:none}.case-playhead>i{position:absolute;left:-5px;top:0;width:11px;height:10px;background:var(--case-accent,#e2b987);clip-path:polygon(0 0,100% 0,50% 100%)}
.case-preview{position:absolute;left:1074px;top:92px;width:412px}.case-preview-label{height:31px;display:flex;align-items:center;justify-content:space-between;font-size:18px;color:var(--case-muted,#a9beb0);letter-spacing:.4px}.case-preview-label>small{font-size:16px;color:var(--case-caption-ink)}.case-speaker-screen{position:relative;width:412px;height:232px;overflow:hidden;background:var(--case-track,#24392d)}.case-speaker-screen>video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}.case-preview-caption{position:absolute;bottom:19px;left:12px;right:12px;text-align:center;font-size:17px;font-weight:500;text-shadow:0 2px 7px #000,0 1px 2px #000;color:#fff}.case-preview h3{margin-top:21px;font-size:27px;font-weight:450;letter-spacing:-.7px;color:var(--case-ink,#d8e5d3)}
.case-instruction{position:absolute;left:1074px;top:406px;width:412px;height:280px;border-top:1px solid var(--case-line,#8fa99535);padding-top:18px}.case-instruction-label{display:flex;align-items:center;justify-content:space-between;gap:15px;font-size:18px;color:var(--case-muted,#a8bdab);letter-spacing:.5px}.case-instruction-label>small{font-size:15px;color:var(--case-muted,#a5c9b1)}.case-command{font-size:27px;line-height:1.6;letter-spacing:-.5px;color:var(--case-ink,#e6e9df);white-space:pre-line;margin-top:18px!important;min-height:95px}.case-command>i{display:inline-block;width:2px;height:26px;background:var(--case-accent,#d6b27b);margin-left:4px;vertical-align:-4px}.case-original-summary{font-size:30px;line-height:1.6;letter-spacing:-.5px;color:var(--case-ink,#c7c9b9);margin-top:22px!important}.case-operation-count{position:absolute;left:0;bottom:12px;font-size:18px;color:var(--case-muted,#94a991);display:flex;align-items:baseline;gap:9px}.case-operation-count>b{font:28px 'SF Mono',monospace;color:var(--case-accent,#d6b27b)}.case-result-copy{font-size:30px;line-height:1.65;letter-spacing:-.7px;margin-top:18px!important;color:var(--case-ink,#d5dfce)}.case-result-copy>em{color:var(--case-accent,#d5b681)}.case-editable{position:absolute;left:0;bottom:9px;display:flex;align-items:center;gap:9px;font-size:17px;color:var(--case-muted,#8faa93)}.case-editable>i{width:5px;height:5px;background:#9cccac;border-radius:50%}.case-quote{font-size:28px;line-height:1.7;letter-spacing:-.5px;color:var(--case-ink,#e0e6d9);margin-top:26px!important}.case-quote>em{color:var(--case-caption-ink)}.case-breath-result{position:absolute;left:0;bottom:16px;display:flex;align-items:center;gap:11px;color:#a9c89f;font-size:19px}.case-breath-result>i{font-style:normal;color:var(--case-caption-ink)}.case-word-edit{display:flex;align-items:center;gap:0;height:144px;margin-top:15px;font-size:76px;line-height:1;font-weight:450}.case-word-edit>div{width:90px;height:84px;position:relative}.case-word-edit b,.case-word-edit em{position:absolute;left:0;top:0;display:block;font-weight:450}.case-word-edit b{color:#ce9e75;text-decoration:line-through;text-decoration-thickness:3px}.case-word-edit em{color:#b4d9b9}.case-word-edit>i{font-style:normal;font-size:33px;color:#b5d6ab;margin-left:30px}.case-mini-mix{display:grid;grid-template-columns:48px 1fr 65px;align-items:center;gap:25px 13px;margin-top:33px;font-size:19px;color:var(--case-muted,#b6c9b5)}.case-mini-mix>div{height:7px;background:var(--case-track,#2c4436);overflow:hidden}.case-mini-mix i{display:block;width:100%;height:100%;background:#a1c18b;transform-origin:0 50%}.case-mini-mix>div:last-of-type i{background:var(--case-music-ink)}.case-mini-mix>b{font:16px 'SF Mono',monospace;font-weight:400;text-align:right;color:var(--case-ink,#b8c3a7)}.case-undo-indicator{margin-top:33px;display:flex;align-items:center;gap:15px;font-size:21px;color:var(--case-accent,#d3b983)}.case-undo-indicator>span{font-size:31px;color:var(--case-ink,#c4d4b7)}
.case-operation-tokens{position:absolute;inset:0;pointer-events:none;z-index:12}.case-operation-tokens>div{position:absolute;left:0;top:0;width:370px;height:50px;display:flex;align-items:center;gap:13px;padding:0 16px;background:var(--case-toolbar,#192b23f2);border:1px solid color-mix(in srgb,var(--case-accent,#c4ab76) 50%,transparent);box-shadow:0 10px 25px #0005;transform-origin:0 50%;white-space:nowrap}.case-operation-tokens>div>span{font:15px 'SF Mono',monospace;color:var(--case-muted,#93ae99)}.case-operation-tokens strong{font-size:22px;font-weight:500;color:var(--case-accent,#e2c493)}.case-operation-tokens small{font-size:16px;color:var(--case-muted,#9bb09b)}.case-operation-tokens i{margin-left:auto;width:5px;height:5px;background:var(--case-accent,#d8b781)}
@media(prefers-reduced-motion:reduce){.case-workspace *{will-change:auto!important}}
</style>
