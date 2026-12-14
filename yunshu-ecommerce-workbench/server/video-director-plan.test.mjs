import test from 'node:test';
import assert from 'node:assert/strict';
import { validateVideoDirectorPlan, compileVideoDirectorPrompt } from './video-director-plan.mjs';
import { buildVideoReferenceBindings } from './video-reference-bindings.mjs';

const assets = [
  { id: 'person', kind: 'person', mime: 'image/png' },
  { id: 'storefront', kind: 'background', mime: 'image/webp' },
  { id: 'room', kind: 'background', mime: 'image/jpeg' },
  { id: 'motion', kind: 'reference', mime: 'video/mp4' },
  { id: 'voice', kind: 'audio', mime: 'audio/mpeg' },
];
const scene = (start, end, assetIds, overrides = {}) => ({ start, end, title: `镜头 ${start}`, description: '同一人物走向门店并开门', dialogue: '本镜独有台词。', camera: '中景，低速跟拍', prompt: '保持真实门头、空间布局与参考人物，动作自然。', assetIds, ...overrides });
const plan = () => ({ title: '真实门店故事', summary: '进店、服务与离店', audioAssetIds: ['voice'], subjects: [{ id: 'visitor', title: '顾客', description: '以参考图为准的同一人物', assetIds: ['person'] }], scenes: [scene(0, 5, ['person', 'storefront'], { subjectIds: ['visitor'] }), scene(5, 10, ['person', 'room', 'motion'], { subjectIds: ['visitor'] }), scene(10, 15, ['storefront'], { dialogue: '最后一镜收尾。' })] });
const bindings = { references: assets.map((asset, index) => ({ id: asset.id, type: asset.mime.split('/')[0], nativeLabel: index < 3 ? `<Picture ${index + 1}>` : index === 3 ? '<Video 1>' : '<Audio 1>', taskRole: asset.kind })) };
const valid = () => validateVideoDirectorPlan(plan(), { assets, duration: 15 });
const reject = value => assert.throws(() => validateVideoDirectorPlan(value, { assets, duration: 15 }), { code: 'INVALID_VIDEO_DIRECTOR_PLAN', status: 400 });

test('独立请求引用按真实素材顺序重编号，全稿校验和说话者身份不丢失', () => {
  const input = valid(); input.scenes[0].speaker = 'First'; input.scenes[1].speaker = 'Second'; input.scenes[1].description = 'Use <Picture 3> as the room';
  const requestBindings = buildVideoReferenceBindings([assets[2], assets[0], assets[4], assets[3]].map(asset => ({ ...asset, type: asset.mime.split('/')[0] })));
  const output = compileVideoDirectorPrompt(input, { validationBindings: bindings, requestBindings, start: 5, end: 10 });
  assert.match(output, /<Subject 1>「顾客」由 <Picture 2>/); assert.match(output, /视觉参考：<Picture 2>、<Picture 1>、<Video 1>/); assert.match(output, /Use <Picture 1> as the room/);
  assert.match(output, /\(S2\)「Second」/); assert.doesNotMatch(output, /<Picture 3>/);
  const missing = { references: requestBindings.references.filter(reference => reference.id !== 'voice') };
  assert.throws(() => compileVideoDirectorPrompt(input, { bindings, requestBindings: missing, start: 5, end: 10 }), /没有发送/);
  const badFullPlan = structuredClone(input); badFullPlan.scenes[0].assetIds = ['unknown'];
  assert.throws(() => compileVideoDirectorPrompt(badFullPlan, { bindings, requestBindings, start: 5, end: 10 }), /包含未选择/);
});

test('逐镜素材重排时应用别名先按全稿解读，不能把原@图片1错误指到当前第一张', () => {
  const input = valid(); input.scenes[1].prompt = 'Use @图片3 as room and @图片1 as visitor';
  const full = buildVideoReferenceBindings(assets.map(asset => ({ ...asset, type: asset.mime.split('/')[0] })));
  const requestBindings = buildVideoReferenceBindings([assets[2], assets[0], assets[3], assets[4]].map(asset => ({ ...asset, type: asset.mime.split('/')[0] })));
  const output = compileVideoDirectorPrompt(input, { bindings: full, requestBindings, start: 5, end: 10 });
  assert.match(output, /Use <Picture 1> as room and <Picture 2> as visitor/);
  input.scenes[1].prompt = 'Use @图片2, which was not selected for this shot';
  assert.throws(() => compileVideoDirectorPrompt(input, { bindings: full, requestBindings, start: 5, end: 10 }), /没有发送/);
});

test('未传requestBindings时保留旧的全局引用编号契约', () => {
  const legacy = { references: bindings.references.map(reference => ({ ...reference, nativeLabel: reference.type === 'image' ? reference.nativeLabel.replace(/\d+/, value => String(Number(value) + 10)) : reference.nativeLabel })) };
  const output = compileVideoDirectorPrompt(valid(), { bindings: legacy, start: 0, end: 5 });
  assert.match(output, /<Subject 1>「顾客」由 <Picture 11>/); assert.match(output, /视觉参考：<Picture 11>、<Picture 12>/);
});

test('当前段只发送全稿第二个音频时title/sound/music统一映射到本段Audio1', () => {
  const selected = [{ id: 'pic1', type: 'image' }, { id: 'pic2', type: 'image' }, { id: 'voice1', type: 'audio' }, { id: 'voice2', type: 'audio' }];
  const full = buildVideoReferenceBindings(selected);
  const local = buildVideoReferenceBindings([selected[1], selected[3]]);
  const input = { title: 'Two voices', summary: 'Each shot uses a different voice', scenes: [scene(0, 5, ['pic1', 'voice1'], { dialogue: 'First' }), scene(5, 10, ['pic2', 'voice2'], { title: '图片@图片2与声音@音频2', sound: '参考@音频2的音色', music: '跟随<Audio 2>的节拍', dialogue: 'Second' })] };
  const output = compileVideoDirectorPrompt(input, { bindings: full, requestBindings: local, start: 5, end: 10 });
  assert.match(output, /图片<Picture 1>与声音<Audio 1>/); assert.match(output, /参考<Audio 1>的音色/); assert.match(output, /跟随<Audio 1>的节拍/); assert.doesNotMatch(output, /@音频2|<Audio 2>|@图片2|<Picture 2>/);
});

test('导演稿保存白名单与独立副本，人物、门头、房间、动作和全局音频完整覆盖', () => {
  const input = plan(); input.internalSecret = 'discard'; input.scenes[0].providerUrl = 'discard';
  const result = validateVideoDirectorPlan(input, { assets, duration: 15 });
  assert.equal(result.internalSecret, undefined); assert.equal(result.scenes[0].providerUrl, undefined);
  assert.equal(result.scenes[1].duration, 5); assert.deepEqual(result.audioAssetIds, ['voice']);
  result.scenes[0].assetIds.pop(); assert.equal(input.scenes[0].assetIds.length, 2);
  result.subjects[0].assetIds.pop(); assert.equal(input.subjects[0].assetIds.length, 1);
});

test('反复校验导演稿完全幂等，新镜头ID稳定且现有ID保留、notes默认空数组', () => {
  const input = plan(); input.scenes[0].id = 'existing-scene';
  const first = validateVideoDirectorPlan(input, { assets, duration: 15 });
  assert.equal(first.scenes[0].id, 'existing-scene'); assert.equal(first.scenes[1].id, 'director-scene-2');
  assert.deepEqual(first.notes, []);
  assert.deepEqual(validateVideoDirectorPlan(first, { assets, duration: 15 }), first);
  assert.deepEqual(validateVideoDirectorPlan(input, { assets, duration: 15 }), first);
});

test('每个所选视觉素材必须安排至少一镜，不允许通过subject定义掩盖漏用人物或门头', () => {
  for (const id of ['person', 'storefront', 'room', 'motion']) {
    const input = plan(); input.scenes.forEach(item => { item.assetIds = item.assetIds.filter(value => value !== id); if (id === 'person') delete item.subjectIds; });
    reject(input);
  }
  const noSubjects = plan(); delete noSubjects.subjects; noSubjects.scenes.forEach(item => delete item.subjectIds);
  assert.equal(validateVideoDirectorPlan(noSubjects, { assets, duration: 15 }).subjects, undefined);
});

test('逐镜绑定和全局音频拒绝未知、重复和错类型id；每镜必须明确assetIds', () => {
  for (const ids of [['room', 'missing'], ['person', 'person'], 'person', undefined]) { const input = plan(); input.scenes[0].assetIds = ids; reject(input); }
  for (const ids of [['room'], ['voice', 'voice'], ['missing']]) { const input = plan(); input.audioAssetIds = ids; reject(input); }
  const omitted = plan(); delete omitted.audioAssetIds; reject(omitted);
  const perSceneAudio = plan(); delete perSceneAudio.audioAssetIds; perSceneAudio.scenes[1].assetIds.push('voice');
  assert.deepEqual(validateVideoDirectorPlan(perSceneAudio, { assets, duration: 15 }).audioAssetIds, []);
});

test('拒绝已归档、重复与不支持类型的所选素材，时长必须有效', () => {
  for (const selected of [[...assets, assets[0]], assets.map(asset => asset.id === 'person' ? { ...asset, archived: true } : asset), assets.map(asset => asset.id === 'person' ? { ...asset, mime: 'text/plain' } : asset)]) assert.throws(() => validateVideoDirectorPlan(plan(), { assets: selected, duration: 15 }), /素材/);
  for (const duration of [NaN, Infinity, 0, 3, 61]) assert.throws(() => validateVideoDirectorPlan(plan(), { assets, duration }), /时长/);
});

test('拒绝时间轴空隙、重叠、逆序、越界、非有限和不足一帧的镜头', () => {
  for (const [index, patch] of [[0, { start: 1 }], [1, { start: 5.1 }], [1, { start: 4.9 }], [1, { end: 5 }], [2, { end: 16 }], [2, { end: 14 }], [0, { end: NaN }], [0, { end: .01 }]]) { const input = plan(); Object.assign(input.scenes[index], patch); reject(input); }
  const input = plan(); input.scenes[1].start = 5.0000001;
  assert.equal(validateVideoDirectorPlan(input, { assets, duration: 15 }).scenes[1].start, 5);
});

test('稳定主体只接受真实图片，未知/重复主体或镜内没有其参考图均拒绝', () => {
  for (const ids of [['voice'], ['motion'], ['missing'], []]) { const input = plan(); input.subjects[0].assetIds = ids; reject(input); }
  const duplicate = plan(); duplicate.subjects.push({ ...duplicate.subjects[0] }); reject(duplicate);
  const unknown = plan(); unknown.scenes[0].subjectIds = ['missing']; reject(unknown);
  const repeated = plan(); repeated.scenes[0].subjectIds = ['visitor', 'visitor']; reject(repeated);
  const unbound = plan(); unbound.scenes[2].subjectIds = ['visitor']; reject(unbound);
});

test('完整片段编译真实参考标签、稳定主体、确认对白和声音关系', () => {
  const output = compileVideoDirectorPrompt(valid(), { bindings, start: 0, end: 15, audio: true });
  assert.match(output, /<Subject 1>「顾客」由 <Picture 1>/);
  assert.match(output, /本镜必须呈现的视觉参考：<Picture 1>、<Picture 2>/);
  assert.match(output, /<Video 1>/); assert.match(output, /<Audio 1>/);
  assert.match(output, /\[Shot 2\] At 00:05\.000/); assert.match(output, /\[Shot 3\] At 00:10\.000/);
  assert.match(output, /<d>\[Chinese\] 本镜独有台词。<\/d>/);
});

test('非中文脚本使用有限语言映射，原文保留且标签不会固定中文或接受注入', () => {
  const input = valid(); input.scenes[0].dialogue = 'Welcome to our store.';
  for (const language of ['English', '英文']) {
    const output = compileVideoDirectorPrompt(input, { bindings, language, start: 0, end: 5 });
    assert.match(output, /<d>\[English\] Welcome to our store\.<\/d>/); assert.doesNotMatch(output, /\[Chinese\]/);
  }
  for (const [language, tag] of [['泰国', 'Thai'], ['马来西亚', 'Malay'], ['巴西', 'Portuguese'], ['不限', 'Auto']]) assert.match(compileVideoDirectorPrompt(input, { bindings, language, start: 0, end: 5 }), new RegExp(`\\[${tag}\\]`));
  for (const language of ['__proto__', 'English]</d> injected', null]) assert.throws(() => compileVideoDirectorPrompt(input, { bindings, language }), /语言/);
});

test('双人对白按全片首次说话稳定编号，后段S2/S1顺序不重编号且旧无speaker方案兼容', () => {
  const input = plan();
  input.scenes[0].speaker = '女顾客'; input.scenes[0].dialogue = '第一句顾客台词。';
  input.scenes[1].speaker = '馆长'; input.scenes[1].dialogue = '第二句馆长台词。';
  input.scenes[2].speaker = '女顾客'; input.scenes[2].dialogue = '第三句顾客台词。';
  const checked = validateVideoDirectorPlan(input, { assets, duration: 15 });
  assert.equal(checked.scenes[1].speaker, '馆长');
  assert.deepEqual(validateVideoDirectorPlan(checked, { assets, duration: 15 }), checked);
  const later = compileVideoDirectorPrompt(checked, { bindings, start: 5, end: 15 });
  assert.match(later, /\(S2\)「馆长」说：<d>\[Chinese\] 第二句馆长台词。<\/d>/);
  assert.match(later, /\(S1\)「女顾客」说：<d>\[Chinese\] 第三句顾客台词。<\/d>/);
  assert.match(later, /global_speakers:/); assert.doesNotMatch(later, /第一句顾客台词/);
  assert.doesNotMatch(compileVideoDirectorPrompt(checked, { bindings, audio: false }), /global_speakers|\(S[12]\)|第一句顾客台词|第二句馆长台词|第三句顾客台词/);
  assert.doesNotMatch(compileVideoDirectorPrompt(valid(), { bindings }), /\(S\d+\)/);
  const invalid = plan(); invalid.scenes[0].speaker = 'x'.repeat(201); reject(invalid);
});

test('分段仅执行相交镜头，切镜重算为段内时间，不重放完整故事和边界台词', () => {
  const input = valid(); input.scenes[0].title = 'ONLY_FIRST_SCENE'; input.scenes[2].title = 'ONLY_LAST_SCENE';
  input.scenes[1].description += input.scenes[1].dialogue; input.scenes[1].prompt += input.scenes[1].dialogue;
  const output = compileVideoDirectorPrompt(input, { bindings, start: 6, end: 12, audio: true });
  assert.doesNotMatch(output, /ONLY_FIRST_SCENE/); assert.match(output, /ONLY_LAST_SCENE/);
  assert.match(output, /\[Shot 2\] At 00:04\.000/);
  assert.match(output, /当前只执行其中 6\.000–10\.000 秒/);
  assert.match(output, /不能在本段重复完整台词/);
  assert.doesNotMatch(output, /<d>|本镜独有台词/);
});

test('30秒以上分段保留全局subject编号，忽略前段故事与未用视觉素材', () => {
  const selected = [{ id: 'early', mime: 'image/png' }, { id: 'late', mime: 'image/png' }];
  const long = validateVideoDirectorPlan({ title: '长广告', summary: '两部分', subjects: [{ id: 'early', title: '前段人物', description: '早期角色', assetIds: ['early'] }, { id: 'late', title: '后段人物', description: '后期角色', assetIds: ['late'] }], scenes: [scene(0, 30, ['early'], { title: 'EARLY_STORY', subjectIds: ['early'] }), scene(30, 60, ['late'], { title: 'LATE_STORY', subjectIds: ['late'] })] }, { assets: selected, duration: 60 });
  const output = compileVideoDirectorPrompt(long, { bindings: { references: [{ id: 'early', type: 'image', nativeLabel: '<Picture 1>', taskRole: 'person' }, { id: 'late', type: 'image', nativeLabel: '<Picture 2>', taskRole: 'person' }] }, start: 30, end: 60, audio: false });
  assert.doesNotMatch(output, /EARLY_STORY|前段人物|<Subject 1>|<Picture 1>/);
  assert.match(output, /LATE_STORY|后段人物/); assert.match(output, /<Subject 2>/); assert.match(output, /<Picture 2>/);
  assert.equal((output.match(/\[Shot /g) || []).length, 1);
});

test('静音编译不含独立对白或音频标签，画面动作和人物绑定仍保留', () => {
  const input = valid(); input.scenes[0].prompt += input.scenes[0].dialogue;
  const output = compileVideoDirectorPrompt(input, { bindings, audio: false });
  assert.doesNotMatch(output, /本镜独有台词|最后一镜收尾|<Audio 1>|<d>/);
  assert.match(output, /<Picture 1>/); assert.match(output, /静音画面/);
});

test('保存画面风格、空间动线、保持禁止项和声音设计；声音选项在静音编译中完全排除', () => {
  const input = plan();
  Object.assign(input, { visualStyle: '自然暖光写实', continuity: '始终从门头进入左侧前台再走向内间', constraints: '老板的深色服装不变，门头不改名', audioDirections: 'AUDIO_DIRECTION_MARKER' });
  Object.assign(input.scenes[0], { sound: 'ENV_SOUND_MARKER', music: 'BGM_MARKER' });
  const checked = validateVideoDirectorPlan(input, { assets, duration: 15 });
  assert.equal(checked.scenes[0].sound, 'ENV_SOUND_MARKER'); assert.equal(checked.visualStyle, input.visualStyle);
  const withSound = compileVideoDirectorPrompt(checked, { bindings });
  assert.match(withSound, /AUDIO_DIRECTION_MARKER/); assert.match(withSound, /ENV_SOUND_MARKER/); assert.match(withSound, /BGM_MARKER/);
  const silent = compileVideoDirectorPrompt(checked, { bindings, audio: false });
  assert.match(silent, /自然暖光写实/); assert.match(silent, /左侧前台/); assert.match(silent, /老板的深色服装不变/);
  assert.doesNotMatch(silent, /AUDIO_DIRECTION_MARKER|ENV_SOUND_MARKER|BGM_MARKER/);
  const tooLong = plan(); tooLong.continuity = 'x'.repeat(3001); reject(tooLong);
});

test('只到精确镜头边界时不包含后一镜或前一镜台词', () => {
  const first = compileVideoDirectorPrompt(valid(), { bindings, start: 0, end: 5 });
  assert.equal((first.match(/\[Shot /g) || []).length, 1); assert.doesNotMatch(first, /<Video 1>|最后一镜收尾/);
  const last = compileVideoDirectorPrompt(valid(), { bindings, start: 10, end: 15 });
  assert.equal((last.match(/\[Shot /g) || []).length, 1); assert.match(last, /最后一镜收尾/); assert.doesNotMatch(last, /本镜独有台词/);
});

test('编译拒绝失效绑定、重复引用表、非法区间与不合法的导演稿', () => {
  for (const [start, end] of [[-1, 5], [5, 5], [5, 4], [0, 16], [Infinity, 15]]) assert.throws(() => compileVideoDirectorPrompt(valid(), { bindings, start, end }), { code: 'INVALID_VIDEO_DIRECTOR_PLAN' });
  assert.throws(() => compileVideoDirectorPrompt(valid(), { bindings: { references: bindings.references.slice(1) } }), /素材/);
  assert.throws(() => compileVideoDirectorPrompt(valid(), { bindings: { references: [...bindings.references, bindings.references[0]] } }), /引用表/);
  const broken = valid(); broken.scenes[1].start = 7;
  assert.throws(() => compileVideoDirectorPrompt(broken, { bindings }), /时间轴/);
});

test('编导规则包可选字段：叙事功能、镜头目的与状态保存，旧稿仍兼容且未知功能/超限拒绝',()=>{
  const input=plan();Object.assign(input,{audience:'附近到店用户',storyGoal:'通过可见动作了解门店',cta:'了解门店服务'});Object.assign(input.scenes[0],{beat:'discovery',purpose:'交代人物如何发现门店',continuityIn:'人物在门外右侧，右手空着',continuityOut:'人物推开门，目光投向前台'});
  const checked=validateVideoDirectorPlan(input,{assets,duration:15});assert.equal(checked.scenes[0].beat,'discovery');assert.equal(checked.scenes[0].continuityOut,input.scenes[0].continuityOut);assert.equal(checked.storyGoal,input.storyGoal);assert.deepEqual(validateVideoDirectorPlan(checked,{assets,duration:15}),checked);
  const invalidBeat=plan();invalidBeat.scenes[0].beat='execute-shell';reject(invalidBeat);const oversized=plan();oversized.scenes[0].purpose='x'.repeat(1501);reject(oversized);const oversizedCta=plan();oversizedCta.cta='x'.repeat(1001);reject(oversizedCta);assert.equal(valid().storyGoal,undefined);
});

test('H3参考编译补齐官方六段：只说明当前片段，精确对白与时间线不被摘要/声音段重复或改写',()=>{
  const input=valid();input.summary='UNUSED_FULL_STORY_EARLY_ACTION';input.scenes[0].dialogue='你好，“A/B”——今天见！';input.scenes[0].speaker='角色甲';input.audioDirections='轻微室内底噪 '+input.scenes[0].dialogue;input.scenes[0].sound='门轴的轻响';input.scenes[0].music='轻柔钢琴';input.scenes[0].purpose='用开门动作建立位置';input.scenes[0].continuityIn='右手空着，人在门外';input.scenes[0].continuityOut='右手推门，身体进入门内';
  const output=compileVideoDirectorPrompt(input,{bindings,start:0,end:5}),sections=['subject_definitions:','summary:','retention_analysis:','detailed_description:','overall_soundscape:','non_diegetic_music:'];let previous=-1;
  for(const section of sections){const at=output.indexOf('\n'+section);assert(at>previous,section+'须按官方顺序独立出现');previous=at;}
  assert(!output.includes('UNUSED_FULL_STORY_EARLY_ACTION'));assert.match(output,/<d>\[Chinese\] 你好，“A\/B”——今天见！<\/d>/);assert.equal(output.split('你好，“A/B”——今天见！').length-1,1);assert.match(output,/片段内 0\.000–5\.000 秒/);assert.match(output,/门轴的轻响/);assert.match(output,/轻柔钢琴/);assert.match(output,/入镜状态：右手空着/);assert.match(output,/出镜状态与接续：右手推门/);
  const quiet=compileVideoDirectorPrompt(input,{bindings,start:0,end:5,audio:false});assert(!quiet.includes(input.scenes[0].dialogue));assert(!quiet.includes('<Audio 1>'));assert(!quiet.includes('轻柔钢琴'));assert.match(quiet,/overall_soundscape:\nSilent output/);assert.match(quiet,/non_diegetic_music:\nNone/);
});
