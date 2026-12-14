import { planningSettings } from '../shared/planning-settings.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as tick } from 'node:timers/promises';
import ts from 'typescript';
import { normalizeModelParameterSettings } from '../shared/model-parameter-settings.mjs';
import { creationPreviewTask,relatedCreationVideoTask } from '../src/creation-task-preview.mjs';
import {creationSkillPath,creationRouteSkill} from '../src/creation-route-context.mjs';
import { createCreationDraftSaver } from '../src/creation-draft-save.mjs';

// Execute the shipped draft lifecycle and async submission handlers. This
// fixture has no upstream service, generated media or browser side effects.
const source = await readFile(new URL('../src/CreationWorkspace.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('CreationWorkspace.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length, 0);
const named = (statements, name) => statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
const workspace = named(ast.statements, 'CreationWorkspace');
const declarations = workspace.body.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []);
const declaration = name => declarations.find(node => node.name.getText(ast) === name);
const compile = (code, context, result) => new Function('planningSettings',...Object.keys(context), ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText + ';return ' + result + ';')(planningSettings,...Object.values(context));
const defaults = compile(named(ast.statements, 'defaults').getText(ast), {}, 'defaults');
const normalize = compile(named(ast.statements, 'normalize').getText(ast), { defaults }, 'normalize');
const modelSettings = compile(named(ast.statements, 'modelSettings').getText(ast), { normalizeModelParameterSettings }, 'modelSettings');
const creationDraftPath = compile(named(ast.statements, 'creationDraftPath').getText(ast), {}, 'creationDraftPath');
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const plan = title => ({ title, scenes: [{ start: 0, end: 10, assetIds: ['cup'] }] });
const oldDraft = () => ({ ...defaults('video'), prompt: '项目A的要求', selected: ['cup'], assetRoles: { cup: 'product' }, roleIds: ['role-a'], director: true, autoDirector: true, directorPlan: plan('项目A导演稿'), directorTaskId: 'director-a', imagePlan: { modules: [] }, planTaskId: 'image-plan-a', planConfirmed: true, exampleId: 'example-a', exampleOriginalPrompt: '示例A' });
const taskA = () => ({ id: 'director-a', tool: 'director', status: 'succeeded', mode: 'live', prompt: '项目A的要求', assetIds: ['cup'], settings: { duration: 10 }, metadata: { director: plan('项目A导演稿') } });

function fixture(initial = oldDraft()) {
  const form = { current: structuredClone(initial) }, epoch = { current: 0 }, ids = { current: new Map([[0, 'draft-a']]) }, mounted = { current: true }, lastSaved = { current: new Map() }, creditSubmitting = { current: false };
  const routeContext={current:{skill:initial.skill}},latestRouteSkill={current:undefined};
  const state = { path: '/toolbox/video-generation?draft=draft-a', selectedTask: 'director-a', preview: '生成结果', popup: 'settings', picker: 'product', directorPreview: { id: 'cup' }, exampleIndex: 3, review: { action: 'old-confirmation' }, quoted: { quote: 'old-quote' }, quoteError: '旧报价错误', quotePending: true, error: '', busy: false, tasks: [taskA()], saved: [], backups: [], posts: [], quotes: [], refreshes: 0 };
  const set = key => value => { state[key] = typeof value === 'function' ? value(state[key]) : value; };
  const update = compile('const ' + declaration('update').getText(ast), { form, isSet: false, setData: () => {} }, 'update');
  const replaceDraft = compile(named(workspace.body.statements, 'replaceDraft').getText(ast), { update, setSelectedTask: set('selectedTask'), setPreviewTab: set('preview'), setPopup: set('popup'), setPicker: set('picker'), setDirectorPreview: set('directorPreview'), setExampleIndex: set('exampleIndex'), setCreditReview: set('review'), setQuoted: set('quoted'), setQuoteError: set('quoteError'), setQuotePending: set('quotePending') }, 'replaceDraft');
  const base = { modelsReady:true,modelRequest:{current:{}},submissionContext:{current:0},form, epoch, ids, mounted, lastSaved, creditSubmitting, defaults, normalize, modelSettings, update, replaceDraft, tool: 'video', isImage: false, selectedModel:undefined, modelChoices: [], preferredCatalogModel: () => undefined, provider: {}, assets: [{ id: 'cup', mime: 'image/png' }], roleRecords: [], validRole: (_asset, role) => role, setBusy: set('busy'), setError: set('error'), setDraftId: set('draftId'), setPopup: set('popup'), message: error => error.message, flush: async () => { state.saved.push(structuredClone(form.current)); }, backup: () => state.backups.push(structuredClone(form.current)), syncDraftPath: id => compile(named(workspace.body.statements, 'syncDraftPath').getText(ast), { path:state.path,creationDraftPath,creationSkillPath,creationRouteSkill,form,tool:'video',isImage:false,routeContext,latestRouteSkill,navigate: set('path') }, 'syncDraftPath')(id) };
  const memory=new Map(),draftSaver=createCreationDraftSaver({storage:{getItem:key=>memory.get(key)??null,setItem:(key,value)=>memory.set(key,value)},create:async()=>assert.fail('The isolation fixture must not create records'),save:async id=>({id})});
  Object.assign(base,{cacheKey:'project-isolation',draftSaver,draftSessions:{current:new Map([[0,draftSaver.open('project-isolation',{id:'draft-a',data:form.current})]])}});
  base.startDraftSession=compile(named(workspace.body.statements,'startDraftSession').getText(ast),base,'startDraftSession');
  const handler = name => compile(named(workspace.body.statements, name).getText(ast), base, name);
  const selected = name => compile('const ' + declaration(name).getText(ast), { tool:'video',assets:base.assets,creationPreviewTask,relatedCreationVideoTask,taskList: state.tasks, selectedTask: state.selectedTask, data: form.current }, name);
  const quote = deferred(), submission = deferred();
  const actionContext = { ...base, setQuoteClock: set('quoteClock'), setCreditReview: set('review'), setQuoted: set('quoted'), setQuoteReload: set('quoteReload'), setTasks: set('tasks'), setSelectedTask: set('selectedTask'), setPreviewTab: set('preview'), creditReview: null, creditTrigger: { current: null }, document: { activeElement: null }, validCreativeQuote: () => true, creativeQuoteNeedsConfirmation: () => false, accountApi: { quote: request => { state.quotes.push(request); return quote.promise; }, quoteJob: () => quote.promise }, workspaceApi: { generate: request => { state.posts.push(request); return submission.promise; }, tasks: async () => { state.refreshes++; return state.tasks; } }, workspaceRequest: () => submission.promise };
  const run = compile(named(workspace.body.statements, 'runCreditAction').getText(ast), actionContext, 'runCreditAction');
  return { submissionContext:base.submissionContext,form, epoch, state, ids, lastSaved, update, replaceDraft, quote, submission, run, selected, newDraft: handler('newDraft'), restore: handler('restore'), resetArchivedDraft: handler('resetArchivedDraft'), enterDirector: handler('enterDirector') };
}

const clearedKeys = ['directorPlan', 'directorTaskId', 'imagePlan', 'planTaskId', 'planConfirmed', 'exampleId', 'exampleOriginalPrompt'];
function assertBlank(f) {
  assert.equal(f.form.current.prompt, '');
  assert.deepEqual(f.form.current.selected, []);
  assert.deepEqual(f.form.current.roleIds, []);
  assert.deepEqual(f.form.current.assetRoles, {});
  for (const key of clearedKeys) assert.equal(f.form.current[key], undefined, key + ' must not survive a different project');
  assert.equal(f.form.current.director, false);
  assert.equal(f.form.current.autoDirector, false);
  assert.equal(f.selected('directorTask'), undefined);
  assert.equal(f.selected('task'), undefined);
}

test('编导完成并应用后新建：旧项目先保存，新项目不继承方案/任务/素材，历史仍可手动查看', async () => {
  const f = fixture(), original = structuredClone(f.form.current);
  await f.newDraft();
  assert.deepEqual(f.state.saved, [original]);
  assertBlank(f);
  assert.deepEqual(f.state.tasks, [taskA()], 'New project does not delete historical tasks');
  assert.equal(f.state.selectedTask, '');
  assert.equal(f.state.review, null);
  assert.equal(f.state.quoted, null);
  assert.equal(f.state.popup, '');
  assert.equal(f.state.picker, null);
  assert.equal(f.state.directorPreview, null);
  assert.equal(f.state.preview, '参考示例');
  assert.equal(f.state.error, '');
  assert.equal(f.state.path, '/toolbox/video-generation');
  assert.deepEqual(f.state.backups.at(-1), f.form.current, 'New blank cache is written before route remount');
  // Opening the director in this blank project must show its empty state.
  f.update({ director: true });
  assert.equal(f.selected('directorTask'), undefined);
  // History is only shown after the user explicitly selects the old record.
  f.state.selectedTask = 'director-a';
  assert.equal(f.selected('task').id, 'director-a');
});

test('切换已有草稿是完整替换：B没有方案则不混入A，返回A只恢复A自身保存的方案', async () => {
  const f = fixture(), a = { id: 'draft-a', data: oldDraft() }, b = { id: 'draft-b', data: { tool: 'video', prompt: '项目B要求', settings: { duration: 12 } } };
  await f.restore(b);
  assert.equal(f.form.current.prompt, '项目B要求');
  for (const key of clearedKeys) assert.equal(f.form.current[key], undefined);
  assert.equal(f.selected('directorTask'), undefined);
  assert.equal(f.selected('task'), undefined);
  assert.equal(f.ids.current.get(f.epoch.current), 'draft-b');
  assert.equal(new URLSearchParams(f.state.path.split('?')[1]).get('draft'), 'draft-b');
  await f.restore(a);
  assert.equal(f.form.current.directorPlan.title, '项目A导演稿');
  assert.equal(f.form.current.directorTaskId, 'director-a');
  assert.equal(f.selected('directorTask').id, 'director-a');
  assert.equal(new URLSearchParams(f.state.path.split('?')[1]).get('draft'), 'draft-a');
  assert.deepEqual(a.data, oldDraft(), 'Restoring does not rewrite the historical draft');
});

test('删除当前草稿后的重置同样清理可选方案，不选择全局最新历史任务', () => {
  const f = fixture();
  f.resetArchivedDraft();
  assertBlank(f);
  assert.equal(f.ids.current.get(f.epoch.current), '');
  assert.equal(f.state.path, '/toolbox/video-generation');
  assert.equal(f.lastSaved.current.get(f.epoch.current), JSON.stringify(f.form.current));
  // Polling may finish an old project; its director response must stay in history.
  f.state.tasks.unshift({ ...taskA(), id: 'late-director-a', metadata: { director: plan('迟到项目A') } });
  assert.equal(f.selected('task'), undefined);
  assert.equal(f.selected('directorTask'), undefined);
});

test('新建URL不保留上个项目的草稿或技能入口，重新打开不会恢复旧编导', () => {
  const path = '/toolbox/video-generation?draft=old&skill=promotion&skill_pack=sales&skill_panel=open&category=ads#preview';
  assert.equal(creationDraftPath(path), '/toolbox/video-generation?category=ads#preview');
  assert.equal(creationDraftPath(path, 'draft-b'), '/toolbox/video-generation?category=ads&draft=draft-b#preview');
  assert.equal(creationDraftPath('/toolbox/video-generation'), '/toolbox/video-generation');
});

test('编导请求隔离执行模型的旧参数镜像，120秒脚本不受10秒生成参数约束',()=>{
 const makeRequest=compile(named(workspace.body.statements,'creationRequest').getText(ast),{tool:'video',isSet:false,assets:[{id:'cup',mime:'image/png'}],mediaType:asset=>asset.mime.split('/')[0],MODULES:Array.from({length:9},(_,index)=>'模块'+index)},'creationRequest');
 for(const auto of [false,true]){
  const draft={...oldDraft(),director:!auto,autoDirector:auto,directorPlan:undefined,settings:{...defaults('video').settings,duration:120,count:1,providerParams:{duration:10,aspect_ratio:'9:16'}}},before=structuredClone(draft);
  const request=makeRequest(draft);assert.equal(request.tool,'director');assert.equal(request.settings.duration,120);assert.equal(request.settings.providerParams,undefined);assert.equal(request.settings.count,undefined);assert.deepEqual(draft,before);
 }
});

test('H3自动编导按240秒成片目标分析和报价，不把15秒单段写成整稿',()=>{
 const makeRequest=compile(named(workspace.body.statements,'creationRequest').getText(ast),{tool:'video',isSet:false,assets:[{id:'cup',mime:'image/png'}],mediaType:asset=>asset.mime.split('/')[0],MODULES:Array.from({length:9},(_,index)=>'模块'+index)},'creationRequest');
 const draft={...oldDraft(),director:false,autoDirector:true,directorPlan:undefined,settings:{...defaults('video').settings,modelId:'ycapi-minimax-h3',duration:15,targetDuration:240,count:1,providerParams:{duration:'15'}}},before=structuredClone(draft),request=makeRequest(draft);
 assert.equal(request.tool,'director');assert.equal(request.settings.duration,240);assert.equal(request.settings.targetDuration,undefined);assert.equal(request.settings.providerParams,undefined);assert.equal(request.settings.count,undefined);assert.deepEqual(draft,before);
});

test('240秒H3手动进入超级编导保留目标，之后调整脚本时长不受旧target影响',()=>{
 const draft={...oldDraft(),director:false,directorPlan:undefined,settings:{...defaults('video').settings,modelId:'ycapi-minimax-h3',duration:15,targetDuration:240,providerParams:{duration:'15'}}},f=fixture(draft);
 f.enterDirector();assert.equal(f.form.current.director,true);assert.equal(f.form.current.settings.duration,240);assert.equal(f.form.current.settings.targetDuration,undefined);
 f.update({settings:{...f.form.current.settings,duration:120}});assert.equal(f.form.current.settings.duration,120);assert.equal(f.form.current.settings.targetDuration,undefined);
});

test('旧项目的估价迟到：新建后不弹旧确认，也不为旧请求发起生成', async () => {
  const f = fixture();
  const pending = f.run({ kind: 'generate', request: { tool: 'director', prompt: '项目A的要求' } });
  await tick();
  assert.equal(f.state.quotes.length, 1);
  await f.newDraft();
  const blank = structuredClone(f.form.current);
  f.quote.resolve({ fingerprint: 'quote-a' });
  await pending;
  assert.deepEqual(f.form.current, blank);
  assert.equal(f.state.posts.length, 0);
  assert.equal(f.state.review, null);
  assert.equal(f.state.error, '');
  assertBlank(f);
});

test('旧项目已提交的编导回执迟到：只记历史，不将ID/文本绑定新项目', async () => {
  const f = fixture();
  const pending = f.run({ kind: 'generate', request: { tool: 'director', prompt: '项目A的要求' } });
  await tick();
  f.quote.resolve({ fingerprint: 'quote-a' });
  await tick();
  assert.equal(f.state.posts.length, 1);
  await f.newDraft();
  const blank = structuredClone(f.form.current);
  f.submission.resolve({ ...taskA(), id: 'late-director-a' });
  await pending;
  assert.deepEqual(f.form.current, blank);
  assert.equal(f.state.tasks[0].id, 'late-director-a');
  assert.equal(f.state.selectedTask, '');
  assert.equal(f.state.preview, '参考示例');
  assertBlank(f);
});

test('旧项目提交失败迟到：保留新项目输入，不把旧错误与确认状态写进来', async () => {
  const f = fixture();
  const pending = f.run({ kind: 'generate', request: { tool: 'director', prompt: '项目A的要求' } });
  await tick();
  f.quote.resolve({ fingerprint: 'quote-a' });
  await tick();
  await f.newDraft();
  f.update({ prompt: '项目B的新输入' });
  const b = structuredClone(f.form.current);
  f.submission.reject(new Error('项目A提交未知'));
  await pending;
  assert.deepEqual(f.form.current, b);
  assert.equal(f.state.error, '');
  assert.equal(f.state.review, null);
  assert.equal(f.state.posts.length, 1);
  assert.equal(f.state.refreshes, 1, 'Unknown accepted state is refreshed, never automatically re-submitted');
});

test('同一草稿切技能或改输入后，迟到报价不弹旧确认、不提交且释放自己的busy',async()=>{
  for(const patch of [{skill:'促销转化'},{prompt:'新创作要求'},{settings:{...defaults('video').settings,duration:150}}]){
    const f=fixture();f.state.review=null;
    const pending=f.run({kind:'generate',request:{tool:'director',prompt:'旧要求'}},undefined,true);
    await tick();f.update(patch);const latest=structuredClone(f.form.current);
    f.quote.resolve({fingerprint:'old-quote'});await pending;
    assert.deepEqual(f.form.current,latest);assert.equal(f.state.review,null);assert.equal(f.state.posts.length,0);assert.equal(f.state.busy,false);
  }
});

test('同一草稿切技能后已受理的旧编导只入历史，不把旧任务重新绑到新技能',async()=>{
  const f=fixture();f.state.review=null;f.state.selectedTask='';
  const pending=f.run({kind:'generate',request:{tool:'director',prompt:'旧技能要求'}});
  await tick();f.quote.resolve({fingerprint:'old-quote'});await tick();assert.equal(f.state.posts.length,1);
  f.update({skill:'场景种草'});const latest=structuredClone(f.form.current);
  f.submission.resolve({...taskA(),id:'accepted-old-skill'});await pending;
  assert.deepEqual(f.form.current,latest);assert.equal(f.form.current.directorTaskId,undefined);assert.equal(f.state.tasks[0].id,'accepted-old-skill');assert.equal(f.state.selectedTask,'');assert.equal(f.state.review,null);assert.equal(f.state.busy,false);
});

test('同稿输入已变时旧提交失败不污染新输入，仍只GET核对而不重发',async()=>{
  const f=fixture();f.state.review=null;
  const pending=f.run({kind:'generate',request:{tool:'director',prompt:'旧技能要求'}});
  await tick();f.quote.resolve({fingerprint:'old-quote'});await tick();
  f.update({skill:'痛点解决',prompt:'新的创作要求'});const latest=structuredClone(f.form.current);
  f.submission.reject(new Error('旧技能未知结果'));await pending;
  assert.deepEqual(f.form.current,latest);assert.equal(f.state.error,'');assert.equal(f.state.posts.length,1);assert.equal(f.state.refreshes,1);assert.equal(f.state.busy,false);
});

test('费用确认已打开后改模型参数，旧确认回调不可重新给旧请求授权',async()=>{
 const f=fixture();f.state.review=null;
 const action={kind:'generate',request:{tool:'video',prompt:'已确认的旧导演稿',settings:{modelId:'old-model',duration:15}}};
 const opened=f.run(action,undefined,true);await tick();f.quote.resolve({fingerprint:'original-quote'});await opened;
 const previousConfirmation=f.state.review;assert(previousConfirmation);
 f.update({settings:{...f.form.current.settings,modelId:'new-model',count:2,providerParams:{resolution:'1080p'}}});
 const current=structuredClone(f.form.current),pending=f.run(previousConfirmation.action,previousConfirmation.quote,false,previousConfirmation.scope);
 await tick();if(f.state.posts.length)f.submission.resolve(taskA());await pending;
 assert.equal(f.state.posts.length,0,'The previous visible confirmation must never authorize an old request under a changed form');
 assert.equal(f.state.quotes.length,1,'Stale confirmation is rejected before a new quote or submission');
 assert.deepEqual(f.form.current,current);
});

test('兼容模型、分辨率和数量变更保留创意稿；素材、角色、语言、声音与目标时长变更解除旧稿绑定',()=>{
 const makeRequest=compile(named(workspace.body.statements,'creationRequest').getText(ast),{tool:'video',isSet:false,assets:[{id:'cup',mime:'image/png'}],mediaType:asset=>asset.mime.split('/')[0],MODULES:Array.from({length:9},(_,index)=>'模块'+index)},'creationRequest');
 for(const patch of [{settings:{...oldDraft().settings,modelId:'another-compatible-model'}},{settings:{...oldDraft().settings,resolution:'1080p',count:2,providerParams:{mode:'image-to-video'}}}]){
  const f=fixture({...oldDraft(),director:false}),original=structuredClone(f.form.current.directorPlan);f.update(patch);assert.deepEqual(f.form.current.directorPlan,original);assert.equal(f.form.current.directorTaskId,'director-a');assert.equal(makeRequest(f.form.current).tool,'video','Compatible parameter changes quote video generation, never automatically charge for a new director plan');
 }
 for(const patch of [{selected:['other-cup']},{assetRoles:{cup:'background'}},{roleIds:['another-role']},{settings:{...oldDraft().settings,language:'英文'}},{settings:{...oldDraft().settings,audio:false}},{settings:{...oldDraft().settings,targetDuration:240}}]){
  const f=fixture();f.update(patch);assert.equal(f.form.current.directorPlan,undefined,JSON.stringify(patch));assert.equal(f.form.current.directorTaskId,undefined,'The outdated director cannot remain directly applicable');
 }
});

test('旧费用确认在表单变化时从可见弹层清除，未变更的特殊请求仍按原snapshot报价和提交',async()=>{
 const effect=workspace.body.statements.find(node=>ts.isExpressionStatement(node)&&node.expression.expression?.getText(ast)==='useEffect'&&node.getText(ast).includes('setCreditReview(review=>')).expression.arguments[0];
 const f=fixture();f.state.review=null;
 const request={tool:'prompt',prompt:'从可见导演稿编写提示词',assetIds:['cup'],settings:{duration:240,ratio:'9:16'}},opened=f.run({kind:'generate',request},undefined,true);await tick();f.quote.resolve({fingerprint:'same-frozen-quote'});await opened;
 const confirmation=f.state.review;assert.deepEqual(confirmation.action.request,request);
 const submit=f.run(confirmation.action,confirmation.quote,false,confirmation.scope);await tick();assert.equal(f.state.posts.length,1);assert.deepEqual(f.state.posts[0],{...request,quoteFingerprint:'same-frozen-quote'});assert.deepEqual(f.state.quotes[0],f.state.quotes[1]);f.submission.resolve({id:'prompt-result',tool:'prompt',status:'succeeded'});await submit;
 f.state.review=confirmation;f.update({settings:{...f.form.current.settings,count:2}});
 compile('const effect='+effect.getText(ast),{epoch:f.epoch,data:f.form.current,setCreditReview:value=>{f.state.review=value(f.state.review);}},'effect')();assert.equal(f.state.review,null);
});

test('自动编导240秒回执只绑定当前项目，并把脚本编辑器时间同步为实际规划目标',async()=>{
 const f=fixture({...oldDraft(),director:false,directorPlan:undefined,settings:{...defaults('video').settings,modelId:'ycapi-minimax-h3',duration:15,targetDuration:240}});f.state.review=null;
 const pending=f.run({kind:'generate',request:{tool:'director',settings:{duration:240}}});await tick();f.quote.resolve({fingerprint:'director-240-quote'});await tick();f.submission.resolve({...taskA(),id:'director-240',settings:{duration:240}});await pending;
 assert.equal(f.form.current.directorTaskId,'director-240');assert.equal(f.form.current.director,true);assert.equal(f.form.current.settings.duration,240);assert.equal(f.form.current.settings.targetDuration,undefined);assert.equal(f.state.posts.length,1);
});


test('技能 A→B→A 后迟到的原报价不会重新提交到相同输入',async()=>{
 const f=fixture(),before=structuredClone(f.form.current);const pending=f.run({kind:'generate',request:{tool:'director',prompt:before.prompt}});await tick();
 f.state.review=null;f.submissionContext.current++;f.update({skill:'同城团购'});f.submissionContext.current++;f.update(()=>before);f.quote.resolve({fingerprint:'old-a'});await pending;
 assert.equal(f.state.posts.length,0);assert.deepEqual(f.form.current,before);assert.equal(f.state.review,null);
});
