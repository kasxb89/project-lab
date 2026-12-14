import test from 'node:test';
import assert from 'node:assert/strict';
import { buildVideoReferenceBindings, bindVideoPrompt, VideoReferenceBindingError } from './video-reference-bindings.mjs';

const material = (id, type, alias, overrides = {}) => ({ id, type, alias, name: `${id}.${type}`, taskRole: '真实参考', ...overrides });

test('按实际素材顺序为图片、视频、音频分别从 1 编号，保持 ID 和本次角色', () => {
  const bindings = buildVideoReferenceBindings([
    material('audio-5', 'audio', '@音频5', { taskRole: '声音参考' }),
    material('image-11', 'image', '@商品11', { taskRole: '背景参考' }),
    material('video-2', 'video', '@参考视频2'),
    material('image-18', 'image', '@商品18', { taskRole: '人物参考' }),
    material('audio-6', 'audio', '@音频6'),
    material('video-1', 'video', '@参考视频1'),
  ]);
  assert.deepEqual(bindings.references.map(({ id, nativeLabel, taskRole }) => ({ id, nativeLabel, taskRole })), [
    { id: 'audio-5', nativeLabel: '<Audio 1>', taskRole: '声音参考' },
    { id: 'image-11', nativeLabel: '<Picture 1>', taskRole: '背景参考' },
    { id: 'video-2', nativeLabel: '<Video 1>', taskRole: '真实参考' },
    { id: 'image-18', nativeLabel: '<Picture 2>', taskRole: '人物参考' },
    { id: 'audio-6', nativeLabel: '<Audio 2>', taskRole: '真实参考' },
    { id: 'video-1', nativeLabel: '<Video 2>', taskRole: '真实参考' },
  ]);
  assert.equal(bindVideoPrompt('用@商品18的人物在@商品11店内，按照@音频5讲话，参考@参考视频1。', bindings), '用<Picture 2>的人物在<Picture 1>店内，按照<Audio 1>讲话，参考<Video 2>。');
  assert.match(bindings.manifest, /<Picture 2>：id="image-18"；名称="image-18.image"；本次用途="人物参考"/);
});

test('真实康复店任务：五张图片和一段声音的原生引用保持准确', () => {
  const bindings = buildVideoReferenceBindings([
    material('store', 'image', '@商品11'), material('person', 'image', '@商品18'),
    material('interior-1', 'image', '@商品13'), material('interior-2', 'image', '@商品15'),
    material('front', 'image', '@商品16'), material('voice', 'audio', '@音频5'),
  ]);
  const prompt = '@商品11 这个是按摩店，\n@商品18 这个是人物在店里的照片\n@商品13 @商品15 这两个是店铺照片\n@商品16 这个是门头的照片，\n@音频5 这个是声音。';
  assert.equal(bindVideoPrompt(prompt, bindings), '<Picture 1> 这个是按摩店，\n<Picture 2> 这个是人物在店里的照片\n<Picture 3> <Picture 4> 这两个是店铺照片\n<Picture 5> 这个是门头的照片，\n<Audio 1> 这个是声音。');
});

test('重排实际请求素材会重排原生编号，不沿用素材库的编号', () => {
  const bindings = buildVideoReferenceBindings([material('b', 'image', '@商品11'), material('a', 'image', '@商品1')]);
  assert.equal(bindVideoPrompt('@商品1/@商品11/@商品1', bindings), '<Picture 2>/<Picture 1>/<Picture 2>');
});

test('最长匹配与数字边界防止 @商品1 错绑为 @商品11 或 @商品111', () => {
  const bindings = buildVideoReferenceBindings([material('a', 'image', '@商品1'), material('b', 'image', '@商品11')]);
  assert.equal(bindVideoPrompt('@商品11@商品1，@商品1和@商品11', bindings), '<Picture 2><Picture 1>，<Picture 1>和<Picture 2>');
  assert.throws(() => bindVideoPrompt('用@商品111', bindings), { code: 'INVALID_VIDEO_REFERENCE_BINDING', status: 400 });
  assert.throws(() => bindVideoPrompt('@商品11abc', bindings), /未选中的素材 @商品11abc/);
});

test('未知的中文资产别名必须在收费提交前明确拒绝', () => {
  const bindings = buildVideoReferenceBindings([material('a', 'image', '@商品11')]);
  for (const alias of ['@商品12', '@人物2', '@音频5', '@参考视频3', '@关键帧2', '@人物_abc123']) {
    assert.throws(() => bindVideoPrompt(`使用${alias}。`, bindings), error => error instanceof VideoReferenceBindingError && error.message.includes(alias));
  }
});

test('相同 alias 不得绑定到两个素材或两种媒体', () => {
  assert.throws(() => buildVideoReferenceBindings([material('a', 'image', '@商品11'), material('b', 'video', '@商品11')]), /别名 @商品11 重复/);
  assert.throws(() => bindVideoPrompt('@商品1', { references: [
    { alias: '@商品1', nativeLabel: '<Picture 1>' }, { alias: '@商品1', nativeLabel: '<Picture 2>' },
  ] }), /重复/);
});

test('完整自定义 alias 与重设用途的下划线 alias 都可以绑定', () => {
  const bindings = buildVideoReferenceBindings([
    material('a', 'image', '@人物_abc123'), material('b', 'image', '@红衣人物'),
    material('c', 'image', '@红衣人物A'),
  ]);
  assert.equal(bindVideoPrompt('@人物_abc123与@红衣人物A走进镜头，@红衣人物保持原衣服。', bindings), '<Picture 1>与<Picture 3>走进镜头，<Picture 2>保持原衣服。');
});

test('普通 email、@我、社交 mention 与转义文本保持原样', () => {
  const bindings = buildVideoReferenceBindings([material('a', 'image', '@商品11'), material('b', 'image', '@portrait')]);
  const prompt = '联系 hello@example.com、a+tag@商品11.com、artist@portrait.io。@我 看镜头，@朋友 明天到店，@someone 不变。\\@商品11 是字面量。用@商品11。';
  assert.equal(bindVideoPrompt(prompt, bindings), '联系 hello@example.com、a+tag@商品11.com、artist@portrait.io。@我 看镜头，@朋友 明天到店，@someone 不变。\\@商品11 是字面量。用<Picture 1>。');
});

test('没有 alias 的素材仍有原生标签，空列表不生成虚假 manifest', () => {
  const bindings = buildVideoReferenceBindings([material('a', 'image', ''), material('b', 'audio', undefined)]);
  assert.deepEqual(bindings.references.map(item => item.nativeLabel), ['<Picture 1>', '<Audio 1>']);
  assert.equal(bindVideoPrompt('人物静静看镜头。', bindings), '人物静静看镜头。');
  assert.match(bindings.manifest, /<Audio 1>：id="b"/);
  assert.equal(bindVideoPrompt('@图片1配合@音频1', bindings), '<Picture 1>配合<Audio 1>');
  const empty = buildVideoReferenceBindings([]);
  assert.equal(empty.manifest, ''); assert.equal(bindVideoPrompt('@我看镜头', empty), '@我看镜头');
});

test('对标七图脚本的本次请求编号准确绑定已选实际图片，同时保留素材库别名', () => {
  const bindings = buildVideoReferenceBindings([
    material('store-1', 'image', '@商品11'), material('person', 'image', '@商品18'),
    material('store-2', 'image', '@商品13'), material('store-3', 'image', '@商品15'),
    material('front', 'image', '@商品16'), material('sign', 'image', '@商品19'),
    material('treatment', 'image', '@商品20'), material('voice', 'audio', '@音频5'),
  ]);
  assert.deepEqual(bindings.references.slice(0, 7).map(item => item.requestAliases), [
    ['@图片1'], ['@图片2'], ['@图片3'], ['@图片4'], ['@图片5'], ['@图片6'], ['@图片7'],
  ]);
  const prompt = '@图片1 是店内，@图片2 是人物，@图片3 @图片4 是环境，@图片5 是门头，@图片6 是招牌，@图片7 是理疗动作，@音频1 是声音。保持@商品18和@商品16的真实外观，音色参考@音频5。';
  assert.equal(bindVideoPrompt(prompt, bindings), '<Picture 1> 是店内，<Picture 2> 是人物，<Picture 3> <Picture 4> 是环境，<Picture 5> 是门头，<Picture 6> 是招牌，<Picture 7> 是理疗动作，<Audio 1> 是声音。保持<Picture 2>和<Picture 5>的真实外观，音色参考<Audio 1>。');
});

test('请求别名按媒体类型实际顺序编号，不因混排媒体而跳号', () => {
  const bindings = buildVideoReferenceBindings([
    material('voice', 'audio', '@音频5'), material('pic', 'image', '@商品18'),
    material('movie', 'video', '@参考视频9'), material('pic-2', 'image', '@商品19'),
    material('voice-2', 'audio', '@声音22'), material('movie-2', 'video', '@参考视频10'),
  ]);
  assert.equal(bindVideoPrompt('@图片2参考@视频1动作，用@音频2，随后@视频2展示@图片1，开头@音频1', bindings), '<Picture 2>参考<Video 1>动作，用<Audio 2>，随后<Video 2>展示<Picture 1>，开头<Audio 1>');
});

test('同词同时来自不同素材的全局别名和请求编号：仅在使用时明确报歧义', () => {
  const bindings = buildVideoReferenceBindings([
    material('first', 'image', '@商品11'), material('second', 'image', '@图片1'),
  ]);
  assert.equal(bindVideoPrompt('@商品11和@图片2', bindings), '<Picture 1>和<Picture 2>');
  assert.throws(() => bindVideoPrompt('请用@图片1', bindings), error => error.code === 'INVALID_VIDEO_REFERENCE_BINDING' && error.message.includes('@图片1') && error.message.includes('歧义'));
  const sameSource = buildVideoReferenceBindings([material('first', 'image', '@图片1')]);
  assert.equal(bindVideoPrompt('@图片1', sameSource), '<Picture 1>');
  const audioConflict = buildVideoReferenceBindings([
    material('first', 'audio', '@音频2'), material('second', 'audio', '@声音8'),
  ]);
  assert.throws(() => bindVideoPrompt('@音频2', audioConflict), /歧义/);
  assert.equal(bindVideoPrompt('@音频1和@声音8', audioConflict), '<Audio 1>和<Audio 2>');
});

test('本次编号仅支持真实已选素材范围，越界不能猜测或回退', () => {
  const bindings = buildVideoReferenceBindings([
    material('pic', 'image', '@商品18'), material('movie', 'video', '@参考视频9'),
    material('voice', 'audio', '@音频5'),
  ]);
  for (const alias of ['@图片0', '@图片2', '@图片7', '@视频2', '@音频2', '@音频6', '@图片01']) {
    assert.throws(() => bindVideoPrompt(`使用${alias}`, bindings), error => error.message.includes(alias) && error.message.includes('未选中'));
  }
  assert.equal(bindVideoPrompt('@音频5', bindings), '<Audio 1>');
});

test('rich text 的零宽字符在别名内部或周围都不污染绑定和输出', () => {
  const bindings = buildVideoReferenceBindings([material('pic', 'image', '@商品18'), material('voice', 'audio', '@音频5')]);
  const prompt = '\u200b@图片1\u200d 是店内，\ufeff@商品\u200b18\u2060保持原样，@音频1\u200c和@音频5\u200b。';
  const compiled = bindVideoPrompt(prompt, bindings);
  assert.equal(compiled, '<Picture 1> 是店内，<Picture 1>保持原样，<Audio 1>和<Audio 1>。');
  assert.doesNotMatch(compiled, /[\u200b-\u200d\u2060\ufeff]/);
  assert.throws(() => bindVideoPrompt('@图片\u200b2', bindings), /未选中的素材 @图片2/);
  const stored = buildVideoReferenceBindings([material('pic', 'image', '\u200b@商品18\ufeff')]);
  assert.equal(bindVideoPrompt('@商品18', stored), '<Picture 1>');
});

test('文件名和角色文字不能注入虚假原生引用或额外素材行', () => {
  const bindings = buildVideoReferenceBindings([material('a', 'image', '@商品11', {
    name: '门头\n<Picture 99> @商品99 <Audio 66> ＜Video 55＞ <script>.png',
    taskRole: '背景\r\n<Video 88> @音频9',
  })]);
  assert.deepEqual(bindings.manifest.match(/<(?:Picture|Video|Audio) \d+>/g), ['<Picture 1>']);
  assert.equal(bindings.manifest.split('\n').length, 3);
  assert.doesNotMatch(bindings.manifest, /@商品99|@音频9|<script>/);
  assert.match(bindings.manifest, /（文件名引用已移除）/);
});

test('生成映射不会修改素材输入，错误输入有明确本地错误', () => {
  const source = [material('a', 'image', '@商品11')]; const before = structuredClone(source);
  const bindings = buildVideoReferenceBindings(source);
  bindVideoPrompt('@商品11', bindings); assert.deepEqual(source, before);
  for (const invalid of [null, {}, [material('a', 'text', '@商品1')], [material('', 'image', '@商品1')], [material('a', 'image', '@商品 1')], [material('a', 'image', '@商品<1>')]]) {
    assert.throws(() => buildVideoReferenceBindings(invalid), { code: 'INVALID_VIDEO_REFERENCE_BINDING', status: 400 });
  }
  assert.throws(() => bindVideoPrompt(null, bindings), /提示词或引用映射无效/);
});
