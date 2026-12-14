// Reading times for a local storyboard preview, never recorded-word alignment.
export const ANIMATIC_TIMING_METHOD = 'scripted animatic, not ASR';

const READING_RATE = 5.8;
const MAX_GROUP_WEIGHT = 20;
const MIN_GROUP_WEIGHT = 10;
const roundTime = value => Math.round(value * 10000) / 10000;
const isBreak = text => /^[，。！？；：、,.!?;:]$/u.test(text);
const isClosing = text => /^[”’」』）》】）\]，。！？；：、,.!?;:]$/u.test(text);

function readingUnits(text) {
  // Latin names remain words: OpenChatCut is one token, not eleven Han units.
  const tokens = text.match(/[A-Za-z][A-Za-z0-9]*(?:[-'][A-Za-z0-9]+)*|\d+(?:\.\d+)?|[\s\S]/gu) || [];
  return tokens.map(value => ({
    text: value,
    weight: /^\s+$/u.test(value) ? 0
      : /^[A-Za-z]/u.test(value) ? Math.max(1.8, Math.min(4, Math.ceil(value.length / 4)))
        : /^\d/u.test(value) ? Math.max(1, Math.min(3, value.length * .5))
          : /^[\p{P}\p{S}]$/u.test(value) ? .18 : 1,
  }));
}

const weightOf = units => units.reduce((total, unit) => total + unit.weight, 0);

function groupText(text) {
  const groups = [];
  let current = [], weight = 0;
  for (const unit of readingUnits(text)) {
    if (weight + unit.weight > MAX_GROUP_WEIGHT && current.length && !isClosing(unit.text)) {
      groups.push(current);
      current = [];
      weight = 0;
    }
    current.push(unit);
    weight += unit.weight;
    if (isBreak(unit.text) && weight >= MIN_GROUP_WEIGHT) {
      groups.push(current);
      current = [];
      weight = 0;
    }
  }
  if (current.length) groups.push(current);
  // A trailing quote or punctuation belongs to the preceding spoken group.
  for (let index = 1; index < groups.length; index++) {
    while (groups[index].length && isClosing(groups[index][0].text)) {
      groups[index - 1].push(groups[index].shift());
    }
  }
  const nonempty = groups.filter(group => group.length);
  const tail = nonempty.at(-1), previous = nonempty.at(-2);
  if (previous && weightOf(tail) < 7 && weightOf(previous) + weightOf(tail) <= 24) {
    previous.push(...nonempty.pop());
  }
  return nonempty.map(units => ({ text: units.map(unit => unit.text).join(''), weight: weightOf(units) }));
}

const middleNames = [
  ['原片的问题', '找出重复与长停顿'],
  ['一句话下要求', '把剪辑要求说清楚'],
  ['剪前剪后', '同一句的前后变化'],
  ['停顿留一点', '给重点留一点呼吸'],
  ['字幕与声音', '改字、调配乐、撤销'],
  ['导出与保留工程', '成片和可继续修改的工程'],
];

/**
 * Build deterministic script-reading cues and chapter navigation for the 130s
 * animatic. Gaps at the end of each window leave room to inspect the operation.
 */
export function buildAnimaticCues(storyboard) {
  if (!storyboard || typeof storyboard !== 'object') throw new TypeError('A storyboard is required.');
  const duration = Number(storyboard.duration) || 130;
  const segments = Array.isArray(storyboard.segments) ? storyboard.segments : [];
  const opening = segments.find(segment => segment.id === 'opening');
  const closing = segments.find(segment => segment.id === 'closing');
  const middle = Array.isArray(storyboard.demo_scenes) ? storyboard.demo_scenes : storyboard.demo_voice_windows || [];
  const windows = [];
  if (opening) windows.push({ ...opening, name: '数字人开场', detail: '一句要求，进入口播案例' });
  middle.forEach((scene, index) => windows.push({
    start: scene.start, end: scene.end, text: scene.narration ?? scene.text ?? '',
    name: middleNames[index]?.[0] || scene.beat || '口播案例',
    detail: middleNames[index]?.[1] || scene.payoff || '',
  }));
  if (closing) windows.push({ ...closing, name: '数字人收尾', detail: '接着聊，接着改' });

  const cues = [], chapters = [];
  let previousEnd = 0;
  for (const window of windows) {
    const start = Number(window.start), end = Number(window.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < previousEnd || end <= start || end > duration) {
      throw new RangeError('Storyboard windows must be ordered, nonoverlapping and inside its duration.');
    }
    previousEnd = end;
    chapters.push({ start, end, name: window.name, detail: window.detail });
    const text = String(window.text ?? '');
    if (!text) continue;
    const groups = groupText(text);
    const weight = groups.reduce((sum, group) => sum + group.weight, 0);
    const headroom = Math.min(.18, (end - start) * .04);
    const tailroom = Math.min(.3, (end - start) * .04);
    const available = end - start - headroom - tailroom;
    const gap = Math.min(.1, available * .1 / Math.max(1, groups.length - 1));
    const readingDuration = Math.min(weight / READING_RATE, available - gap * (groups.length - 1));
    let cursor = start + headroom;
    for (const group of groups) {
      const groupDuration = readingDuration * (group.weight / Math.max(weight, .001));
      cues.push({
        start: roundTime(cursor), end: roundTime(cursor + groupDuration),
        text: group.text, timingMethod: ANIMATIC_TIMING_METHOD,
      });
      cursor += groupDuration + gap;
    }
  }
  return { cues, chapters, timingMethod: ANIMATIC_TIMING_METHOD };
}
