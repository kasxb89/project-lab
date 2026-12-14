/** Shared image workflows: the browser explains the same contract the executor validates. */
const requirement = (role, label, min = 1, max = 9) => ({ role, label, min, max });
const skill = (id, name, category, description, defaultPrompt, requirements, extras = {}) => Object.freeze({ id, name, category, description, defaultPrompt, requirements, canvasOnly: false, ...extras });
export const IMAGE_SKILLS = Object.freeze([
  skill('face-three-view', '脸部三视图', '人物', '生成正脸、侧脸、半侧脸参考', '以人物参考为唯一身份依据，生成白底脸部三视图：正脸、标准侧脸、半侧脸。三格同一人物、相同发型和肤色，清晰自然光，保持面部比例与身份特征。', [requirement('person', '人物参考')]),
  skill('person-four-view', '人物四视图', '人物', '生成全身三视角与脸部特写', '生成同一人物的四格参考图：全身正面、全身侧面、全身背面、脸部正面特写。白色背景、统一比例和服饰，三张全身图完整显示头顶和脚部，第四格清晰显示脸部。不得把四视图画成四张全身。', [requirement('person', '人物参考')]),
  skill('model-face-swap', '模特换脸', '人物', '一键替换面部与发型', '仅把原始模特图中的面部和发型替换为人物身份参考。保留原图身体姿势、衣服、背景、构图、商品和光线，让面部与脖颈自然衔接，身份以人物参考为准。', [requirement('reference', '待换脸的模特图片', 1, 1), requirement('person', '目标人物身份参考')]),
  skill('face-fusion', '人脸融合', '人物', '融合两张人物参考图', '结合两张人物参考的脸部特征，生成一个自然可信的新人物。分别吸收两人的骨相与五官特征，肤色和光线一致，不制作左右拼接脸，不直接复制其中任何一人。', [requirement('person', '两张人物参考', 2, 2)]),
  skill('garment-on-person', '服装上身', '商品', '替换模特身上的服装衣物', '将商品参考中的服装穿到人物参考身上，人物脸部、身体比例和姿势保持不变。服装结构、款式、纹理、图案、颜色和标识严格依据商品图，布料褶皱与穿着透视自然。', [requirement('product', '服装商品图'), requirement('person', '模特人物图')]),
  skill('product-in-use', '商品使用', '商品', '生成真人试用与使用场景', '生成真人实际使用商品的自然场景。商品外形、包装、材质、标识、大小比例严格参照商品图，人物动作符合使用逻辑，手部与接触关系合理，不虚构商品疗效或功能。', [requirement('product', '商品参考图')]),
  skill('product-white-background', '商品白底图', '商品', '白底商品图与多角度资产', '提取参考商品并生成干净白底商业产品图，保留商品本身结构、材质、颜色、包装文字与标识，消除原背景杂物，边缘完整，柔和真实接地阴影，不添加道具和营销文案。', [requirement('product', '商品参考图')]),
  skill('garment-redesign', '服装改款', '商品', '调整服装款式与设计', '以服装商品图为基础，仅修改用户明确指定的设计部位。未指定的版型、面料、颜色、图案和标识保持一致，给出可制作的服装成品效果，避免随意改动。', [requirement('product', '待改款服装图')], { needsInstruction: true, instructionLabel: '请说明要修改的服装部位和设计' }),
  skill('person-in-scene', '人物入景', '场景', '将人物融入参考场景', '把人物参考融入背景参考场景，身份、服饰和发型保持一致，背景布局与关键物体保持原样，匹配场景光线、透视、比例和阴影，人物与地面自然接触。', [requirement('person', '人物参考图'), requirement('background', '目标场景图')]),
  skill('photoreal-person', '人物真人感', '增强', '改善人物质感与光影', '提升人物参考的照片真实感，保留原人物身份、表情、发型、服装和姿势，修正塑料皮肤、异常纹理、光影和细节。保留自然皮肤纹理，避免过度磨皮，不美化成另一个人。', [requirement('person', '待增强的人物图')]),
  skill('image-refine', '图片精修', '增强', '修复画质、光影和清晰度', '精修原始参考图片，保持主体、结构、构图、身份、颜色和文字内容，改善细节、边缘、光线、噪声与清晰度，不增加物品，不重绘成无关画面。', [requirement('reference', '待精修图片')]),
  skill('script-storyboard', '脚本故事版', '脚本', '根据脚本和素材生成产品故事分镜图', '根据用户脚本生成顺序明确的故事分镜拼图，每格对应一个镜头，保持同一人物、商品和视觉风格。逐格遵循脚本动作和运镜，用简单镜号标明顺序，不能擅自增加商品功效。', [], { canvasOnly: true, needsInstruction: true, instructionLabel: '请提供要转为分镜的脚本' }),
  skill('replace-storyboard', '一键替换分镜', '脚本', '保留参考分镜构图，替换人货场元素', '以原始分镜为构图和动作基准，按照商品、人物、背景参考替换指定元素。保留原镜的景别、位置、姿势、运镜意图与节奏，只替换有对应参考的元素，未指定元素保持原样。', [requirement('reference', '原始分镜图')], { canvasOnly: true, replacementRequired: true }),
  skill('video-first-frame', '视频参考首帧', '脚本', '生成适合图生视频的超真实首帧', '生成一张适合图生视频的真实摄影首帧，使用参考的主体身份、商品结构和场景。动作位于开始位置，主体完整、无遮挡、边缘清晰，留出动作与运镜空间，不生成拼图、重复主体或多时刻画面。', [requirement('reference', '构图或首帧参考')], { canvasOnly: true }),
  skill('product-consistency', '产品一致性', '增强', '锁定产品结构、材质、包装和比例', '修正原始场景中的商品，使其与商品参考完全保持结构、形状、颜色、材质、包装、标识和比例一致。保留场景构图、人物、动作和光线，只纠正商品差异，不创造新标识或无依据的文字。', [requirement('product', '标准商品图'), requirement('reference', '待修正场景图')], { canvasOnly: true }),
]);
const aliases = {
  '商品服装上身': '服装上身', '增强人物真人感': '人物真人感', '人物三视图': '脸部三视图',
  'character-face-turnaround': '脸部三视图', 'character-fullbody-sheet': '人物四视图',
  'change-face': '模特换脸', 'dual-face-fusion': '人脸融合', 'change-cloth': '服装上身',
  'model-product-try-on': '商品使用', 'element-replace': '服装改款',
  'background-change': '人物入景', 'portrait-realism-enhance': '人物真人感', 'product-refine': '图片精修',
};
export function getImageSkill(value) { return IMAGE_SKILLS.find(item => item.id === value || item.name === (aliases[value] || value)); }
export function imageAssetRole(asset, roles = {}) { return roles[asset.id] || (['product', 'person', 'background'].includes(asset.kind) ? asset.kind : 'reference'); }
export function imageSkillErrors(value, assets = [], roles = {}, prompt = '') {
  if (!value) return [];
  const item = getImageSkill(value); if (!item) return ['图片技能不支持，请重新选择'];
  const errors = item.requirements.flatMap(req => { const count = assets.filter(asset => imageAssetRole(asset, roles) === req.role).length; return count < req.min ? [`${item.name}需要${req.label}${req.min > 1 ? ` ${req.min} 张` : ''}，请添加并指定素材用途`] : count > req.max ? [`${req.label}最多 ${req.max} 张，请移除多余参考`] : []; });
  if (item.needsInstruction && !String(prompt).trim()) errors.push(item.instructionLabel);
  if (item.replacementRequired && !assets.some(asset => ['product', 'person', 'background'].includes(imageAssetRole(asset, roles)))) errors.push('请选择至少一个要替换的商品、人物或背景素材');
  return errors;
}
export function buildImageSkillPrompt(value, prompt = '', assets = [], roles = {}) {
  const item = getImageSkill(value);
  return [item ? `图片技能：${item.name}\n${item.defaultPrompt}` : '', String(prompt).trim() ? `用户补充说明：${String(prompt).trim()}` : '', ...assets.map((asset, index) => `参考图${index + 1}（${({ product: '商品', person: '人物身份', background: '目标背景', reference: '原始图片' })[imageAssetRole(asset, roles)] || '参考'}）：${asset.alias || ''}「${asset.name}」。`)].filter(Boolean).join('\n');
}
