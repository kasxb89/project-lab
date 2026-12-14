<script setup>
import {onMounted, onBeforeUnmount, ref} from 'vue'
import CaseTimeline from './CaseTimeline.vue'
import CinematicFX from './CinematicFX.vue'
import KineticCaptions from './KineticCaptions.vue'
import {buildAnimaticCues} from './animatic-cues.js'
import {lesson} from './lesson.js'

const {chapters, cues, timingMethod} = buildAnimaticCues(lesson)
const start = chapters[0].start
const time = ref(start + .4)
const playing = ref(false)
const reduced = ref(matchMedia('(prefers-reduced-motion: reduce)').matches)
const view = ref(null)
const scale = ref(1)
let observer, raf, last
function tick(now) {
  time.value = Math.min(lesson.duration, time.value + (now - last)/1000)
  last = now
  if (time.value < lesson.duration) raf = requestAnimationFrame(tick)
  else playing.value = false
}
function toggle(){
  if(playing.value) { cancelAnimationFrame(raf); playing.value = false; return }
  if(time.value >= lesson.duration) time.value = start
  last = performance.now()
  playing.value = true
  raf = requestAnimationFrame(tick)
}
onMounted(()=>{
  observer = new ResizeObserver(([entry]) => {scale.value = entry.contentRect.width / 1920})
  observer.observe(view.value)
})
onBeforeUnmount(()=>{observer?.disconnect();cancelAnimationFrame(raf)})
</script>

<template>
  <main>
    <header><h1>口播剪辑 · 时间线演示</h1><label><input v-model="reduced" type="checkbox"> 减少动态效果</label></header>
    <div ref="view" class="viewport">
      <div class="studio" :style="{transform:'scale('+scale+')'}">
        <div class="stage"><CaseTimeline :time="time" :reduced-motion="reduced"/></div>
        <CinematicFX v-if="!reduced" :time="time"/>
        <KineticCaptions :time="time" :cues="cues" :timing-method="timingMethod" script-preview :reduced-motion="reduced"/>
      </div>
    </div>
    <div class="player">
      <button type="button" @click="toggle">{{playing ? '暂停' : '播放'}}</button>
      <input aria-label="时间线" v-model.number="time" type="range" :min="start" :max="lesson.duration" step=".01">
      <output>{{time.toFixed(2)}} s</output>
    </div>
    <nav aria-label="章节">
      <button type="button" v-for="chapter in chapters" :key="chapter.start"
        :aria-pressed="time >= chapter.start && time < chapter.end"
        @click="time=chapter.start+.4">{{chapter.name}}</button>
    </nav>
  </main>
</template>

<style>
*{box-sizing:border-box}
body{margin:0;background:#0c1314;color:#edf6ec;font:15px/1.5 system-ui,sans-serif}
main{width:min(1200px,94%);margin:3vh auto}
header,.player,nav{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin:18px 0}
h1{margin:0;font-size:clamp(18px,2.4vw,26px)}
.viewport{position:relative;aspect-ratio:16/9;overflow:hidden}
.studio{position:absolute;inset:0;width:1920px;height:1080px;transform-origin:0 0;background:radial-gradient(ellipse,#31574b,#142326)}
.stage{position:absolute;left:200px;top:104px}
button{border:1px solid #536964;border-radius:5px;background:none;padding:9px 16px;color:inherit;font:inherit;cursor:pointer}
button:hover,button[aria-pressed=true],.player button{background:#bce4cf;color:#13332b}
input{accent-color:#94d5bc}
input[type=range]{flex:1;min-width:60px}
output{font:15px monospace;min-width:8ch;text-align:right}
nav{justify-content:flex-start}
</style>
