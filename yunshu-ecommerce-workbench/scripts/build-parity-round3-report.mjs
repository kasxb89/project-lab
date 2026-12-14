import { readFile, writeFile, stat, readdir, access } from 'node:fs/promises';
import { join, resolve } from 'node:path';

// Evidence-only report: it never calls a provider, browser, or application API.
const root = resolve('.');
const directory = join(root, 'verification/parity-round3-2026-10-21');
const mainflow = join(root, 'verification/live-mainflow-2026-10-21');
const i2i = join(root, 'verification/live-i2i-deepseek-2026-10-21');
const exists = async path => access(path).then(() => true, () => false);
const readJson = async (path, fallback = null) => {
  if (!await exists(path)) return fallback;
  return JSON.parse(await readFile(path, 'utf8'));
};
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const screenshotSize = async path => {
  const bytes = await readFile(path);
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  // Browser screenshot bytes may be JPEG despite a historical .png filename.
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let position = 2;
    while (position + 4 < bytes.length) {
      if (bytes[position++] !== 0xff) continue;
      while (bytes[position] === 0xff) position++;
      const marker = bytes[position++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      const length = bytes.readUInt16BE(position);
      if (length < 2 || position + length > bytes.length) break;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) return { width: bytes.readUInt16BE(position + 5), height: bytes.readUInt16BE(position + 3) };
      position += length;
    }
  }
  throw new Error(`Unsupported or invalid screenshot evidence: ${path}`);
};
const testSummary = async file => {
  const path = join(directory, file);
  if (!await exists(path)) return null;
  const log = await readFile(path, 'utf8');
  const count = label => Number(log.match(new RegExp(`(?:ℹ|#) ${label} (\\d+)`))?.[1] ?? NaN);
  const result = { total: count('tests'), passed: count('pass'), failed: count('fail'), cancelled: count('cancelled'), skipped: count('skipped'), log: file };
  return Number.isFinite(result.total) ? result : null;
};
const livePassed = task => task?.mode === 'live' && task?.status === 'succeeded';
const [image, video, chat, director, editResult, sourceTest, regionFailure, faces] = await Promise.all([
  readJson(join(mainflow, 'image-job.json')),
  readJson(join(mainflow, 'video-job.json')),
  readJson(join(i2i, 'chat-job.json')),
  readJson(join(i2i, 'director-job.json')),
  readJson(join(i2i, 'i2i-result.json')),
  readJson(join(directory, 'source-paid-test-result.json')),
  readJson(join(directory, 'live-region-edit-failure.json')),
  readJson(join(root, 'public/source/face-library.json')),
]);
const materialManagement = await readJson(join(directory, 'material-management-ui-result.json'));
const appliedScriptEdit = await readJson(join(directory, 'applied-script-edit-ui-result.json'));
const faceDecode = await readJson(join(directory, 'face-library-decode.json'));
const layoutMeasurements = await readJson(join(directory, 'video-applied-layout-measurements.json'));
const freshTests = await testSummary('final-regression.log');
const followupTests = (await Promise.all([
  'final-after-fixes-tests.log', 'final-layout-tests.log', 'final-position-tests.log', 'final-preview-entry-tests.log',
].map(testSummary))).filter(Boolean);
const buildFiles = (await readdir(directory)).filter(name => /build.*\.log$/.test(name));
const builds = await Promise.all(buildFiles.map(async file => {
  const path = join(directory, file), log = await readFile(path, 'utf8');
  return { log: file, passed: /✓ built in/.test(log), modifiedAtMs: (await stat(path)).mtimeMs };
}));
const latestBuild = builds.sort((a, b) => b.modifiedAtMs - a.modifiedAtMs)[0] ?? null;
const latestSourceChange = async folder => {
  if (!await exists(folder)) return 0;
  const entries = await readdir(folder, { withFileTypes: true });
  const times = await Promise.all(entries.map(async entry => {
    const path = join(folder, entry.name);
    return entry.isDirectory() ? latestSourceChange(path) : (await stat(path)).mtimeMs;
  }));
  return Math.max(0, ...times);
};
const sourceModifiedAtMs = Math.max(...await Promise.all(['src', 'server', 'shared'].map(name => latestSourceChange(join(root, name)))));
const build = latestBuild ? { passed: latestBuild.passed, log: latestBuild.log, currentAfterLastSourceEdit: latestBuild.modifiedAtMs >= sourceModifiedAtMs, advisory: '主脚本超过 500 kB；构建日志保留警告。' } : null;

// Only final, explicitly named pairs belong here. Before-fix and loading screenshots are excluded.
const layoutReviewComplete = true; // Set only after the final browser review, not from file existence.
const pairCandidates = [
  { id: 'selected', title: '素材与正文位置', original: '32-video-selected-material-original.png', current: '38-video-selected-material-final-local.png', note: '对照已选素材在同一行槽位内的展示，以及正文、字数和底部工具的位置。原站此图正文为空，本地为 20 字手工稿，业务内容不同；此组仅比较布局，不把手工文字当作模型输出。' },
  { id: 'applied', title: '应用导演稿', original: '35-director-applied-original.png', current: '37-video-director-applied-final-local.png', note: '对照导演稿应用后主编辑器的正文位置；实际脚本内容来自各自模型。' },
  { id: 'director', title: '超级编导', original: '20-director-empty-original.png', current: '39-director-empty-final-local.png', note: '对照编导空状态、引导图、提示词和底部输入区。' },
  { id: 'picker', title: '素材库弹窗', original: '07-agent-assets-before-original.png', current: '26-asset-picker-local-final.png', note: '素材内容属于各自账户；比较弹窗、标签、筛选、卡片和确认操作。原站截图虽命名 before，记录的是本轮参考界面。' },
  { id: 'region', title: '局部编辑', original: '23-image-region-editor-original.png', current: '31-image-region-editor-local-painted.png', note: '原站为自动演示状态，本地为真实绘制状态。仅表示涂抹编辑界面及报价可用；本次真实上游生成失败，未验收成品。' },
];
const comparisons = [];
const pendingPairs = [];
for (const candidate of pairCandidates) {
  if ((!layoutReviewComplete && ['selected', 'applied'].includes(candidate.id)) || !await exists(join(directory, candidate.original)) || !await exists(join(directory, candidate.current))) {
    pendingPairs.push({ id: candidate.id, title: candidate.title, reason: '最终截图尚待复核，未列为已通过对照。' });
    continue;
  }
  const [originalSize, currentSize] = await Promise.all([screenshotSize(join(directory, candidate.original)), screenshotSize(join(directory, candidate.current))]);
  comparisons.push({ ...candidate, originalSize, currentSize, equalViewport: originalSize.width === currentSize.width && originalSize.height === currentSize.height });
}
const facts = [
  { name: '文生图', model: 'GPT Image 2 · ToAPIs', result: livePassed(image) ? '真实成功' : '待核对', detail: '已保存实际生成的白瓷杯 PNG，并导入主工作台素材库。', evidence: '../live-mainflow-2026-10-21/generated-mug.png' },
  { name: '图生图', model: 'GPT Image 2 · ToAPIs', result: editResult?.completeDecode && !editResult.validationErrors?.length ? '真实成功' : '待核对', detail: `${editResult?.dimensions?.width ?? '—'} × ${editResult?.dimensions?.height ?? '—'}；杯身、手柄和构图保留，背景及底座改为赤陶橙色。已目视检查，不保证供应商严格返回名义 1K 尺寸。`, evidence: '../live-i2i-deepseek-2026-10-21/terracotta-mug.png' },
  { name: '文字与图片编导', model: '官方 DeepSeek Flash', result: livePassed(chat) && livePassed(director) ? '真实成功' : '待核对', detail: '官方接口实际完成文字对话、读取真实图片并返回一镜导演稿；不把脚本当作视频成片。', evidence: '28-agent-deepseek-live-local.png' },
  { name: '视频生成', model: 'MiniMax H3 · 秘塔', result: livePassed(video) ? '真实成功' : '待核对', detail: '实际 4 秒、480 × 854、9:16、静音 MP4；完整解码与浏览器播放通过。原生 480p / 768P / 1080p 为 4–30 秒，2K 为 4–15 秒；界面目标 4–60 秒，超原生上限时分段合成。音频选择表示保留上游返回轨或本地移除，不保证 H3 必定生成声音；本轮未逐一生成其它参数组合。', evidence: '../live-mainflow-2026-10-21/directed-mug.mp4' },
  { name: '局部编辑', model: 'ToAPIs + 本地合成', result: '真实生成未通过', detail: regionFailure?.verdict ?? '真实成品未验收，不以受控测试代替供应商成功。', evidence: 'live-region-edit-failure.json' },
];
const status = {
  schemaVersion: 1, checkedAt: new Date().toISOString(), date: '2026-10-21', reference: 'https://maolong.da-ai.cc/',
  allFunctionsOneToOneVerified: false,
  scope: { payments: '按用户要求排除', cloud: '按用户要求排除', implementationMode: '本地服务与已连接的真实模型' },
  reviewState: pendingPairs.some(item => ['selected', 'applied', 'director'].includes(item.id)) ? '素材和导演稿位置调整后，最终截图复核中' : '视频素材与导演稿位置已复验；仍有明确验收边界',
  models: { textAndVision: 'deepseek-flash', textProvider: '官方 DeepSeek', image: 'gpt-image-2', imageProvider: 'ToAPIs', video: 'MiniMax-H3', videoProvider: '秘塔' },
  videoCapabilities: { nativeSeconds: { '480p': [4, 30], '768P': [4, 30], '1080p': [4, 30], '2K': [4, 15] }, targetSeconds: [4, 60], longerTarget: '超出原生单段范围时分段生成并在本地合成', audio: '保留上游实际返回的音轨或在本地移除；选择含音频不代表 H3 必定合成声音', actualAcceptanceOnly: '4秒 / 480p / 9:16 / 静音' },
  liveResults: facts,
  sourceSiteTest: sourceTest ? {
    approvedLimit: sourceTest.approvedLimit, initialBalance: sourceTest.initialBalance, observedBalance: sourceTest.observedBalance,
    balanceChange: sourceTest.balanceChange, conversationCredits: sourceTest.conversationCredits,
    directorCredits: sourceTest.directorCredits ?? sourceTest.director?.displayedCredits ?? sourceTest.director?.quotedCredits ?? null,
    unresolvedCreditDifference: sourceTest.unresolvedCreditDifference ?? Number((sourceTest.balanceChange - sourceTest.conversationCredits - (sourceTest.directorCredits ?? sourceTest.director?.displayedCredits ?? sourceTest.director?.quotedCredits ?? 0)).toFixed(2)),
    withinLimit: sourceTest.balanceChange <= sourceTest.approvedLimit,
    image: { quotedCredits: sourceTest.image?.quotedCredits, succeeded: sourceTest.image?.succeeded },
    rejectedEdit: { quotedCredits: sourceTest.rejectedEdit?.quotedCredits, submitted: sourceTest.rejectedEdit?.submitted },
    video: { quotedCredits: sourceTest.video?.quotedCredits, succeeded: sourceTest.video?.succeeded, observed: sourceTest.video?.observed },
    note: sourceTest.note,
  } : null,
  validation: {
    freshRegression: freshTests,
    unchangedAiMedia: { total: 9, passed: 9, freshlyRerun: false, explanation: '沿用此前通过的未变更慢测；文件哈希/时间检查见完整回归日志。不把它写作本轮重新执行。', evidence: 'final-regression.log' },
    coveredCasesAtFullRegression: freshTests ? freshTests.total + 9 : null,
    subsequentFocusedRuns: followupTests,
    overlappingFocusedCountsAreNotAddedToTotal: true,
    materialManagement: materialManagement ? { evidence: 'material-management-ui-result.json', managerReachable: materialManagement.managerReachable, purposeEditorReachable: materialManagement.purposeEditorReachable, realMediaPreview: materialManagement.realMediaPreview, zoomWorked: materialManagement.zoomWorked } : null,
    appliedScriptEditing: appliedScriptEdit ? { evidence: 'applied-script-edit-ui-result.json', copyDirectorPlanCleared: appliedScriptEdit.copy?.directorPlanPresent === false, copyAutoDirectorDisabled: appliedScriptEdit.copy?.autoDirector === false, originalPlanPreserved: appliedScriptEdit.original?.directorPlanPresent === true, originalPromptPreserved: appliedScriptEdit.original?.originalPromptPreserved === true, newGenerationRequested: appliedScriptEdit.newGenerationRequested } : null,
    productionBuild: build,
    regionImageComposition: { mode: '假上游协议 + 真实 FFmpeg', result: '测试通过', livePaidOutputAccepted: false, detail: '选区外像素保留和恢复流程已测试；真实上游本次 HTTP 500 无任务 ID，计费未知，阻止重发。' },
  },
  faceCatalog: { categories: faces?.categories?.length ?? 0, localImages: faces?.items?.length ?? 0, completeOriginalCatalogVerified: false, decodedImages: faceDecode?.decoded ?? null, decodeErrors: faceDecode?.errors?.length ?? null, decodeEvidence: 'face-library-decode.json', source: '原站公开人脸素材', detail: `本轮导出 ${faces?.items?.length ?? 0} 张公开参考图；只覆盖本轮实际观察的目录，不称原站全部素材库永久完整。导入后成为实际本地图片，不表示已训练角色模型。` },
  layoutMeasurements: layoutMeasurements ? { evidence: 'video-applied-layout-measurements.json', originalPromptTop: layoutMeasurements.original?.prompt?.rect?.top, currentPromptTop: layoutMeasurements.local?.prompt?.rect?.top, originalImageTop: layoutMeasurements.original?.image?.top, currentImageTop: layoutMeasurements.local?.image?.image?.[0]?.top, originalImageRect: { x: layoutMeasurements.original?.image?.x, y: layoutMeasurements.original?.image?.y, width: layoutMeasurements.original?.image?.width, height: layoutMeasurements.original?.image?.height }, currentImageRect: { x: layoutMeasurements.local?.image?.image?.[0]?.x, y: layoutMeasurements.local?.image?.image?.[0]?.y, width: layoutMeasurements.local?.image?.image?.[0]?.width, height: layoutMeasurements.local?.image?.image?.[0]?.height }, originalRoleOrigin: { x: layoutMeasurements.original?.role?.x, y: layoutMeasurements.original?.role?.y }, currentRoleOrigin: { x: layoutMeasurements.local?.role?.x, y: layoutMeasurements.local?.role?.y }, originalAudioOrigin: { x: layoutMeasurements.original?.audio?.x, y: layoutMeasurements.original?.audio?.y }, currentAudioOrigin: { x: layoutMeasurements.local?.audio?.x, y: layoutMeasurements.local?.audio?.y }, originalPromptX: layoutMeasurements.original?.prompt?.rect?.x, currentPromptX: layoutMeasurements.local?.prompt?.rect?.x, originalPromptWidth: layoutMeasurements.original?.prompt?.rect?.width, currentPromptWidth: layoutMeasurements.local?.prompt?.rect?.width } : null,
  comparisons, pendingPairs,
  remainingLimits: [
    '当前不能宣布整站全部功能或逐像素 1:1 通过；本轮仅对已归档状态负责。',
    '原站 LC Image / Seedance 与本地 ToAPIs / H3 / DeepSeek 模型不同，不保证私有生成效果、计费或参数语义相同。',
    '真实局部编辑生成返回 HTTP 500，未获得上游任务 ID，计费未知；不自动重试，需先核对供应商记录。',
    '全部 H3 参数组合、多镜长片、设备录制与全部真实模型专项效果未逐项验收。',
    '支付和云端按用户要求暂不接入。',
  ],
};
const encoded = JSON.stringify(status).replaceAll('<', '\\u003c');
const evidenceLinks = [freshTests?.log, ...followupTests.map(item => item.log), build?.log, 'source-paid-test-result.json', 'live-region-edit-failure.json', ...(materialManagement ? ['material-management-ui-result.json'] : []), ...(appliedScriptEdit ? ['applied-script-edit-ui-result.json'] : []), ...(faceDecode ? ['face-library-decode.json'] : []), ...(layoutMeasurements ? ['video-applied-layout-measurements.json'] : [])].filter(Boolean);
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>云枢AI · 本轮对照与真实接入</title><style>
:root{font:14px/1.7 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;color:#222;background:#f6f7f6}*{box-sizing:border-box}body{margin:0}main{max-width:1350px;margin:auto;padding:32px 24px 60px}h1{font-size:28px;line-height:1.3;margin:9px 0 14px}h2{font-size:18px;margin:0 0 14px}p{margin:9px 0}a{color:#25664c;text-underline-offset:3px}.muted{color:#6e746f;font-size:12px}.notice{background:#fff8e9;border-left:3px solid #bd8c39;padding:12px 16px;margin:22px 0}.card{background:white;border:1px solid #dfe4df;border-radius:12px;padding:20px;margin:20px 0}.stats{display:flex;flex-wrap:wrap;gap:12px;margin:20px 0}.stats>div{background:white;border:1px solid #dfe4df;border-radius:10px;padding:12px 18px}.stats strong{display:block;font-size:21px}.tabs,.sides,.links{display:flex;gap:8px;flex-wrap:wrap}.tabs{margin:0 0 16px}button{font:inherit;border:1px solid #d5ddd5;background:white;border-radius:7px;padding:7px 14px;cursor:pointer}button[aria-pressed=true]{color:white;background:#285c48;border-color:#285c48}button:focus-visible,a:focus-visible{outline:3px solid #80b599;outline-offset:3px}.screen{display:block;width:100%;height:auto;max-height:72vh;object-fit:contain;background:#f2f3f2;border:1px solid #e5e8e5;border-radius:8px}.sides{align-items:center;margin-bottom:12px}.sides .muted{margin-left:auto}.pairNote{font-size:13px;color:#636d66}table{border-collapse:collapse;width:100%;font-size:13px}th,td{padding:13px 10px;text-align:left;border-bottom:1px solid #e9ece9;vertical-align:top}th{font-weight:500;color:#777}td:first-child{white-space:nowrap;font-weight:600}.warn{color:#9e6c1e}.ok{color:#28714b}.media{display:grid;grid-template-columns:1fr 1fr 1.2fr;gap:16px}.media figure{margin:0}.media img,.media video{display:block;width:100%;height:290px;object-fit:contain;background:#eef1ee;border-radius:8px}.media figcaption{font-size:12px;margin-top:8px;color:#647067}.columns{display:grid;grid-template-columns:1fr 1fr;gap:20px}.columns .card{margin:0}ul{padding-left:20px;margin:8px 0}li{margin:7px 0}.links{gap:16px;font-size:12px}.tableWrap{overflow:auto}footer{margin-top:26px}@media(max-width:760px){main{padding:22px 14px}h1{font-size:24px}.media,.columns{grid-template-columns:1fr}.media img,.media video{height:280px}.sides .muted{margin-left:0;width:100%}.card{padding:16px}.screen{max-height:none}.tableWrap table{min-width:640px}}
</style></head><body><main><header><p class="muted">2026.10.21 · 原站登录态核对 · 本地真实模型联调</p><h1>界面对照与实际功能验收</h1><p>本轮修正了视频素材槽位与编导正文位置，可在下方切换原站和本地截图。文生图、图生图、DeepSeek 图片编导及 H3 短视频已有真实成功产物。</p><p><a href="/toolbox/video-generation">打开创作工作台</a> · <a href="https://maolong.da-ai.cc/" target="_blank" rel="noreferrer">打开原站</a> · <a href="status.json">结构化验收记录</a></p></header><p class="notice">${escape(status.reviewState)}。本报告不宣称全站 1:1 完成。真实局部编辑上游返回 HTTP 500，未获得任务 ID，计费未知，已阻止重发。支付与云端不在本轮范围。</p>
<div class="stats"><div><strong>${freshTests?.passed ?? '—'}/${freshTests?.total ?? '—'}</strong>全量回归当次新执行</div><div><strong>${build?.passed ? '通过' : '待核对'}</strong>最近一次生产构建${build?.currentAfterLastSourceEdit ? '' : ' · 之后有源码变更'}</div><div><strong>${status.sourceSiteTest?.balanceChange?.toFixed(2) ?? '—'} / ${status.sourceSiteTest?.approvedLimit ?? '—'}</strong>原站余额变化 / 授权上限</div><div><strong>${status.faceCatalog.localImages}</strong>公开人脸参考图 · ${status.faceCatalog.categories} 类</div></div>
<section class="card" id="comparison"><h2>原站 / 本地切换对照</h2><nav class="tabs" id="tabs" aria-label="对照场景"></nav><h3 id="pairTitle"></h3><div class="sides"><button id="originalButton" type="button" aria-pressed="true">原站</button><button id="currentButton" type="button" aria-pressed="false">本地</button><span class="muted" id="dimensions"></span></div><a id="fullImage" target="_blank" rel="noreferrer"><img class="screen" id="screen" alt=""></a><p id="pairNote" class="pairNote"></p><p class="muted" id="pairViewport"></p><p class="muted">${pendingPairs.length ? `待补最终截图：${pendingPairs.map(item => escape(item.title)).join('、')}。未把旧版、加载态或不同业务状态列为本次已通过。` : '已归档的截图保留实际内容与尺寸；不能仅以截图推断所有行为一致。'}</p></section>
<section class="card"><h2>真实媒体产物</h2><div class="media"><figure><a href="../live-mainflow-2026-10-21/generated-mug.png" target="_blank"><img src="../live-mainflow-2026-10-21/generated-mug.png" alt="ToAPIs 实际文生图：白瓷杯与绿色背景"></a><figcaption>文生图 · 实际模型 PNG</figcaption></figure><figure><a href="../live-i2i-deepseek-2026-10-21/terracotta-mug.png" target="_blank"><img src="../live-i2i-deepseek-2026-10-21/terracotta-mug.png" alt="ToAPIs 实际图生图：杯身保留，背景改为赤陶橙色"></a><figcaption>图生图 · 实际模型 PNG</figcaption></figure><figure><video controls preload="metadata" poster="../live-mainflow-2026-10-21/directed-mug-poster.png" src="../live-mainflow-2026-10-21/directed-mug.mp4"></video><figcaption>H3 · 实际 4 秒 / 480 × 854 / 静音 MP4</figcaption></figure></div></section>
<section class="card"><h2>逐项验证范围</h2><div class="tableWrap"><table><thead><tr><th>功能</th><th>模型 / 服务</th><th>结果</th><th>证据与限制</th></tr></thead><tbody>${facts.map(item => `<tr><td>${escape(item.name)}</td><td>${escape(item.model)}</td><td class="${item.result === '真实成功' ? 'ok' : 'warn'}">${escape(item.result)}</td><td>${escape(item.detail)} <a href="${escape(item.evidence)}">查看证据</a></td></tr>`).join('')}</tbody></table></div></section>
<div class="columns"><section class="card"><h2>原站收费测试</h2><p>授权最多 ${status.sourceSiteTest?.approvedLimit ?? '—'} 积分；已观察余额 ${status.sourceSiteTest?.initialBalance ?? '—'} → ${status.sourceSiteTest?.observedBalance ?? '—'}，变化 ${status.sourceSiteTest?.balanceChange ?? '—'}。</p><ul><li>LC Image 杯图：报价 0.78，实际完成。</li><li>修改图片：报价 0.78 后选择拒绝，没有提交新图片。</li><li>Seedance 视频：报价 2.92，实际完成并播放；浏览器 readyState=4，无播放器错误。</li></ul><p class="muted">会话累计 ${status.sourceSiteTest?.conversationCredits ?? '—'}，独立编导 ${status.sourceSiteTest?.directorCredits ?? '—'}；与账户余额变化差额 ${status.sourceSiteTest?.unresolvedCreditDifference ?? '—'} 未归因。${escape(status.sourceSiteTest?.note ?? '')}</p></section><section class="card"><h2>回归与失败保护</h2><p>完整回归当次 ${freshTests?.passed ?? '—'}/${freshTests?.total ?? '—'} 通过，另沿用未变更的 9/9 本地 AI 媒体慢测证据。全量回归时合计覆盖 ${status.validation.coveredCasesAtFullRegression ?? '—'} 项；后续专项测试与它重叠，不相加。</p><p>${followupTests.map(item => `${escape(item.log)}：${item.passed}/${item.total}`).join('；') || '后续专项日志待归档。'}</p>${appliedScriptEdit ? '<p>导演稿应用后的编辑已实际保存验证：修改副本正文会清除过期方案并关闭自动编导；原草稿方案和原短提示词保留，没有提交新模型生成。</p>' : ''}<p>局部编辑的受控接口与真实 FFmpeg 测试覆盖区域外像素保留、恢复和单次提交。真实上游这次未成功，因此没有将它列作真实出图验收通过。</p></section></div>
<section class="card"><h2>保留边界</h2><ul>${status.remainingLimits.map(item => `<li>${escape(item)}</li>`).join('')}</ul><div class="links">${evidenceLinks.map(file => `<a href="${escape(file)}">${escape(file)}</a>`).join('')}<a href="../live-mainflow-2026-10-21/index.html">上一阶段真实生成记录（当时 Kimi 配置）</a><a href="../parity-round2-2026-10-21/index.html">第二轮历史报告</a></div></section><footer class="muted">报告仅从已保存证据生成，不会发起模型请求；不含密钥、授权头或供应商签名媒体地址。上一阶段模型与测试数保留为历史，当前接入以本页为准。</footer></main>
<script>const data=${encoded};const el=id=>document.getElementById(id);let active=data.comparisons[0],side='current';function render(){if(!active){el('screen').hidden=true;el('pairTitle').textContent='最终截图尚未归档';return}el('screen').hidden=false;const size=active[side+'Size'];el('screen').src=active[side];el('screen').alt=active.title+' · '+(side==='original'?'原站':'本地');el('fullImage').href=active[side];el('pairTitle').textContent=active.title;el('pairNote').textContent=active.note;el('dimensions').textContent=size.width+' × '+size.height+' · 点击图片查看原尺寸';el('pairViewport').textContent=active.equalViewport?'截图 viewport 相同；素材及模型正文以各自真实任务为准。':'两张截图 viewport 不同，当前仅比较结构与行为，不将此组标为像素一致。';el('originalButton').setAttribute('aria-pressed',String(side==='original'));el('currentButton').setAttribute('aria-pressed',String(side==='current'));for(const b of el('tabs').children)b.setAttribute('aria-pressed',String(b.dataset.id===active.id))}for(const item of data.comparisons){const button=document.createElement('button');button.type='button';button.dataset.id=item.id;button.textContent=item.title;button.onclick=()=>{active=item;history.replaceState(null,'','#'+item.id);render()};el('tabs').append(button)}el('originalButton').onclick=()=>{side='original';render()};el('currentButton').onclick=()=>{side='current';render()};active=data.comparisons.find(item=>item.id===location.hash.slice(1))||active;render();</script></body></html>`;
for (const output of [html, JSON.stringify(status)]) {
  if (/\b(?:sk|mk)-[A-Za-z0-9]{16,}|Bearer\s+[A-Za-z0-9._-]{15,}|X-Amz-(?:Signature|Credential)=/i.test(output)) throw new Error('Credential-like content blocked from report');
}
await Promise.all([
  writeFile(join(directory, 'status.json'), JSON.stringify(status, null, 2) + '\n'),
  writeFile(join(directory, 'index.html'), html),
]);
const startMarker = '<!-- parity-round3-current:start -->', endMarker = '<!-- parity-round3-current:end -->';
const qaPath = join(root, 'design-qa.md');
let oldQa = await readFile(qaPath, 'utf8');
if (oldQa.includes(startMarker)) oldQa = oldQa.slice(oldQa.indexOf(endMarker) + endMarker.length).replace(/^\s*/, '');
oldQa = oldQa.replace(/^# 本地创作工作台验收/m, '# 历史记录 · 2026-10-12 本地创作工作台验收');
const currentQa = `${startMarker}
# 2026-10-21 当前对照与接入验收

状态：${status.reviewState}。**未宣布整站界面和功能 1:1 验收通过。** 支付和云端按用户要求暂不接入；下方 2026-10-12 内容及早期模型、测试数为历史记录。

真实模型：ToAPIs GPT Image 2 文生图与图生图成功；官方 DeepSeek Flash 完成文字对话、真实图片读取和一镜导演稿；秘塔 H3 真实生成 4 秒、480×854、9:16、静音 MP4，完整解码和浏览器播放通过。未逐项生成全部参数组合，不保证私有原站模型效果相同。

视频素材与编导正文位置已按原站复验：图片位于同一行素材槽；导演稿应用后在左侧主编辑区完整显示，可编辑并刷新保留。原站与本地均以 1710×896 测量：内图 x373/y139、62×62；角色槽左上角 x465/y138，声音槽 x558/y138，正文起点 x372/y238。正文宽度 408 与 407.58 属于舍入差；这里只确认这些几何位置，不表示整站逐像素相同。最终截图见 [素材位置](verification/parity-round3-2026-10-21/38-video-selected-material-final-local.png)、[导演稿正文](verification/parity-round3-2026-10-21/37-video-director-applied-final-local.png)、[编导空状态](verification/parity-round3-2026-10-21/39-director-empty-final-local.png)及[实际测量](verification/parity-round3-2026-10-21/video-applied-layout-measurements.json)。普通素材对照中原站正文为空，本地是 20 字手工稿，仅比较布局。完整归档见 [本轮对照报告](verification/parity-round3-2026-10-21/index.html) 与 [结构化状态](verification/parity-round3-2026-10-21/status.json)。截图 viewport 不同时会明确提示，不以不同状态宣称逐像素一致。

局部编辑：涂抹、报价、一次显式提交与未知状态防重发已实测。该次真实 ToAPIs 生成创建请求返回 HTTP 500，没有上游任务 ID，计费未知，界面禁止开始新操作；**真实局部编辑成品未通过验收**。假上游协议与真实 FFmpeg 合成测试中的成功不替代真实供应商生成结果。见 [失败原始记录](verification/parity-round3-2026-10-21/live-region-edit-failure.json)。

原站预算：本轮授权上限 ${status.sourceSiteTest?.approvedLimit ?? '待核对'} 积分，最新已记录余额 ${status.sourceSiteTest?.initialBalance ?? '—'} → ${status.sourceSiteTest?.observedBalance ?? '—'}，变化 ${status.sourceSiteTest?.balanceChange ?? '—'}；会话累计 ${status.sourceSiteTest?.conversationCredits ?? '—'}，独立编导 ${status.sourceSiteTest?.directorCredits ?? '—'}，余下差额 ${status.sourceSiteTest?.unresolvedCreditDifference ?? '—'} 未归因。已真实完成一图和一条短视频；修改图片报价后被拒绝，未提交生成。见 [原站预算记录](verification/parity-round3-2026-10-21/source-paid-test-result.json)。

公开人脸参考：本轮实际观察的 10 类目录已缓存 ${status.faceCatalog.localImages} 张，实际解码 ${status.faceCatalog.decodedImages ?? '待核对'} 张、错误 ${status.faceCatalog.decodeErrors ?? '待核对'}。只说明本轮已观察素材，不声称未滚动或后续新增素材全量，图片导入不等于训练角色模型。见 [解码记录](verification/parity-round3-2026-10-21/face-library-decode.json)。

验证：完整回归当次新执行 ${freshTests?.passed ?? '—'}/${freshTests?.total ?? '—'} 通过，另沿用未修改的 9/9 慢测证据，合计覆盖 ${status.validation.coveredCasesAtFullRegression ?? '—'} 项；后续专项 ${followupTests.map(item => `${item.passed}/${item.total}`).join('、') || '待归档'} 通过，与全量覆盖重叠，不累加。最新生产构建${build?.passed ? '通过' : '待核对'}${build?.currentAfterLastSourceEdit ? '，晚于最后源码变更' : '，此后存在源码变更，最终构建待复核'}。见 [回归日志](verification/parity-round3-2026-10-21/final-regression.log)${build ? `、[构建日志](verification/parity-round3-2026-10-21/${build.log})` : ''}。

${endMarker}

`;
await writeFile(qaPath, currentQa + oldQa);
console.log(JSON.stringify({ report: 'verification/parity-round3-2026-10-21/index.html', comparisons: comparisons.length, pendingPairs: pendingPairs.map(item => item.id), freshTests, build, allFunctionsOneToOneVerified: false }));
