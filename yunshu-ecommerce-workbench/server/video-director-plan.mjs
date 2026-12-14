import { H3_MAX_TARGET_DURATION } from '../shared/video-duration-limits.mjs';
import { bindVideoPrompt } from './video-reference-bindings.mjs';
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const EPSILON = 0.000001;
const TYPES = new Set(['image', 'video', 'audio']);
const BEATS = new Set(['hook','value','cta','discovery','experience','invitation','setup','goal','obstacle','consequence','resolution']);
const ROLES = { product: '商品外观', person: '同一人物身份', background: '真实门店或环境', reference: '画面与动作参考', audio: '声音参考' };
const LANGUAGES = { Chinese: 'Chinese', English: 'English', Thai: 'Thai', Malay: 'Malay', Portuguese: 'Portuguese', Auto: 'Auto', 中文: 'Chinese', 英文: 'English', 泰国: 'Thai', 泰语: 'Thai', 马来西亚: 'Malay', 马来语: 'Malay', 巴西: 'Portuguese', 葡萄牙语: 'Portuguese', 不限: 'Auto' };

function invalid(message) {
  const error = new Error(message);
  error.code = 'INVALID_VIDEO_DIRECTOR_PLAN'; error.status = 400;
  throw error;
}
function string(value, limit, label, { empty = false } = {}) {
  if (typeof value !== 'string' || value.length > limit || (!empty && !value.trim()) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) invalid(`${label}格式无效或超过 ${limit} 字`);
  return value.trim();
}
function identifiers(value, label, { optional = false } = {}) {
  if (value === undefined && optional) return [];
  if (!Array.isArray(value) || value.length > 50 || value.some(id => typeof id !== 'string' || !id.trim() || id.length > 200) || new Set(value).size !== value.length) invalid(`${label}必须是不重复的有效 ID 列表`);
  return [...value];
}
const mediaType = asset => typeof asset?.mime === 'string' && asset.mime.startsWith('image/') ? 'image'
  : typeof asset?.mime === 'string' && asset.mime.startsWith('video/') ? 'video'
    : typeof asset?.mime === 'string' && asset.mime.startsWith('audio/') ? 'audio' : undefined;

/** Whitelist and validate an editable plan against exactly the selected assets. */
export function validateVideoDirectorPlan(plan, { assets, duration } = {}) {
  if (!object(plan) || !Array.isArray(assets) || assets.length > 50) invalid('导演稿或所选素材列表无效');
  if (!Number.isFinite(duration) || duration < 4 || duration > H3_MAX_TARGET_DURATION) invalid('导演稿目标时长需为4–240秒；超过60秒需使用H3出片');
  const byId = new Map();
  for (const asset of assets) {
    if (!object(asset) || typeof asset.id !== 'string' || !asset.id.trim() || asset.id.length > 200 || asset.archived || !mediaType(asset) || byId.has(asset.id)) invalid('导演稿所选素材不存在、已归档、重复或类型不支持');
    byId.set(asset.id, asset);
  }
  const checkIds = (value, label, allowedTypes = TYPES, optional = false) => {
    const ids = identifiers(value, label, { optional });
    if (ids.some(id => !byId.has(id) || !allowedTypes.has(mediaType(byId.get(id))))) invalid(`${label}包含未选择、归档或类型错误的素材`);
    return ids;
  };
  const audioAssetIds = checkIds(plan.audioAssetIds, '全局声音参考', new Set(['audio']), true);
  const subjects = [];
  if (plan.subjects !== undefined) {
    if (!Array.isArray(plan.subjects) || plan.subjects.length > 30) invalid('稳定主体定义最多 30 项');
    const ids = new Set();
    for (const subject of plan.subjects) {
      if (!object(subject)) invalid('稳定主体定义格式无效');
      const id = string(subject.id, 100, '稳定主体 ID');
      if (!/^[\p{L}\p{N}_-]+$/u.test(id) || ids.has(id)) invalid('稳定主体 ID 无效或重复');
      ids.add(id);
      const assetIds = checkIds(subject.assetIds, '稳定主体参考图', new Set(['image']));
      if (!assetIds.length) invalid('每个稳定主体需要至少一张所选参考图');
      subjects.push({ id, title: string(subject.title, 200, '稳定主体名称'), description: string(subject.description, 4000, '稳定主体描述'), assetIds });
    }
  }
  const subjectById = new Map(subjects.map(subject => [subject.id, subject]));
  if (!Array.isArray(plan.scenes) || !plan.scenes.length || plan.scenes.length > 48) invalid('导演稿需要1–48个镜头');
  let previousEnd = 0;
  const sceneIds = new Set(), covered = new Set(audioAssetIds);
  const scenes = plan.scenes.map((scene, index) => {
    const label = `第 ${index + 1} 镜`;
    if (!object(scene) || !Number.isFinite(scene.start) || !Number.isFinite(scene.end) || scene.start < 0 || scene.end - scene.start < 1 / 30 - EPSILON || Math.abs(scene.start - previousEnd) > EPSILON || scene.end > duration + EPSILON) invalid(`${label}时间轴需从 0 连续覆盖目标时长，每镜至少一帧`);
    const end = Math.abs(scene.end - duration) < EPSILON ? duration : scene.end;
    const assetIds = checkIds(scene.assetIds, `${label}素材绑定`);
    const supportingAssetIds = checkIds(scene.supportingAssetIds, `${label}辅助参考`, new Set(['image']), true);
    if (supportingAssetIds.some(id => !assetIds.includes(id))) invalid(`${label}辅助参考必须同时绑定到本镜`);
    const subjectIds = identifiers(scene.subjectIds, `${label}稳定主体引用`, { optional: true });
    for (const id of subjectIds) {
      const subject = subjectById.get(id);
      if (!subject) invalid(`${label}引用了不存在的稳定主体`);
      if (!subject.assetIds.some(assetId => assetIds.includes(assetId))) invalid(`${label}的稳定主体没有绑定其参考图`);
      if (subject.assetIds.some(id => supportingAssetIds.includes(id))) invalid(`${label}不能把出镜主体的身份参考改为辅助图片`);
    }
    const checked = { id: scene.id === undefined ? `director-scene-${index + 1}` : string(scene.id, 200, `${label}ID`), start: previousEnd, end, duration: end - previousEnd };
    if (sceneIds.has(checked.id)) invalid('导演稿镜头 ID 重复');
    sceneIds.add(checked.id);
    for (const [key, limit] of Object.entries({ title: 200, description: 8000, dialogue: 8000, camera: 2000, prompt: 12000 })) checked[key] = string(scene[key] ?? (key === 'dialogue' ? '' : undefined), limit, `${label}${key}`, { empty: key === 'dialogue' });
    checked.assetIds = assetIds;
    if (scene.supportingAssetIds !== undefined) checked.supportingAssetIds = supportingAssetIds;
    if (scene.subjectIds !== undefined) checked.subjectIds = subjectIds;
    for (const key of ['sound', 'music']) if (scene[key] !== undefined) checked[key] = string(scene[key], 3000, `${label}${key}`, { empty: true });
    if (scene.speaker !== undefined) checked.speaker = string(scene.speaker, 200, `${label}说话者`, { empty: true });
    if (scene.beat !== undefined) { if (!BEATS.has(scene.beat)) invalid(`${label}叙事功能不支持`); checked.beat=scene.beat; }
    for (const key of ['purpose','continuityIn','continuityOut']) if (scene[key] !== undefined) checked[key]=string(scene[key],1500,`${label}${key}`,{empty:true});
    assetIds.forEach(id => covered.add(id)); previousEnd = end;
    return checked;
  });
  if (Math.abs(previousEnd - duration) > EPSILON) invalid('导演稿镜头没有完整覆盖目标时长');
  const missing = assets.filter(asset => !covered.has(asset.id));
  if (missing.some(asset => mediaType(asset) !== 'audio')) invalid('导演稿遗漏了所选图片或视频，请为人物、门头和其他所选画面安排明确镜头');
  if (missing.length) invalid('导演稿遗漏了所选声音，请绑定到镜头或全局声音参考');
  const checked = { title: string(plan.title, 200, '导演稿标题'), summary: string(plan.summary, 8000, '导演稿概述'), scenes, audioAssetIds, notes: [] };
  for (const key of ['visualStyle', 'continuity', 'constraints', 'audioDirections']) if (plan[key] !== undefined) checked[key] = string(plan[key], 3000, `导演稿${key}`, { empty: true });
  for (const key of ['audience','storyGoal','cta']) if (plan[key] !== undefined) checked[key]=string(plan[key],1000,`导演稿${key}`,{empty:true});
  if (plan.subjects !== undefined) checked.subjects = subjects;
  if (plan.notes !== undefined) {
    if (!Array.isArray(plan.notes) || plan.notes.length > 30) invalid('导演稿提示最多 30 条');
    checked.notes = plan.notes.map(note => string(note, 2000, '导演稿提示'));
  }
  return checked;
}

const timestamp = seconds => {
  const millis = Math.round(seconds * 1000), minutes = Math.floor(millis / 60000);
  return `${String(minutes).padStart(2, '0')}:${String(Math.floor(millis % 60000 / 1000)).padStart(2, '0')}.${String(millis % 1000).padStart(3, '0')}`;
};

/** Validate the entire approved plan, then compile the current request's actual
 * reference order. Subject and speaker identities remain global to the plan. */
export function compileVideoDirectorPrompt(plan, { bindings, validationBindings = bindings, requestBindings = bindings, start = 0, end, audio = true, language = 'Chinese' } = {}) {
  if (typeof audio !== 'boolean' || !Array.isArray(validationBindings?.references) || !Array.isArray(requestBindings?.references)) invalid('导演稿编译需要素材引用表和有效声音设置');
  if (typeof language !== 'string' || !Object.hasOwn(LANGUAGES, language)) invalid('导演稿对白语言不支持');
  const dialogueLanguage = LANGUAGES[language];
  const refs = new Map(), nativeLabels = new Set();
  for (const reference of validationBindings.references) {
    const expectedLabel = { image: /^<Picture [1-9]\d*>$/, video: /^<Video [1-9]\d*>$/, audio: /^<Audio [1-9]\d*>$/ }[reference?.type];
    if (!object(reference) || typeof reference.id !== 'string' || refs.has(reference.id) || !TYPES.has(reference.type) || typeof reference.nativeLabel !== 'string' || !expectedLabel.test(reference.nativeLabel) || nativeLabels.has(reference.nativeLabel)) invalid('导演稿素材引用表无效或重复');
    refs.set(reference.id, reference); nativeLabels.add(reference.nativeLabel);
  }
  // Validation is repeated at this boundary so stale plans cannot silently compile
  // against a different set of uploaded references. Keys/URLs are not required.
  const duration = plan?.scenes?.at?.(-1)?.end;
  const checked = validateVideoDirectorPlan(plan, { assets: validationBindings.references.map(reference => ({ id: reference.id, mime: `${reference.type}/${reference.type === 'image' ? 'png' : reference.type === 'video' ? 'mp4' : 'mpeg'}` })), duration });
  end ??= duration;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > duration + EPSILON || end - start < 1 / 30 - EPSILON) invalid('导演稿片段需为目标时间轴内的有效区间');
  const scenes = checked.scenes.filter(scene => scene.end > start + EPSILON && scene.start < end - EPSILON);
  if (!scenes.length) invalid('当前片段没有相交镜头');
  const usedVisuals = new Set(scenes.flatMap(scene => scene.assetIds.filter(id => refs.get(id).type !== 'audio')));
  const usedAudio = audio ? new Set([...checked.audioAssetIds, ...scenes.flatMap(scene => scene.assetIds.filter(id => refs.get(id).type === 'audio'))]) : new Set();
  const usedSubjects = new Set(scenes.flatMap(scene => scene.subjectIds || []));
  const subjects = (checked.subjects || []).map((subject, index) => ({ ...subject, nativeLabel: `<Subject ${index + 1}>` })).filter(subject => usedSubjects.has(subject.id));
  const requestRefs = new Map(), requestLabels = new Set(), counters = { image: 0, video: 0, audio: 0 };
  for (const reference of requestBindings.references) {
    if (!TYPES.has(reference?.type)) invalid('当前请求素材类型无效');
    const full = refs.get(reference?.id), expected = `<${{ image: 'Picture', video: 'Video', audio: 'Audio' }[reference?.type]} ${++counters[reference?.type]}>`;
    if (!full || full.type !== reference.type || requestRefs.has(reference.id) || requestLabels.has(reference.nativeLabel) || requestBindings !== validationBindings && reference.nativeLabel !== expected) invalid('当前请求素材引用顺序无效，必须与实际上传数组一致');
    requestRefs.set(reference.id, reference); requestLabels.add(reference.nativeLabel);
  }
  const requiredIds = new Set([...usedVisuals, ...usedAudio, ...subjects.flatMap(subject => subject.assetIds)]);
  if ([...requiredIds].some(id => !requestRefs.has(id))) invalid('当前请求没有发送当前镜头、稳定主体或声音所需的全部素材');
  const labels = ids => ids.map(id => requestRefs.get(id).nativeLabel).join('、');
  const oldLabels = new Map([...refs.values()].map(reference => [reference.nativeLabel, reference.id]));
  const translateNative = value => requestBindings === validationBindings ? String(value || '') : bindVideoPrompt(String(value || ''), validationBindings).replace(/<(?:Picture|Video|Audio) [1-9]\d*>/g, label => {
    const reference = requestRefs.get(oldLabels.get(label));
    if (!reference) invalid('当前镜头文字引用了没有发送的素材，请核对逐镜素材绑定');
    return reference.nativeLabel;
  });
  const subjectLabels = new Map(subjects.map(subject => [subject.id, subject.nativeLabel]));
  // IDs follow actual vocal events in the complete plan, never a segment's
  // current ordering. A silent appearance does not create a speaker ID.
  const speakerLabels = new Map();
  for (const scene of checked.scenes) if (scene.dialogue && scene.speaker && !speakerLabels.has(scene.speaker)) speakerLabels.set(scene.speaker, `(S${speakerLabels.size + 1})`);
  const currentSpeakers = audio ? new Set(scenes.filter(scene => scene.dialogue && scene.speaker).map(scene => scene.speaker)) : new Set();
  const stripDialogue = (value, scene, partial = false) => translateNative((audio && !partial) || !scene.dialogue ? value : value.split(scene.dialogue).join(''));
  const withoutDialogue = value => translateNative(checked.scenes.reduce((text,scene)=>scene.dialogue?text.split(scene.dialogue).join(''):text,value||'').trim());
  const lines = [
    `只生成已确认导演稿的全片 ${start.toFixed(3)}–${end.toFixed(3)} 秒区间，当前片段时长 ${(end - start).toFixed(3)} 秒。只执行下列镜头，不复述其他区间，不重新开始完整故事。`,
    refs.size ? '素材标签对应本次请求的实际参考输入；跨镜保持同一人物的脸、发型、服装及同一门店的布局、招牌和商品外观。不要把全部参考图当作同一个背景或拼图。' : '本次没有参考素材，按已确认的文字创作设定与镜头生成；不声称还原真实人物身份、商品包装或门店外观，不虚构参考素材标签。',
    'subject_definitions:',
    ...subjects.map(subject => `${subject.nativeLabel}「${translateNative(subject.title)}」由 ${labels(subject.assetIds)} 定义：${translateNative(subject.description)}。后续镜头仍是同一主体。`),
    ...requestBindings.references.filter(ref => usedVisuals.has(ref.id)).map(ref => `${ref.nativeLabel}：${ROLES[ref.taskRole] || ref.taskRole || (ref.type === 'video' ? '动作、运镜与时序参考' : '已绑定的视觉参考')}；仅用于下列指定镜头。`),
    ...requestBindings.references.filter(ref => usedAudio.has(ref.id)).map(ref => `${ref.nativeLabel}：声音参考；若有新对白，仅参考音色和表达，严格说下列已确认台词，不擅自沿用或改写录音内容。`),
    ...(currentSpeakers.size ? ['global_speakers:', ...[...speakerLabels].filter(([speaker]) => currentSpeakers.has(speaker)).map(([speaker, label]) => `${label}「${speaker}」：全片同一说话者和稳定音色，只说下列明确分配给该角色的台词，不交换角色对白。`)] : []),
    'summary:',
    `[reference generation] Render only ${start.toFixed(3)}–${end.toFixed(3)} seconds of the approved timeline, lasting ${(end-start).toFixed(3)} seconds. Follow the shot-local reference bindings below; do not restart the complete story or add unapproved scenes.`,
    audio ? '音色与说话者在镜头间保持一致；每句台词只说一次，切镜不要重说上一镜。' : '此片段为静音画面，不生成对白、旁白、音乐或声音。',
    audio ? `对白语言：${dialogueLanguage}；保持已确认台词原文，不自行翻译或增删。` : '',
    checked.visualStyle ? `全片画面风格：${translateNative(checked.visualStyle)}` : '',
    checked.continuity ? `全片连续性：${translateNative(checked.continuity)}` : '',
    checked.constraints ? `全片保持与禁止项：${translateNative(checked.constraints)}` : '',
    'retention_analysis:',
    ...subjects.map(subject=>`${subject.nativeLabel}: fully_preserved - keep the approved identity and visual anchors from ${labels(subject.assetIds)}; only perform the state changes assigned to the current shots.`),
    ...requestBindings.references.filter(ref=>usedVisuals.has(ref.id)).map(ref=>`${ref.nativeLabel}: reference guidance applies only to its explicitly bound shots; do not blend unrelated subjects or invent source details.`),
    ...requestBindings.references.filter(ref=>usedAudio.has(ref.id)).map(ref=>`${ref.nativeLabel}: reference - use approved voice timbre and delivery guidance; do not copy or repeat the source recording's words.`),
    'detailed_description:',
  ];
  for (const [index, scene] of scenes.entries()) {
    const sceneStart = Math.max(start, scene.start), sceneEnd = Math.min(end, scene.end);
    const partial = sceneStart > scene.start + EPSILON || sceneEnd < scene.end - EPSILON;
    const supportingIds = scene.supportingAssetIds || [];
    const visualIds = scene.assetIds.filter(id => refs.get(id).type !== 'audio' && !supportingIds.includes(id));
    const heading = index === 0 ? '[Shot 1]' : `[Shot ${index + 1}] At ${timestamp(sceneStart - start)}`;
    lines.push(`${heading} 片段内 ${(sceneStart - start).toFixed(3)}–${(sceneEnd - start).toFixed(3)} 秒：${translateNative(scene.title)}。`);
    lines.push(`画面与动作：${stripDialogue(scene.description, scene, partial)}；景别、机位和运镜：${stripDialogue(scene.camera, scene, partial)}。`);
    lines.push(visualIds.length ? `本镜必须呈现的视觉参考：${labels(visualIds)}。只执行本镜绑定的参考关系。` : '本镜没有指定新的视觉参考，按确认画面执行。');
    if (supportingIds.length) lines.push(`本镜辅助参考：${labels(supportingIds)}；仅校对原稿已指定的服装、陈设与环境细节，不引入新人物、动作、台词或镜头，不把辅助图整幅复制进画面，不据此替换已绑定主体的身份。`);
    if (scene.subjectIds?.length) lines.push(`本镜稳定主体：${scene.subjectIds.map(id => subjectLabels.get(id)).join('、')}。`);
    lines.push(`执行要求：${stripDialogue(scene.prompt, scene, partial)}`);
    if(scene.purpose)lines.push(`本镜叙事目的${scene.beat?`（${scene.beat}）`:''}：${stripDialogue(scene.purpose,scene,partial)}`);
    if(scene.continuityIn)lines.push(`入镜状态：${stripDialogue(scene.continuityIn,scene,partial)}`);
    if(scene.continuityOut)lines.push(`出镜状态与接续：${stripDialogue(scene.continuityOut,scene,partial)}`);
    if (partial) lines.push(`本镜在全片 ${scene.start.toFixed(3)}–${scene.end.toFixed(3)} 秒，当前只执行其中 ${sceneStart.toFixed(3)}–${sceneEnd.toFixed(3)} 秒的接续状态；沿用镜头已进行的动作，不重新演开头。`);
    if (audio && scene.dialogue) {
      if (partial) lines.push('本镜对白横跨片段边界，不能在本段重复完整台词；对白应在上游按当前区间分配或由统一配音合成，本段只保持画面与声音的接续。');
      else lines.push(`本镜确认对白（仅说一次，保持原文）：${scene.speaker ? `${speakerLabels.get(scene.speaker)}「${scene.speaker}」说：` : ''}<d>[${dialogueLanguage}] ${scene.dialogue}</d>`);
    }
    if (audio) {
      const audioIds = [...new Set([...checked.audioAssetIds, ...scene.assetIds.filter(id => refs.get(id).type === 'audio')])];
      if (audioIds.length) lines.push(`本镜声音来源：${labels(audioIds)}。`);
      if (scene.sound) lines.push(`本镜环境音与动作音：${translateNative(scene.sound)}`);
      if (scene.music) lines.push(`本镜背景音乐：${translateNative(scene.music)}`);
    }
  }
  lines.push('overall_soundscape:');
  if(audio){
    const ambience=[withoutDialogue(checked.audioDirections),...scenes.map(scene=>withoutDialogue(scene.sound))].filter(Boolean);
    lines.push(ambience.length?[...new Set(ambience)].join('；'):'Only shot-specified ambience and physical sounds; do not invent source audio.');
  }else lines.push('Silent output. No dialogue, voice-over, ambience or effects.');
  lines.push('non_diegetic_music:');
  const music=audio?[...new Set(scenes.map(scene=>withoutDialogue(scene.music)).filter(Boolean))]:[];
  lines.push(music.length?music.join('；'):'None. Do not add an unapproved background score.');
  return lines.filter(Boolean).join('\n');
}
