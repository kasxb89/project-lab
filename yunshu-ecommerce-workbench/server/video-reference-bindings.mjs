// H3 numbers each media type independently, in its actual content-array order.
// Application aliases have no meaning to H3 until they are compiled to these
// native labels. This module deliberately has no media or provider side effects.
const NATIVE_TYPES = Object.freeze({ image: 'Picture', video: 'Video', audio: 'Audio' });
const REQUEST_ALIAS_TYPES = Object.freeze({ image: '图片', video: '视频', audio: '音频' });
const ZERO_WIDTH_CHARACTERS = /[\u200b-\u200d\u2060\ufeff]/g;
const ASSET_ALIAS = /^@(?:参考视频|关键帧|商品|图片|人物|背景|音频|声音|视频|素材|角色)(?:\d+[A-Za-z0-9_-]*|_[A-Za-z0-9_-]+)/u;
const EMAIL_LOCAL_CHARACTER = /[A-Za-z0-9._%+-]/;
const IDENTIFIER_CHARACTER = /[A-Za-z0-9_-]/;

export class VideoReferenceBindingError extends Error {
  constructor(message) {
    super(message);
    this.name = 'VideoReferenceBindingError';
    this.code = 'INVALID_VIDEO_REFERENCE_BINDING';
    this.status = 400;
  }
}

const invalid = message => new VideoReferenceBindingError(message);

function displayText(value, maximum = 300) {
  // Names are descriptive metadata, never an additional source of references.
  // Remove native-looking references even when the filename supplied them, and
  // make all remaining bracket/mention syntax inert before quoting the text.
  return String(value ?? '').replace(ZERO_WIDTH_CHARACTERS, '')
    .replace(/[<＜]\s*(?:Picture|Video|Audio)\s+\d+\s*[>＞]/gi, '（文件名引用已移除）')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/</g, '＜').replace(/>/g, '＞').replace(/@/g, '＠')
    .trim().slice(0, maximum);
}

/**
 * @param {Array<{id:string,name?:string,alias?:string,type:'image'|'video'|'audio',taskRole?:string}>} materials
 * Materials MUST have the same order as the media items in H3's content array.
 * @returns {{references:Array<{id:string,name:string,alias:string,requestAliases:string[],type:string,taskRole:string,nativeLabel:string}>,manifest:string}}
 */
export function buildVideoReferenceBindings(materials) {
  if (!Array.isArray(materials)) throw invalid('视频引用素材列表无效');
  const counters = { image: 0, video: 0, audio: 0 };
  const aliases = new Set();
  const references = materials.map(material => {
    if (!material || typeof material !== 'object' || !Object.hasOwn(NATIVE_TYPES, material.type)) throw invalid('视频引用素材类型必须是图片、视频或音频');
    if (typeof material.id !== 'string' || !material.id.trim() || material.id.length > 256 || /[\s<>@\u0000-\u001f\u007f]/u.test(material.id)) throw invalid('视频引用素材 ID 无效');
    if (material.alias != null && typeof material.alias !== 'string') throw invalid('视频引用素材别名无效');
    const alias = material.alias?.replace(ZERO_WIDTH_CHARACTERS, '').trim() || '';
    if (alias && (!alias.startsWith('@') || alias.length < 2 || alias.length > 100 || /[\s<>\u0000-\u001f\u007f]/u.test(alias) || alias.slice(1).includes('@'))) throw invalid('视频引用素材别名无效');
    if (alias && aliases.has(alias)) throw invalid(`素材别名 ${alias} 重复，请先为素材设置不同别名`);
    if (alias) aliases.add(alias);
    const index = ++counters[material.type];
    const nativeLabel = `<${NATIVE_TYPES[material.type]} ${index}>`;
    const requestAliases = [`@${REQUEST_ALIAS_TYPES[material.type]}${index}`];
    return { id: material.id, name: displayText(material.name), alias, requestAliases, type: material.type, taskRole: displayText(material.taskRole, 120), nativeLabel };
  });
  const manifest = references.length ? [
    '实际上传素材（以下原生引用编号按各类型在请求中的实际顺序独立编号）：',
    ...references.map(reference => `${reference.nativeLabel}：id=${JSON.stringify(reference.id)}；名称=${JSON.stringify(reference.name)}${reference.taskRole ? `；本次用途=${JSON.stringify(reference.taskRole)}` : ''}。`),
    '提及素材时使用以上 <Picture N>、<Video N>、<Audio N> 原生引用标记；素材名称只用于辨识。',
  ].join('\n') : '';
  return { references, manifest };
}

/** Compile selected application aliases before appending the safe manifest. */
export function bindVideoPrompt(prompt, bindings) {
  if (typeof prompt !== 'string' || !bindings || !Array.isArray(bindings.references)) throw invalid('视频提示词或引用映射无效');
  // Rich text mentions carry invisible separators around (and occasionally
  // inside) the displayed alias. They are editor artifacts, not prompt content.
  prompt = prompt.replace(ZERO_WIDTH_CHARACTERS, '');
  const aliases = new Map();
  const storedAliases = new Set();
  for (const reference of bindings.references) {
    if (reference.alias && storedAliases.has(reference.alias)) throw invalid(`素材别名 ${reference.alias} 重复，请先为素材设置不同别名`);
    if (reference.alias) storedAliases.add(reference.alias);
    for (const alias of new Set([reference.alias, ...(reference.requestAliases || [])].filter(Boolean))) {
      if (!aliases.has(alias)) aliases.set(alias, []);
      aliases.get(alias).push(reference);
    }
  }
  const selected = [...aliases.keys()].sort((left, right) => right.length - left.length);
  let output = '', cursor = 0, previousAliasEnd = -1;
  while (cursor < prompt.length) {
    if (prompt[cursor] !== '@' || prompt[cursor - 1] === '\\' || (cursor > 0 && EMAIL_LOCAL_CHARACTER.test(prompt[cursor - 1]) && previousAliasEnd !== cursor)) {
      output += prompt[cursor++]; continue;
    }
    const remaining = prompt.slice(cursor);
    const alias = selected.find(item => remaining.startsWith(item) && !IDENTIFIER_CHARACTER.test(remaining[item.length] || ''));
    if (alias) {
      const matches = aliases.get(alias);
      if (matches.length > 1) throw invalid(`素材引用 ${alias} 存在歧义：素材库别名与本次请求编号指向不同素材，请改用对应原生引用标记或无歧义的素材库别名`);
      const reference = matches[0];
      output += reference.nativeLabel;
      cursor += alias.length;
      previousAliasEnd = cursor;
      continue;
    }
    const unknown = remaining.match(ASSET_ALIAS)?.[0];
    if (unknown) throw invalid(`提示词引用了未选中的素材 ${unknown.slice(0, 100)}，请添加该素材或修改引用`);
    output += prompt[cursor++];
  }
  return output;
}
