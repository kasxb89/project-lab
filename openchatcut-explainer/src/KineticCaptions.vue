<script setup>
import { computed } from 'vue';

const props = defineProps({
  time: { type: Number, required: true },
  cues: { type: Array, default: () => [] },
  reducedMotion: { type: Boolean, default: false },
  scriptPreview: { type: Boolean, default: false },
  timingMethod: { type: String, default: 'ASR cue bounds; interpolated character timing' },
});

const KEYWORDS = ['剪映草稿', '可编辑', '素材库', '时间线', '原始素材', '重复操作', '保留重点', '动态图形', '剪辑操作', '继续调整', '继续改', 'Agent', '重复', '停顿', '字幕', '轨道', '转场', '人声', '撤销', '导出', '删掉', '收紧', '重点', '节奏', '镜头'];
const WARM_WORDS = new Set(['重复', '停顿', '保留重点', '重复操作', '删掉', '收紧', '重点', '节奏', '人声']);
const TOKEN_PATTERN = new RegExp(`(${KEYWORDS.join('|')}|[A-Za-z0-9]+|.)`, 'gu');
const MONTAGE_START = 87.075, MONTAGE_END = 95.055;
const clamp = value => Math.max(0, Math.min(1, value));
const letters = value => [...value].filter(character => /[\p{L}\p{N}]/u.test(character)).length;

// Exact cubic-bezier(.23, 1, .32, 1), evaluated from logical time rather than
// CSS animation or a wall clock. Newton inversion maps x progress onto y.
function easeOut(progress) {
  const x = clamp(progress);
  if (x === 0 || x === 1) return x;
  let t = x;
  for (let i = 0; i < 7; i++) {
    const inverse = 1 - t;
    const value = 3 * inverse * inverse * t * .23 + 3 * inverse * t * t * .32 + t ** 3;
    const derivative = 3 * inverse * inverse * .23 + 6 * inverse * t * (.32 - .23) + 3 * t * t * (1 - .32);
    t = clamp(t - (value - x) / Math.max(.0001, derivative));
  }
  return 1 - (1 - t) ** 3;
}

const groups = computed(() => {
  const result = [];
  for (const [cueIndex, cue] of props.cues.entries()) {
    const start = Number(cue.start), end = Number(cue.end), text = String(cue.text || '');
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || !text.trim()) continue;
    // The source supplies ASR cue bounds, not individual character timings.
    // Within a cue, punctuation gets a small weight and characters interpolate.
    const characters = [...text];
    const weight = character => /[\p{L}\p{N}]/u.test(character) ? 1 : .12;
    const totalWeight = characters.reduce((sum, character) => sum + weight(character), 0);
    let cursor = start, bucket = [], count = 0;
    const flush = () => {
      if (!bucket.length) return;
      result.push({ id: `${cueIndex}-${result.length}`, units: bucket, count,
        start: bucket[0].start, end: bucket.at(-1).end, cueLabel: text });
      bucket = []; count = 0;
    };
    for (const [unitIndex, token] of [...text.matchAll(TOKEN_PATTERN)].entries()) {
      const length = letters(token[0]);
      if (count && count + length > 14) flush();
      const chars = [...token[0]].map(character => {
        const duration = (end - start) * weight(character) / totalWeight;
        const item = { text: character, start: cursor, end: cursor + duration };
        cursor += duration; return item;
      });
      const keyword = KEYWORDS.includes(token[0]);
      bucket.push({ id: `${cueIndex}-${unitIndex}`, text: token[0], chars,
        start: chars[0].start, end: chars.at(-1).end, keyword,
        accent: keyword ? (WARM_WORDS.has(token[0]) ? 'warm' : 'cool') : null });
      count += length;
      if (count >= 10 && /[，。；！？：]/u.test(token[0])) flush();
    }
    flush();
  }
  const merged = [];
  for (const group of result) {
    const previous = merged.at(-1);
    const gap = previous ? group.start - previous.end : Infinity;
    const previousText = previous?.units.map(unit => unit.text).join('') || '';
    if (previous && (previous.count < 8 || group.count < 8) && previous.count + group.count <= 14 && gap >= -.001 && gap < .24 && !/[。！？]$/u.test(previousText) && (props.scriptPreview || !(previous.end <= MONTAGE_START && group.start >= MONTAGE_END))) {
      previous.units.push(...group.units); previous.end = group.end; previous.count += group.count;
      if (previous.cueLabel !== group.cueLabel) previous.cueLabel += group.cueLabel;
    } else merged.push({ ...group });
  }
  return merged;
});

const captionState = computed(() => {
  const time = Number(props.time);
  if (!Number.isFinite(time) || (!props.scriptPreview && time >= MONTAGE_START && time < MONTAGE_END)) return { phase: 'silent', time, group: null };
  const index = groups.value.findIndex(group => time >= group.start && time < group.end);
  const group = groups.value[index];
  if (!group) return { phase: 'silent', time, group: null };
  const duration = group.end - group.start;
  const enterDuration = Math.min(.22, duration * .34);
  const exitDuration = Math.min(.20, duration * .28);
  const enter = easeOut((time - group.start) / enterDuration);
  const exit = easeOut((time - (group.end - exitDuration)) / exitDuration);
  const shot = time < 43.41 ? 0 : time < 58.5 ? 1 : time < 78.339 ? 2 : time < 95.055 ? 0 : time < 114.375 ? 1 : 2;
  return { phase: time < group.start + enterDuration ? 'enter' : time >= group.end - exitDuration ? 'exit' : 'read',
    time, group, variant: ['mask', 'perspective', 'underline'][shot], enter, exit };
});

const groupStyle = computed(() => {
  const state = captionState.value;
  if (!state.group) return {};
  const { enter, exit, variant } = state;
  const remaining = 1 - enter, opacity = enter * (1 - exit);
  if (props.reducedMotion) return { opacity };
  if (variant === 'perspective') return { opacity,
    transform: `perspective(900px) translate3d(0,${remaining * 12 + exit * 8}px,0) rotateX(${remaining * 8 - exit * 3}deg) scale(${.985 + .015 * enter})` };
  if (variant === 'underline') return { opacity, transform: `translate3d(${-remaining * 14 - exit * 8}px,${exit * 5}px,0)`,
    clipPath: `inset(0 ${remaining * 100}% 0 0)` };
  return { opacity, transform: `translate3d(0,${remaining * 16 + exit * 10}px,0)`,
    clipPath: `inset(${remaining * 100}% 0 0 0)` };
});

function unitStyle(unit) {
  if (!unit.keyword || props.reducedMotion) return {};
  const elapsed = props.time - unit.start;
  const pulse = easeOut(elapsed / .18) * (1 - easeOut((elapsed - .18) / .20));
  return { transform: `translate3d(0,${-pulse * 2.2}px,0) scale(${1 + pulse * .055})` };
}
function characterStyle(character) {
  const lit = easeOut((props.time - character.start) / .085);
  return { opacity: .48 + lit * .52 };
}
function underlineStyle(unit) {
  return { opacity: unit.keyword ? .74 : 0,
    transform: `scaleX(${props.reducedMotion ? 1 : easeOut((props.time - unit.start) / Math.max(.18, unit.end - unit.start))})` };
}
defineExpose({ captionState });
</script>

<template>
  <div class="kinetic-captions" :class="{ 'is-reduced': reducedMotion }"
    :data-caption-phase="captionState.phase" :data-caption-time="Number(time).toFixed(3)"
    :data-caption-variant="captionState.group ? captionState.variant : 'none'"
    :data-caption-group="captionState.group?.id"
    :data-caption-start="captionState.group?.start" :data-caption-end="captionState.group?.end"
    :data-caption-timing-method="timingMethod"
    :aria-label="captionState.group?.cueLabel" role="group">
    <div v-if="captionState.group" class="kinetic-captions__line" :class="`variant-${captionState.variant}`" :style="groupStyle" aria-hidden="true">
      <span v-for="unit in captionState.group.units" :key="unit.id" class="kinetic-captions__unit"
        :class="{ 'is-keyword': unit.keyword, 'accent-warm': unit.accent === 'warm', 'accent-cool': unit.accent === 'cool' }" :style="unitStyle(unit)">
        <span v-for="(character, index) in unit.chars" :key="index" class="kinetic-captions__character" :style="characterStyle(character)">{{ character.text }}</span>
        <i v-if="unit.keyword" class="kinetic-captions__underline" :style="underlineStyle(unit)" />
      </span>
    </div>
  </div>
</template>

<style scoped>
.kinetic-captions {
  position: absolute;
  z-index: 40;
  inset: auto 120px 66px;
  min-height: 92px;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  pointer-events: none;
  color: #fffdf6;
  font-family: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  font-size: 54px;
  font-weight: 650;
  line-height: 1.42;
  letter-spacing: .012em;
  -webkit-font-smoothing: antialiased;
  text-shadow: 0 2px 12px rgb(0 0 0 / .9), 0 1px 3px rgb(0 0 0 / .9);
}
.kinetic-captions__line {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: center;
  width: fit-content;
  max-width: 1160px;
  max-height: 164px;
  padding: 7px 28px 12px;
  overflow: hidden;
  background: linear-gradient(90deg, transparent, rgb(4 13 18 / .24) 18%, rgb(4 13 18 / .24) 82%, transparent);
  transform-origin: center bottom;
  contain: layout style;
}
.kinetic-captions__unit { position: relative; display: inline-block; white-space: pre; transform-origin: 50% 78%; }
.kinetic-captions__character { display: inline-block; }
.kinetic-captions__unit.accent-warm { color: #f6d294; }
.kinetic-captions__unit.accent-cool { color: #b8eee4; }
.variant-perspective .is-keyword { -webkit-text-stroke: .35px currentColor; }
.kinetic-captions__underline {
  position: absolute;
  inset: auto 2px 1px;
  height: 2px;
  border-radius: 2px;
  background: currentColor;
  transform-origin: left center;
  box-shadow: 0 1px 7px rgb(0 0 0 / .2);
}
.variant-mask .kinetic-captions__underline { height: 1px; bottom: 2px; }
.is-reduced .kinetic-captions__line, .is-reduced .kinetic-captions__unit { transform: none !important; clip-path: none !important; }
@media (prefers-reduced-motion: reduce) {
  .kinetic-captions__line, .kinetic-captions__unit { transform: none !important; clip-path: none !important; }
}
</style>
