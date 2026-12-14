import { directorReferenceLabels } from '../src/director-reference-labels.mjs';
import { partialDirectorPlan } from '../src/director-stream.mjs';
import { planningSettings } from '../shared/planning-settings.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { copyBrowserText } from '../src/browser-clipboard.mjs';
import { appliedDirectorDocument } from '../src/applied-director-document.mjs';
import { normalizeModelParameterSettings } from '../shared/model-parameter-settings.mjs';
import { connectedCreativeModel, planningCapability, directorDurationChoices, directorPlanningDurationIssue, creationLanguageLabel } from '../src/director-availability.mjs';
import { createYcapiCatalog } from './ycapi-catalog.mjs';

const source=await readFile(new URL('../src/DirectorComposer.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('DirectorComposer.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length,0);
const code=ast.statements.filter(node=>!ts.isImportDeclaration(node)&&!ts.isExportAssignment(node)).map(node=>node.getText(ast).replace(/^export\s+(?:default\s+)?/,'')).join('\n');
const compiled=ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText;
const id='00000000-0000-4000-8000-000000000001',asset={id,name:'实际参考图.png',alias:'图片1',mime:'image/png',url:'/api/assets/'+id+'/file',kind:'product'};
const scene=(start,end,dialogue)=>({start,end,title:'真实分镜',description:'保持同一只杯子和手柄',camera:'缓慢推进',speaker:dialogue?'妈妈':'',dialogue,prompt:'Keep the same mug and handle.',assetIds:[id]});
const plan={title:'完整导演稿',summary:'一个连续的故事',visualStyle:'柔和自然光',continuity:'杯子保持同一形状',constraints:'不要人物或品牌',subjects:[{id:'mug',title:'参考杯子',description:'只依据实际图片',assetIds:[id]}],scenes:[scene(0,4,'从出发到收获，一整天的陪伴。'),scene(4,25,'给今天留一点从容。')],audioDirections:'保持原已确认对白',audioAssetIds:[],notes:['请人工核对杯子细节。']};
const completed={id:'director-task',tool:'director',status:'succeeded',mode:'live',prompt:'只依据真实参考图编导',assetIds:[id],settings:{duration:25},progress:100,metadata:{director:plan},text:JSON.stringify(plan)};
const text=node=>React.Children.toArray(node.props.children).map(child=>typeof child==='string'||typeof child==='number'?child:React.isValidElement(child)?text(child):'').join('');
const walk=node=>!React.isValidElement(node)?[]:typeof node.type==='function'?walk(node.type(node.props)):[node,...React.Children.toArray(node.props.children).flatMap(walk)];
function harness(extra={}){
 const slots=[],calls=[],effects=[],icons=['ArrowUp','ChevronDown','Copy','Languages','LoaderCircle','Upload','X'];let cursor=0,tree;
 const useState=initial=>{const i=cursor++;if(!(i in slots))slots[i]=initial;return[slots[i],value=>{slots[i]=typeof value==='function'?value(slots[i]):value;}];};
 const useRef=initial=>{const i=cursor++;if(!(i in slots))slots[i]={current:initial};return slots[i];};
 const useEffect=(effect,deps)=>{const i=cursor++,previous=slots[i];if(!previous||deps.some((value,index)=>value!==previous.deps[index]))effects.push(()=>{previous?.cleanup?.();slots[i]={deps:[...deps],cleanup:effect()};});};
 const Icon=props=>React.createElement('svg',props),Voice=()=>null,navigator={clipboard:{writeText:extra.clipboardWrite||(async value=>calls.push(['copy',value]))}};
 const context={React,useState,useRef,useEffect,directorReferenceLabels,partialDirectorPlan,SpeechPromptInput:Voice,navigator,copyBrowserText:value=>copyBrowserText(value,{navigator}),...Object.fromEntries(icons.map(name=>[name,Icon]))};
 const Component=new Function('planningSettings',...Object.keys(context),compiled+';return DirectorComposer;')(planningSettings,...Object.values(context));
 const props={prompt:'',maxLength:12000,materials:[],assets:[asset],assetRoles:{},language:'中文',duration:25,scopeKey:'draft-test',disabled:false,busy:false,onPromptChange:value=>calls.push(['prompt',value]),onPick:value=>calls.push(['pick',value]),onRemove:value=>calls.push(['remove',value]),onPreview:value=>calls.push(['preview',value]),onSettings:()=>calls.push(['settings']),onExit:()=>calls.push(['exit']),onSubmit:async()=>calls.push(['submit']),onApply:()=>calls.push(['apply']),onCancel:()=>calls.push(['cancel']),onRetry:()=>calls.push(['retry']),onResume:value=>calls.push(['resume',value]),...extra};
 const render=()=>{cursor=0;tree=Component(props);effects.splice(0).forEach(effect=>effect());return tree;};render();
 const find=predicate=>walk(tree).find(predicate),button=label=>find(node=>node.type==='button'&&(node.props['aria-label']===label||text(node)===label));
 return{props,calls,render,find,button,html:()=>renderToStaticMarkup(tree),unmount:()=>slots.forEach(slot=>slot?.cleanup?.())};
}

test('场景/设备旧图的错误人物别名不再成为引用名称，预览仍指向原资产',()=>{
 const room={...asset,id:'room',name:'理疗室.webp',alias:'@人物7',kind:'person'},owner={...asset,id:'owner',name:'店内男士.webp',alias:'@人物8',kind:'person'};
 const saved={...plan,subjects:[{id:'room',title:'独立理疗室',description:'空房间',assetIds:[room.id]},{id:'owner',title:'店内男士',description:'人物参考',assetIds:[owner.id]}]};
 const task={...completed,assetIds:[room.id,owner.id],metadata:{director:saved}},before=structuredClone(task);
 const h=harness({assets:[room,owner],materials:[room,owner],task});
 assert.match(h.html(),/独立理疗室.*@图片1/);assert.match(h.html(),/店内男士.*@图片2/);assert.doesNotMatch(h.html(),/@人物7|@人物8/);
 h.find(node=>node.type==='button'&&node.props.title===room.name).props.onClick();assert.deepEqual(h.calls.at(-1),['preview',room]);assert.deepEqual(task,before);
});

test('编导未结束就逐段展示真实JSON内容；半截稿与失败稿都不能应用或复制',()=>{
 const partial='{"title":"门店探访","summary":"只依据空房间","scenes":[{"start":0,"end":10,"title":"进入理疗室","description":"镜头缓缓推进，展示真实房';
 const h=harness({materials:[asset],task:{...completed,status:'running',partialText:partial,metadata:{},text:undefined}});
 const html=h.html();assert.match(html,/门店探访/);assert.match(html,/镜头缓缓推进，展示真实房/);assert.match(html,/正在编写导演稿/);assert.doesNotMatch(html,/&quot;scenes&quot;|undefineds/);assert.equal(h.button('应用脚本'),undefined);assert.equal(h.button('复制当前脚本'),undefined);
 h.props.task={...h.props.task,status:'failed',error:'连接中断'};h.render();assert.match(h.html(),/导演稿尚未完成/);assert.equal(h.button('应用脚本'),undefined);assert.equal(h.calls.length,0);
});

test('遗漏图片仅在明确选择原有镜头后本地恢复，连续点击不会重复恢复或生成',async()=>{
 let resolve,calls=0;const recovery={available:true,requiresNewSubmissions:false,unsubmittedSteps:[],directorReferenceRepair:{fingerprint:'a'.repeat(64),missingAssetIds:[id],scenes:[{id:'director-scene-3',title:'原咨询镜头',start:10,end:15}]}};
 const h=harness({materials:[asset],task:{...completed,status:'failed',metadata:{},error:'遗漏参考图',recovery},onRepair:sceneId=>{assert.equal(sceneId,'director-scene-3');calls++;return new Promise(yes=>resolve=yes);}});
 assert.equal(h.button('保存绑定并恢复原任务').props.disabled,true);
 h.find(node=>node.type==='select'&&node.props['aria-label']==='遗漏图片的辅助参考镜头').props.onChange({target:{value:'director-scene-3'}});h.render();assert.equal(h.button('保存绑定并恢复原任务').props.disabled,false);
 h.button('保存绑定并恢复原任务').props.onClick();h.button('保存绑定并恢复原任务').props.onClick();assert.equal(calls,1);resolve();await delay(0);assert.equal(h.calls.filter(call=>call[0]==='submit').length,0);
});

test('编导空态真实TSX：guide、六条源提示词和三个素材槽，点chip只填入不提交，空素材不能发',async()=>{
 const h=harness(),html=h.html();assert.match(html,/parity-director-guide\.png/);assert.match(html,/你想创作一条什么视频？/);assert.match(html,/描述创作目标，生成脚本；参考素材可选/);
 const recommendations=['直击产品核心痛点','利用新奇场景开场','制造强烈情绪反转','用反常识观点开场','真实痛点引出需求','强烈对比突出差异'];
 for(const value of recommendations){h.button('填入提示词：'+value).props.onClick();assert.deepEqual(h.calls.at(-1),['prompt',value]);}
 assert.equal(h.calls.filter(item=>item[0]==='submit').length,0);assert.equal(h.button('分析素材并生成脚本').props.disabled,true);h.button('分析素材并生成脚本').props.onClick();await delay(0);assert.equal(h.calls.filter(item=>item[0]==='submit').length,0);
 for(const [label,purpose]of[['添加图片','product'],['添加角色','person'],['添加声音','audio']]){h.button(label).props.onClick();assert.deepEqual(h.calls.at(-1),['pick',purpose]);}
 h.button('配置脚本语言和视频时长').props.onClick();h.button('退出编导').props.onClick();assert.deepEqual(h.calls.slice(-2),[['settings'],['exit']]);
});

test('发送只允许真实视觉素材，保留实际任务状态与取消；渲染/重新渲染不自动POST',async()=>{
 const audio={...asset,mime:'audio/wav'},audioOnly=harness({materials:[audio]});assert.equal(audioOnly.button('分析素材并生成脚本').props.disabled,true);
 const h=harness({materials:[asset],task:{...completed,status:'running',progress:43,stage:'读取实际图片并编写脚本'}});assert.match(h.html(),/读取实际图片并编写脚本.*43%/);assert.equal(h.button('分析素材并生成脚本').props.disabled,true);h.render();await delay(0);assert.equal(h.calls.length,0);h.button('取消').props.onClick();assert.deepEqual(h.calls,[['cancel']]);
});

test('成功脚本保留完整时间线与对白，引用按钮真实预览、复制与应用不生成媒体',async()=>{
 const scriptText='0–4s：从出发到收获，一整天的陪伴。\n4–25s：给今天留一点从容。',h=harness({materials:[asset],task:completed,scriptText}),html=h.html();
 assert.match(html,/镜头1｜0–4s/);assert.match(html,/镜头2｜4–25s/);assert(html.includes('从出发到收获，一整天的陪伴。'));assert(html.includes('给今天留一点从容。'));assert.match(html,/保持与禁止/);assert.match(html,/待核对/);
 h.button('复制当前脚本').props.onClick();await delay(0);assert.deepEqual(h.calls[0],['copy',scriptText]);h.button('应用脚本').props.onClick();assert.deepEqual(h.calls[1],['apply']);
 const preview=h.find(node=>node.type==='button'&&node.props.title===asset.name);preview.props.onClick();assert.deepEqual(h.calls[2],['preview',asset]);assert.equal(h.calls.filter(item=>item[0]==='submit').length,0);
});

test('失败/未知记录不自动重发，显式重试描述计费；mock不提供真实应用入口',async()=>{
 const h=harness({task:{...completed,status:'failed',error:'上游结果未知',recovery:{available:false,code:'AMBIGUOUS_UPSTREAM_SUBMISSION'}}});assert.match(h.html(),/未自动重新提交/);assert.equal(h.button('重新编导 · 新任务，可能计费').props.disabled,true);h.render();await delay(0);assert.equal(h.calls.length,0);
 const mock=harness({task:{...completed,mode:'mock'},scriptText:'演示脚本'});assert.match(mock.html(),/禁止使用模拟导演稿/);assert.doesNotMatch(mock.html(),/演示脚本/);assert.equal(mock.button('应用脚本'),undefined);assert.equal(mock.button('复制当前脚本'),undefined);
});

test('显式发送防重入，reject保留输入/错误，不自动再提交；素材列表移除不丢其它引用',async()=>{
 let reject,posts=0;const h=harness({materials:[asset],prompt:'保留当前输入',onSubmit:()=>{posts++;return new Promise((_yes,no)=>{reject=no;});}});
 h.button('分析素材并生成脚本').props.onClick();h.button('分析素材并生成脚本').props.onClick();assert.equal(posts,1);reject(new Error('本次报价尚未确认'));await delay(0);h.render();assert.match(h.html(),/本次报价尚未确认/);assert.equal(h.find(node=>node.type==='textarea').props.value,'保留当前输入');assert.equal(posts,1);
 h.button('查看已选编导素材').props.onClick();h.render();h.button('移除'+asset.name).props.onClick();assert.deepEqual(h.calls.at(-1),['remove',id]);
});

test('Creation实际草稿normalize保留编导任务ID，applyScript完整保留已确认JSON/素材与设置且无生成调用',async()=>{
 const source=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8'),parsed=ts.createSourceFile('CreationWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),named=name=>parsed.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);
 const normalize=new Function(ts.transpileModule(named('defaults').getText(parsed)+'\n'+named('normalize').getText(parsed),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return normalize;')();assert.equal(normalize({director:true,directorTaskId:'known-task'},'video').directorTaskId,'known-task');assert.equal(normalize({},'video').directorTaskId,undefined);
 const workspace=named('CreationWorkspace'),applyNode=workspace.body.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='applyScript');let data={settings:{ratio:'9:16',duration:25},skill:'',warnings:[]},error='',previewTab='生成结果';
 const apply=new Function('update','setError','setPreviewTab','selectedModel',ts.transpileModule(applyNode.getText(parsed),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return applyScript;')(change=>data=change(data),value=>error=value,value=>previewTab=value,undefined);
 apply({...completed,assetRoles:{[id]:'product'},settings:{ratio:'9:16',duration:25,audio:true},skill:'商品展示'});assert.equal(error,'');assert.deepEqual(data.directorPlan,plan);assert.notEqual(data.directorPlan,plan);assert.deepEqual(data.selected,[id]);assert.equal(data.director,false);assert.equal(data.autoDirector,true);assert.equal(data.settings.duration,25);assert.equal(data.directorPlan.scenes[0].dialogue,plan.scenes[0].dialogue);assert.equal(previewTab,'参考示例');
});

test('编导素材缩略图旁直接移除首张/角色/声音，调用原移除回调且不嵌套button、不归档原素材',()=>{
 const person={...asset,id:'owned-person',name:'角色图.png'},audio={...asset,id:'owned-audio',name:'配音.wav',mime:'audio/wav'},second={...asset,id:'second-image',name:'第二张图片.png'};
 const h=harness({materials:[asset,second,person,audio],assets:[asset,second,person,audio],assetRoles:{[person.id]:'person'}});
 for(const selected of [asset,person,audio]){const remove=h.button('移除编导参考素材 '+selected.name);assert(remove);assert.equal(remove.props.disabled,false);remove.props.onClick();}
 assert.deepEqual(h.calls,[['remove',asset.id],['remove',person.id],['remove',audio.id]]);assert.deepEqual(h.props.materials.map(item=>item.id),[asset.id,second.id,person.id,audio.id]);
 assert.equal(h.button('移除编导参考素材 '+second.name),undefined,'多张素材逐张移除，仍有展开的完整列表');
 for(const button of walk(h.render()).filter(node=>node.type==='button'))assert.equal(React.Children.toArray(button.props.children).flatMap(walk).some(child=>child.type==='button'),false);
 h.props.busy=true;h.render();assert.equal(h.button('移除编导参考素材 '+asset.name).props.disabled,true);
});

test('切换编导scope后迟到的提交错误不污染新项目，也不能清除新项目正在提交的锁',async()=>{
 let rejectOld,rejectNew,oldPosts=0,newPosts=0;
 const h=harness({materials:[asset],scopeKey:'video:1:旧技能',onSubmit:()=>{oldPosts++;return new Promise((_ok,reject)=>rejectOld=reject);}});
 h.button('分析素材并生成脚本').props.onClick();assert.equal(oldPosts,1);
 h.props.scopeKey='video:2:新技能';h.props.onSubmit=()=>{newPosts++;return new Promise((_ok,reject)=>rejectNew=reject);};h.render();
 h.button('分析素材并生成脚本').props.onClick();assert.equal(newPosts,1);rejectOld(new Error('旧项目迟到的错误'));await delay(0);h.render();
 assert.doesNotMatch(h.html(),/旧项目迟到的错误/);h.button('分析素材并生成脚本').props.onClick();assert.equal(newPosts,1,'旧finally不能释放新scope的发送锁');
 rejectNew(new Error('当前项目报价尚未确认'));await delay(0);h.render();assert.match(h.html(),/当前项目报价尚未确认/);
});

test('复制结果晚到和卸载后的失败不写入另一份导演稿，未知结果仍只显式恢复',async()=>{
 let resolveCopy;const h=harness({materials:[asset],task:completed,scriptText:'原导演稿正文',clipboardWrite:()=>new Promise(resolve=>resolveCopy=resolve)});
 h.button('复制当前脚本').props.onClick();h.props.task={...completed,id:'new-director-task'};h.render();resolveCopy();await delay(0);h.render();assert.doesNotMatch(h.html(),/已复制/);
 let reject;const pending=harness({materials:[asset],onSubmit:()=>new Promise((_ok,no)=>reject=no)});pending.button('分析素材并生成脚本').props.onClick();pending.unmount();reject(new Error('卸载后旧错误'));await delay(0);assert.doesNotMatch(pending.html(),/卸载后旧错误/);
});

test('新规则240秒稿在可见预览、复制、应用和H3提交中保留同一主体、叙事目的、衔接与声音引用',async()=>{
 const audio={...asset,id:'00000000-0000-4000-8000-000000000002',name:'真实声音.wav',mime:'audio/wav',url:'/api/assets/00000000-0000-4000-8000-000000000002/file'};
 const rich={...plan,audience:'需要可靠杯子的通勤用户',storyGoal:'完整展示杯子的真实使用方式',cta:'查看真实商品详情',audioAssetIds:[audio.id],scenes:Array.from({length:16},(_,index)=>({...scene(index*15,(index+1)*15,index===0?'新稿完整对白':'') ,subjectIds:['mug'],beat:index===0?'hook':index===15?'cta':'value',purpose:'第'+(index+1)+'镜目的',continuityIn:'第'+(index+1)+'镜入镜状态',continuityOut:'第'+(index+1)+'镜出镜衔接',sound:'真实拿杯动作音',music:'低音量配乐'}))};
 const task={...completed,assetIds:[id,audio.id],assetRoles:{[id]:'product',[audio.id]:'audio'},settings:{duration:240,ratio:'9:16',audio:true,language:'中文'},metadata:{director:rich}},untouched=structuredClone(task);
 const source=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8'),parsed=ts.createSourceFile('CreationWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),named=(nodes,name)=>nodes.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name),workspace=named(parsed.statements,'CreationWorkspace');
 const compile=(node,context,name)=>new Function('planningSettings',...Object.keys(context),ts.transpileModule(node.getText(parsed),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return '+name+';')(planningSettings,...Object.values(context));
 const format=compile(named(parsed.statements,'formatDirectorPlan'),{appliedDirectorDocument},'formatDirectorPlan'),scriptText=format(rich,[asset,audio],task.assetIds,task.assetRoles),h=harness({materials:[asset,audio],assets:[asset,audio],task,scriptText});
 for(const value of [rich.audience,rich.storyGoal,rich.cta,'参考杯子','新稿完整对白','第16镜目的','第16镜入镜状态','第16镜出镜衔接','真实拿杯动作音','低音量配乐',audio.name])assert(h.html().includes(value),'Visible script must include '+value);
 h.button('复制当前脚本').props.onClick();await delay(0);assert.deepEqual(h.calls[0],['copy',scriptText]);
 for(const value of ['图片1','声音1','第16镜目的','第16镜入镜状态','第16镜出镜衔接','真实拿杯动作音',rich.cta])assert(scriptText.includes(value),'Copy must include '+value);
 const selectedModel=createYcapiCatalog({config:{ycapi:{apiKey:'offline-ui-only'}}}).list().videos.find(model=>model.id==='ycapi-minimax-h3');
 const modelSettings=compile(named(parsed.statements,'modelSettings'),{normalizeModelParameterSettings},'modelSettings');
 let draft={prompt:'旧需求',selected:[],assetRoles:{},roleIds:[],skill:'',warnings:[],counts:[1,0,0,0,0,0,0,0,0],settings:modelSettings({modelId:selectedModel.id,ratio:'9:16',resolution:'768P',imageResolution:'1k',duration:15,targetDuration:240,audio:true,format:'png',quality:'high',language:'中文',count:1,providerParams:{duration:'15'}},selectedModel)};
 const apply=compile(named(workspace.body.statements,'applyScript'),{update:change=>draft=change(draft),setError:value=>assert.fail(value),setPreviewTab:()=>{},selectedModel,modelSettings},'applyScript');apply(task);
 assert.deepEqual(draft.directorPlan,rich);assert.notEqual(draft.directorPlan,rich);assert.equal(draft.settings.targetDuration,240);assert(draft.settings.duration<=15);assert.equal(Number(draft.settings.providerParams.duration),draft.settings.duration);assert.equal(draft.settings.count,1);assert(Number.isInteger(draft.settings.count));assert.deepEqual(draft.selected,[id,audio.id]);
 const makeRequest=compile(named(workspace.body.statements,'creationRequest'),{tool:'video',isSet:false,assets:[asset,audio],mediaType:item=>item.mime.split('/')[0],MODULES:Array.from({length:9},(_,index)=>'模块'+index)},'creationRequest'),request=makeRequest(draft);
 assert.equal(request.tool,'video');assert.deepEqual(request.directorPlan,rich);assert.deepEqual(request.assetIds,[id,audio.id]);assert.deepEqual(request.assetRoles,task.assetRoles);assert.equal(request.settings.targetDuration,240);assert(request.settings.duration<=15);assert.equal(request.settings.count,1);assert.deepEqual(task,untouched);
 assert.equal(h.calls.filter(item=>item[0]==='submit').length,0,'Reading, copying and applying a script never generate');
});


const readyModel=(id,kind,durations=[])=>({id,name:id,kind,provider:'fixture',protocol:'dashscope-happywan',configured:true,executionMode:'live',configurationStatus:'ready',capabilities:{ratios:['16:9'],resolutions:['480p'],durations,maxImages:2,maxVideos:0,maxAudio:0}});
const happywan=readyModel('HappyWan','video',Array.from({length:42},(_,i)=>i+4)),deepseek=readyModel('DeepSeek','text');

test('real connected catalog separates script text from video rendering and blocks absent visual analysis before submission',()=>{
 const catalog={texts:[deepseek],videos:[happywan],images:[readyModel('Image','image')]};
 assert.equal(planningCapability(catalog,{analysisConfigured:false},[]).textModel.id,'DeepSeek');
 assert.equal(planningCapability(catalog,{analysisConfigured:false},[]).issue,'');
 assert.match(planningCapability(catalog,{analysisConfigured:false},[asset]).issue,/视觉解析尚未接通/);
 assert.equal(planningCapability(catalog,{analysisConfigured:true},[asset]).issue,'');
 assert.match(planningCapability({...catalog,texts:[]},{analysisConfigured:true},[]).issue,/文本模型/);
 assert.equal(connectedCreativeModel({...deepseek,configured:false}),false);
 assert.equal(connectedCreativeModel({...deepseek,configurationStatus:'mapping-required'}),false);
});

test('pure text Director can submit once without fake image requirements; blank and unavailable planning still cannot submit',async()=>{
 const h=harness({prompt:'只根据这段文字策划一支六秒杯子广告，不添加未提供的商品事实。'});
 assert.equal(h.button('分析素材并生成脚本').props.disabled,false);
 await h.button('分析素材并生成脚本').props.onClick();await delay(0);
 assert.equal(h.calls.filter(item=>item[0]==='submit').length,1);
 for(const extra of [{prompt:''},{prompt:'写一个广告脚本',disabled:true}]){
  const blocked=harness(extra);assert.equal(blocked.button('分析素材并生成脚本').props.disabled,true);
  await blocked.button('分析素材并生成脚本').props.onClick();await delay(0);assert.equal(blocked.calls.filter(item=>item[0]==='submit').length,0);
 }
});

const workspaceSource=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8'),workspaceAst=ts.createSourceFile('CreationWorkspace.tsx',workspaceSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const settingsNode=workspaceAst.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='SettingsPanel');
const SettingsPanel=new Function('React','LANGUAGES','directorDurationChoices','directorPlanningDurationIssue','creationLanguageLabel',ts.transpileModule(settingsNode.getText(workspaceAst),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return SettingsPanel;')(React,['中文','英文','泰国','马来西亚','巴西'],directorDurationChoices,directorPlanningDurationIssue,creationLanguageLabel);
function settingsFixture(model,duration){let settings={duration,language:'中文'};const setSettings=change=>settings=change(settings);return {render:()=>SettingsPanel({settings,setSettings,model,director:true,image:false}),get settings(){return settings;}};}

test('actual Director settings render HappyWan 4–45 second controls and apply the selected supported duration',()=>{
 const f=settingsFixture(happywan,6),tree=f.render(),html=renderToStaticMarkup(tree),slider=walk(tree).find(node=>node.type==='input'&&node.props.type==='range');
 assert.equal(slider.props.min,4);assert.equal(slider.props.max,45);assert.equal(slider.props.value,6);
 assert.match(html,/HappyWan.*4–45 秒/);assert.doesNotMatch(html,/240|H3/);
 slider.props.onChange({target:{value:'45'}});assert.equal(f.settings.duration,45);
 assert.deepEqual(directorDurationChoices({...happywan,configured:false}),[]);
});

test('saved 240 second script is retained with an explicit incompatibility; discrete renderers only offer real tiers',()=>{
 const f=settingsFixture(happywan,240),html=renderToStaticMarkup(f.render());
 assert.equal(f.settings.duration,240);assert.match(html,/当前脚本为 240 秒/);assert.match(directorPlanningDurationIssue(happywan,240),/原稿不会自动改写/);
 const discrete=readyModel('FixedVideo','video',[5,10]),d=settingsFixture(discrete,6),tree=d.render(),select=walk(tree).find(node=>node.type==='select');
 const options=walk(tree).filter(node=>node.type==='option');assert.deepEqual(options.map(node=>[node.props.value,!!node.props.disabled]),[[6,true],[5,false],[10,false]]);
 select.props.onChange({target:{value:'10'}});assert.equal(d.settings.duration,10);
 const unavailable=settingsFixture({...happywan,configured:false},6).render();assert.equal(walk(unavailable).find(node=>node.type==='input').props.disabled,true);
});


test('script language labels describe languages while old saved country values remain compatible',()=>{
 const f=settingsFixture(happywan,6);
 for(const [label,value] of [['泰语','泰国'],['马来语','马来西亚'],['葡萄牙语（巴西）','巴西']]){
  const button=walk(f.render()).find(node=>node.type==='button'&&text(node)===label);assert(button,label);button.props.onClick();assert.equal(f.settings.language,value);
  assert.equal(walk(f.render()).find(node=>node.type==='button'&&text(node)===label).props['aria-pressed'],true);
 }
 assert.equal(creationLanguageLabel('中文'),'中文');
});
