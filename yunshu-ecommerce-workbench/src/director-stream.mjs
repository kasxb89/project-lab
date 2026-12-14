// Read a JSON prefix for presentation only. A partial plan cannot be applied or
// submitted: the server still validates the complete original JSON separately.
export function partialDirectorPlan(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 100000) return undefined;
  let at = 0, nodes = 0;
  const white = () => { while (/\s/.test(text[at] || '') && at < text.length) at++; };
  function read(depth = 0) {
    if (++nodes > 3000 || depth > 16) throw Error('prefix limit');
    white();
    if (at === text.length) return { complete: false };
    const first = text[at];
    if (first === '"') {
      at++; let value = '';
      while (at < text.length) {
        const char = text[at++];
        if (char === '"') return { value, complete: true };
        if (char.charCodeAt(0) < 32) throw Error('invalid string');
        if (char !== '\\') { value += char; continue; }
        if (at === text.length) return { value, complete: false };
        const escape = text[at++], escapes = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
        if (Object.hasOwn(escapes, escape)) value += escapes[escape];
        else if (escape === 'u') {
          if (text.length - at < 4) return { value, complete: false };
          const hex = text.slice(at, at + 4);
          if (!/^[a-f0-9]{4}$/i.test(hex)) throw Error('invalid escape');
          value += String.fromCharCode(parseInt(hex, 16)); at += 4;
        } else throw Error('invalid escape');
      }
      return { value, complete: false };
    }
    if (first === '{' || first === '[') {
      const array = first === '[', value = array ? [] : Object.create(null), end = array ? ']' : '}';
      at++; white();
      if (text[at] === end) { at++; return { value, complete: true }; }
      for (;;) {
        white(); if (at === text.length) return { value, complete: false };
        let key;
        if (!array) {
          if (text[at] !== '"') throw Error('invalid key');
          const name = read(depth + 1);
          if (!name.complete) return { value, complete: false };
          key = name.value; white();
          if (at === text.length) return { value, complete: false };
          if (text[at++] !== ':') throw Error('invalid colon');
        }
        const item = read(depth + 1);
        if (item.value !== undefined) {
          if (array) value.push(item.value);
          else if (!['__proto__', 'constructor', 'prototype'].includes(key)) value[key] = item.value;
        }
        if (!item.complete) return { value, complete: false };
        white(); if (at === text.length) return { value, complete: false };
        const next = text[at++];
        if (next === end) return { value, complete: true };
        if (next !== ',') throw Error('invalid delimiter');
      }
    }
    const match = /^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(text.slice(at));
    if (!match) return { complete: false };
    at += match[0].length;
    const value = JSON.parse(match[0]);
    if (typeof value === 'number' && !Number.isFinite(value)) throw Error('invalid number');
    return { value, complete: at < text.length };
  }
  try {
    const result = read(); white();
    if (result.complete && at !== text.length) return undefined;
    const raw = result.value;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const strings = (object, keys) => Object.fromEntries(keys.filter(key => typeof object?.[key] === 'string').map(key => [key, object[key]]));
    const ids = value => Array.isArray(value) ? value.filter(id => typeof id === 'string' && id.length <= 200).slice(0, 50) : [];
    const plan = strings(raw, ['title', 'summary', 'visualStyle', 'continuity', 'constraints', 'audioDirections', 'audience', 'storyGoal', 'cta']);
    plan.subjects = Array.isArray(raw.subjects) ? raw.subjects.filter(subject => subject && typeof subject === 'object' && !Array.isArray(subject)).slice(0, 30).map(subject => ({ ...strings(subject, ['id', 'title', 'description']), assetIds: ids(subject.assetIds) })) : [];
    plan.scenes = Array.isArray(raw.scenes) ? raw.scenes.filter(scene => scene && typeof scene === 'object' && !Array.isArray(scene)).slice(0, 48).map(scene => ({ ...strings(scene, ['id', 'title', 'description', 'speaker', 'dialogue', 'camera', 'prompt', 'sound', 'music', 'beat', 'purpose', 'continuityIn', 'continuityOut']), ...Object.fromEntries(['start', 'end'].filter(key => Number.isFinite(scene[key])).map(key => [key, scene[key]])), assetIds: ids(scene.assetIds), subjectIds: ids(scene.subjectIds) })) : [];
    plan.audioAssetIds = ids(raw.audioAssetIds);
    plan.notes = Array.isArray(raw.notes) ? raw.notes.filter(note => typeof note === 'string').slice(0, 30) : [];
    return Object.keys(plan).some(key => typeof plan[key] === 'string' && plan[key]) || plan.scenes.length || plan.subjects.length ? plan : undefined;
  } catch { return undefined; }
}
