import {agentSubmissionTestContext,agentSubmissionTestResponse} from './agent-submission-test-fixture.mjs';
import { validateAgentPreferences } from '../shared/agent-preferences.mjs';
import { agentSessionPath, createAgentSessionState } from '../src/agent-session-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setImmediate as flush} from 'node:timers/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {agentToolCost,agentToolDecisionBody,agentToolSummary,completedAgentMedia,rejectedAgentTool} from '../src/agent-tool-view.mjs';
import {completedAgentText} from '../src/agent-chat-view.mjs';
import {containsSimulation} from '../src/production-response.mjs';
const compile=(text,context,result)=>{const scope={containsSimulation,...context};return new Function(...Object.keys(scope),ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+result+';')(...Object.values(scope));};
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const icon=()=>null,fingerprint='a'.repeat(64),pending=()=>({stepId:'image-1',title:'制作图片',tool:'image',modelId:'toapis-image',modelName:'ToAPIs GPT Image 2',settings:{ratio:'1:1',resolution:'768P',imageResolution:'1k'},count:1,referenceCount:1,quote:{enabled:false,chargeable:false,credits:0,availableCredits:0,sufficientBalance:true,components:[],reason:'billing_disabled'},quoteFingerprint:fingerprint,costNote:'本站积分计费未启用；上游服务按实际用量计费'});
const approvalSource=await readFile(new URL('../src/AgentToolApproval.tsx',import.meta.url),'utf8'),approvalAst=ts.createSourceFile('AgentToolApproval.tsx',approvalSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),approvalNode=approvalAst.statements.find(node=>ts.isFunctionDeclaration(node));
function approvalFixture(value=pending(),onDecision=async()=>{},onRefresh=async()=>{}){
 const slots=[];let cursor=0;
 const useState=initial=>{const i=cursor++;if(!(i in slots))slots[i]=initial;return[slots[i],value=>slots[i]=typeof value==='function'?value(slots[i]):value];};
 const useRef=initial=>{const i=cursor++;if(!(i in slots))slots[i]={current:initial};return slots[i];};
 const Panel=compile(approvalNode.getText(approvalAst).replace(/^export default\s+/,''),{React,useState,useRef,agentToolCost,agentToolDecisionBody,agentToolSummary,Wrench:icon,LoaderCircle:icon},'AgentToolApproval');
 return {render(){cursor=0;return Panel({runId:'run-1',pending:value,onDecision,onRefresh});}};
}
const button=(tree,label)=>walk(tree).find(node=>node.type==='button'&&node.props.children===label);

test('审批显示真实模型、1K和报价；billing disabled不编源站积分或免费',()=>{
 const p=pending(),html=renderToStaticMarkup(approvalFixture(p).render());assert.match(html,/ToAPIs GPT Image 2/);assert.match(html,/分辨率：1K/);assert.match(html,/生成数量：1张/);assert.match(html,/上游按实际用量计费，费用待确认/);assert(!/0\.78|免费|扣除 0 积分|LC Image/.test(html));
 p.quote={...p.quote,enabled:true,chargeable:true,credits:1.25,availableCredits:10};assert.match(agentToolCost(p),/预计扣除 1.25 积分/);
 assert.match(agentToolSummary({...p,tool:'video',settings:{duration:60,resolution:'1080p'}}),/目标时长：60秒/);
});
test('允许/拒绝发精确请求指纹；同步双点击只发送一次，拒绝body无stage',async()=>{
 const calls=[];let resolve;const f=approvalFixture(pending(),(decision,body)=>{calls.push({decision,body});return new Promise(done=>resolve=done);});
 const first=f.render();button(first,'允许').props.onClick();button(first,'允许').props.onClick();assert.equal(calls.length,1);assert.deepEqual(calls[0],{decision:'approve',body:{runId:'run-1',stage:'tool',stepId:'image-1',quoteFingerprint:fingerprint}});assert.equal(button(f.render(),'拒绝').props.disabled,true);
 resolve();await flush();
 const rejected=[];button(approvalFixture(pending(),async(...args)=>rejected.push(args)).render(),'拒绝').props.onClick();await flush();assert.deepEqual(rejected,[['reject',{runId:'run-1',stepId:'image-1',quoteFingerprint:fingerprint}]]);
});
test('未知操作没有自动重POST，必须显式GET核对；余额不足仍允许拒绝',async()=>{
 let posts=0,gets=0;const f=approvalFixture(pending(),async()=>{posts++;throw new TypeError('network lost');},async()=>{gets++;});button(f.render(),'允许').props.onClick();await flush();
 assert.equal(posts,1);assert.equal(button(f.render(),'允许').props.disabled,true);assert.match(renderToStaticMarkup(f.render()),/操作结果未确认/);assert.equal(gets,0);
 button(f.render(),'核对原请求').props.onClick();await flush();assert.equal(gets,1);assert.equal(posts,1);assert.equal(button(f.render(),'允许').props.disabled,false);
 const p=pending();p.quote={...p.quote,enabled:true,chargeable:true,credits:9,sufficientBalance:false};const tree=approvalFixture(p).render();assert.equal(button(tree,'允许').props.disabled,true);assert.equal(button(tree,'拒绝').props.disabled,false);
});

const source=await readFile(new URL('../src/AgentCloudWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('AgentCloudWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),workspace=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='AgentCloudWorkspace'),declarations=workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const declaration=(name,context)=>compile('const '+declarations.find(node=>node.name.getText(ast)===name).getText(ast),context,name);
const sampleRun=()=>({id:'run-1',prompt:'生成图片',mode:'live',status:'awaiting_tool_approval',approvalMode:'request',approvalScope:'tools',assetIds:[],plan:{summary:'生成一张图'},steps:[{id:'image-1',title:'生成图片',tool:'image',prompt:'a cup',assetIds:[],dependsOn:[]}],pendingToolApproval:pending()});
test('真实create/messages都显式tools；旧all轮次仍保留原审批而不混入新卡',async()=>{
 const calls=[];
 for(const id of['','session-a']){
  const guard=createAgentSessionState();guard.select(id);
  const send=declaration('send',{...agentSubmissionTestContext(),sessionState:{current:guard},mounted:{current:true},agentSessionPath,onNavigate:()=>{},submitting:{current:false},locked:false,loading:false,prompt:'生成图片',attachments:[],roleAssetIds:{},preferences:{},validateAgentPreferences,approval:'request',titleRevision:{current:0},setBusy:()=>{},setError:()=>{},setApprovalMenu:()=>{},setAddMenu:()=>{},id,endpoint:'/api/agent/sessions',post:body=>({method:'POST',body:JSON.stringify(body)}),workspaceRequest:async(path,options)=>{calls.push({path,body:JSON.parse(options.body)});return agentSubmissionTestResponse({id:id||'created'},JSON.parse(options.body),id?'message':'create');},adopt:()=>{},protectTitle:value=>value,setPrompt:()=>{},setAttachments:()=>{},setRoleAssetIds:()=>{},summaries:async()=>{},errorText:error=>error.message});await send();
 }
 assert.deepEqual(calls.map(call=>call.path),['/api/agent/sessions','/api/agent/sessions/session-a/messages']);assert(calls.every(call=>call.body.approvalScope==='tools'&&call.body.approvalMode==='request'));
 const run={...sampleRun(),approvalScope:undefined,status:'awaiting_plan_approval',plan:undefined,pendingToolApproval:undefined,steps:[]},actions=[];
 const render=declaration('renderRun',{React,latest:run,rejectedAgentTool,completedAgentText,runElapsed:()=>null,copyButton:()=>null,statusNames:{awaiting_plan_approval:'等待批准'},Hand:icon,busy:false,act:(...args)=>actions.push(args)}),tree=render(run);
 const approve=walk(tree).find(node=>node.type==='button'&&node.props.children==='批准规划');assert(approve);approve.props.onClick();assert.deepEqual(actions,[['approve',{runId:run.id,stage:'plan'}]]);assert(!walk(tree).some(node=>node.type==='AgentToolApproval'));
});
test('真实tools结果折叠过程，进度用真实stage/progress；拒绝旧轮绝无resume按钮',()=>{
 const run=sampleRun(),AgentToolApproval=()=>null,ResultMedia=()=>null,context=()=>({React,AgentMessage:()=>null,runElapsed:()=>null,busy:false,latest:run,locked:true,loading:false,rejectedAgentTool,statusNames:{running:'正在执行',awaiting_tool_approval:'等待工具批准',cancelled:'已停止'},Wrench:icon,LoaderCircle:icon,AgentToolApproval,act:async()=>{},refreshTool:async()=>{},copyButton:()=>null,ResultMedia,setPreviewAsset:()=>{}}),tools=declaration('renderToolsRun',context());
 let nodes=walk(tools(run,false,true,1));assert(nodes.find(node=>node.type==='details'&&node.props.className==='agc-tool-process'));assert(nodes.find(node=>node.type===AgentToolApproval));
 run.status='running';run.pendingToolApproval=undefined;run.steps[0].task={id:'task',status:'running',stage:'正在等待真实图片任务',progress:42,outputs:[]};nodes=walk(tools(run,false,false,0));assert.equal(nodes.find(node=>node.type==='progress').props.value,42);assert.match(renderToStaticMarkup(tools(run,false,false,0)),/正在等待真实图片任务/);assert(!/预计还要|剩余.*分钟/.test(renderToStaticMarkup(tools(run,false,false,0))));
 run.status='cancelled';run.toolRejected={stepId:'image-1',at:'now'};run.errorCode='AGENT_TOOL_REJECTED';run.steps[0].task=undefined;
 const render=declaration('renderRun',{...context(),completedAgentText,runElapsed:()=>null,renderToolsRun:tools});nodes=walk(render(run));assert(!nodes.some(node=>node.props.className==='agc-resume'));assert(!nodes.some(node=>node.type===AgentToolApproval));
});

test('报价确认跟在本轮已完成文字、图片和导演稿后面，保留原步骤和报价指纹，不出现在长结果顶部',()=>{
 const run=sampleRun();Object.assign(run,{prompt:'继续按已有导演稿生成带货视频',pendingToolApproval:{...pending(),stepId:'video',tool:'video',modelId:'ycapi-minimax-h3'}});
 run.steps=[{id:'analysis',tool:'text',task:{id:'analysis-task',tool:'chat',mode:'live',status:'succeeded',text:'已完成素材分析',outputs:[]}},{id:'image',tool:'image',task:{id:'image-task',status:'succeeded',outputs:[{id:'image-output',name:'已生成商品图',mime:'image/png'}]}},{id:'director',tool:'director',task:{id:'director-task',status:'succeeded',text:'已完成的长导演稿'.repeat(100),metadata:{director:{scenes:[]}},outputs:[]}},{id:'video',tool:'video'}];
 let approvalProps;const actions=[],AgentToolApproval=props=>{approvalProps=props;return React.createElement('section',{'aria-label':'任务确认'},'当前视频真实报价确认');};
 const render=declaration('renderToolsRun',{React,AgentMessage:({text})=>React.createElement('p',null,text),DirectorScript:()=>React.createElement('div',null,'正式导演稿正文最后一镜'),runElapsed:()=>null,busy:false,latest:run,locked:true,loading:false,rejectedAgentTool,statusNames:{awaiting_tool_approval:'等待工具批准'},Wrench:icon,LoaderCircle:icon,AgentToolApproval,act:async(...args)=>actions.push(args),refreshTool:async()=>{},copyButton:()=>null,ResultMedia:({asset})=>React.createElement('div',null,asset.name),setPreviewAsset:()=>{},openRegionEditor:()=>{},processMedia:()=>{},directorResultText:task=>task.text,assets:[]});
 const html=renderToStaticMarkup(render(run,false,true,1));for(const content of ['已完成素材分析','已生成商品图','正式导演稿正文最后一镜'])assert(html.indexOf(content)<html.indexOf('当前视频真实报价确认'),content);
 assert.equal((html.match(/aria-label="任务确认"/g)||[]).length,1);assert.equal(approvalProps.runId,run.id);assert.equal(approvalProps.pending,run.pendingToolApproval);
 const body={runId:run.id,stage:'tool',stepId:'video',quoteFingerprint:fingerprint};approvalProps.onDecision('approve',body);assert.deepEqual(actions,[['approve',body,true]]);
});

test('新报价和重新核价都跟随到聊天底部，用户正在翻阅旧消息时保留位置',()=>{
 const effect=workspace.body.statements.find(node=>ts.isExpressionStatement(node)&&node.expression.expression?.getText(ast)==='useEffect'&&node.getText(ast).includes('scroll.current?.scrollTo'));
 assert(effect);const dependency=effect.expression.arguments[1].getText(ast);assert(dependency.includes('pendingToolApproval?.stepId'));assert(dependency.includes('pendingToolApproval?.quoteFingerprint'));
 const calls=[],followReply={current:true},scroll={current:{scrollHeight:4567,scrollTo:value=>calls.push(value)}},latest={steps:[]};
 const follow=compile('const follow='+effect.expression.arguments[0].getText(ast),{followReply,scroll,latest},'follow');follow();assert.deepEqual(calls,[{top:4567,behavior:'smooth'}]);
 followReply.current=false;scroll.current.scrollHeight=9876;follow();assert.equal(calls.length,1,'不把正在读旧消息的用户强制拖走');
});
test('成功媒体才进入当前会话摘要；图片点击真实lightbox，局部编辑仅调用已提供的真实回调',()=>{
 const uuid='00000000-0000-4000-8000-000000000001',asset={id:uuid,name:'实际图片.png',mime:'image/png',url:'https://external.example/image',size:50},foreign={...asset,id:'00000000-0000-4000-8000-000000000002'};
 const session={id:'a',runs:[{assetIds:[foreign.id],steps:[{task:{id:'made',status:'succeeded',mode:'live',outputs:[asset],text:'结果描述'}},{task:{id:'pending',status:'running',mode:'live',outputs:[foreign]}}]}]};assert.deepEqual(completedAgentMedia(session,[foreign]).map(asset=>asset.id),[uuid]);assert.deepEqual(completedAgentMedia({id:'b',runs:[]},[asset,foreign]),[]);
 const node=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='ResultMedia'),Result=compile(node.getText(ast),{React,SourceIcon:icon,Pencil:icon,ArrowDownToLine:icon},'ResultMedia'),calls=[];
 let nodes=walk(Result({asset,onPreview:value=>calls.push(['preview',value.id])}));nodes.find(node=>node.props['aria-label']==='预览'+asset.name).props.onClick();assert.deepEqual(calls,[['preview',uuid]]);assert(!nodes.some(node=>node.type==='button'&&React.Children.toArray(node.props.children).includes('局部编辑')));assert.equal(nodes.find(node=>node.type==='a').props.href,'/api/assets/'+uuid+'/file?download=1');
 nodes=walk(Result({asset,onPreview:()=>{},onEdit:value=>calls.push(['mask-editor',value.id])}));nodes.find(node=>node.type==='button'&&React.Children.toArray(node.props.children).includes('局部编辑')).props.onClick();assert.deepEqual(calls.at(-1),['mask-editor',uuid]);
});

test('视频结果四个处理入口传递同一成品，下载仍为真实原文件',()=>{
 const asset={id:'actual-video',mime:'video/mp4',name:'成片.mp4',url:'/api/assets/actual-video/file'},calls=[];
 // Player behavior runs independently in source-video-player.test; this boundary
 // verifies the actual Agent wrapper forwards this exact result file and name.
 const SourceVideoPlayer=props=>React.createElement('video',{src:props.src,'aria-label':props.name});
 const videoNode=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='ResultVideo'),ResultVideo=compile(videoNode.getText(ast),{React,SourceVideoPlayer},'ResultVideo');
 const wrapped=ResultVideo({asset,url:'/api/assets/actual-video/file'});assert.equal(wrapped.type,SourceVideoPlayer);assert.equal(wrapped.props.src,'/api/assets/actual-video/file');assert.equal(wrapped.props.name,asset.name);
 const node=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='ResultMedia'),Result=compile(node.getText(ast),{React,SourceIcon:icon,ResultVideo,Pencil:icon,Film:icon,Sparkles:icon,Subtitles:icon,Eraser:icon,ArrowDownToLine:icon},'ResultMedia');
 const tree=Result({asset,onPreview:()=>{},onProcess:(value,path)=>calls.push([value.id,path])}),nodes=walk(tree);
 for(const label of ['视频编辑','画质增强','字幕擦除','水印擦除'])nodes.find(node=>node.type==='button'&&React.Children.toArray(node.props.children).includes(label)).props.onClick();
 assert.deepEqual(calls,[['actual-video','/editor'],['actual-video','/toolbox/video-quality-enhance'],['actual-video','/toolbox/video-subtitle-erase'],['actual-video','/toolbox/video-watermark-remove']]);
 assert.match(renderToStaticMarkup(tree),/<video[^>]+src="\/api\/assets\/actual-video\/file"/);assert.equal(nodes.find(node=>node.type==='a').props.href,'/api/assets/actual-video/file?download=1');
});

test('本地处理审批使用真实工具、引擎和确认区域，计费信息不冒充生图',()=>{
 for(const tool of ['quality','erase']){
  const p={...pending(),tool,modelName:tool==='quality'?'FFmpeg':'LaMa',settings:{resolution:'720p',category:'subtitle',regions:[{x:.1,y:.8,width:.8,height:.1}]},costNote:'本机执行'};
  const html=renderToStaticMarkup(approvalFixture(p).render());
  assert.match(html,tool==='quality'?/画质增强/:/字幕擦除/);assert.match(html,/将在本机处理视频/);assert.match(html,/处理数量：1段/);assert(!/图片生成|上游按实际用量计费/.test(html));
  if(tool==='erase')assert.match(html,/已确认 1 个区域/);
 }
});

test('视频审批按实际视频resolution显示，不被共用图片默认imageResolution误导；图片增强按源媒体标注',()=>{
 const video={...pending(),tool:'video',settings:{resolution:'480p',imageResolution:'2k',duration:4}};
 const html=renderToStaticMarkup(approvalFixture(video).render());assert.match(html,/分辨率：480P/);assert(!html.includes('分辨率：2K'));assert.match(html,/目标时长：4秒/);
 const picture={...pending(),tool:'quality',sourceKind:'image',settings:{resolution:'original'},modelName:'FFmpeg'};
 const imageHtml=renderToStaticMarkup(approvalFixture(picture).render());assert.match(imageHtml,/将在本机处理图片/);assert.match(imageHtml,/处理数量：1张/);assert.match(imageHtml,/分辨率：原始/);assert(!imageHtml.includes('处理视频')); 
});

test('H3长片审批显示真实成片目标，不把15秒上游分段当作240秒项目的总时长',()=>{
 const p={...pending(),tool:'video',modelId:'ycapi-minimax-h3',modelName:'海螺 H3',settings:{duration:15,targetDuration:240,resolution:'768p',providerParams:{duration:'15'}},count:1};
 const html=renderToStaticMarkup(approvalFixture(p).render());assert.match(html,/目标时长：240秒/);assert(!html.includes('目标时长：15秒'));
 assert.match(agentToolSummary({...p,settings:{duration:8,resolution:'768p'}}),/目标时长：8秒/);
});

test('审批按实际可用积分与费用比较；宽松余额标志不能允许不足余额，坏报价只能核对',async()=>{
 for(const availableCredits of [0,1]){
  const p=pending(),calls=[];p.quote={...p.quote,enabled:true,chargeable:true,credits:2,availableCredits,sufficientBalance:true};
  const f=approvalFixture(p,async(...args)=>calls.push(args)),tree=f.render();assert.equal(button(tree,'允许').props.disabled,true);assert.equal(button(tree,'拒绝').props.disabled,false);
  button(tree,'允许').props.onClick();await flush();assert.equal(calls.length,0);
 }
 for(const availableCredits of [NaN,Infinity,-1]){
  const p=pending();p.quote={...p.quote,availableCredits};const tree=approvalFixture(p).render();assert.equal(button(tree,'允许').props.disabled,true);assert(button(tree,'核对原请求'));
 }
});

test('未受理的文字核价失败只凭服务端安全恢复标记提供显式恢复，错误码或未知提交不能自行放行',()=>{
 const base={id:'quote-run',prompt:'你好',mode:'live',status:'failed',approvalMode:'request',approvalScope:'tools',assetIds:[],steps:[],errorCode:'CREDIT_QUOTE_REQUIRED',error:'请先获取并确认当前模型与参数的人民币报价'};
 const recovery={available:true,requiresNewSubmissions:true,reason:'原请求在核价前被拒绝，可重新核价后继续'};
 const render=(run,latest=run)=>{
  const calls=[],context={React,latest,busy:false,rejectedAgentTool,completedAgentText,runElapsed:()=>null,copyButton:()=>null,statusNames:{failed:'执行中断'},Wrench:icon,LoaderCircle:icon,act:(...args)=>calls.push(args)};
  const renderToolsRun=declaration('renderToolsRun',context),renderRun=declaration('renderRun',{...context,renderToolsRun});
  return {tree:renderRun(run),calls};
 };
 for(const marker of [undefined,{available:false,requiresNewSubmissions:true},{available:true,requiresNewSubmissions:false}]){
  const f=render({...base,...(marker?{recovery:marker}:{})});assert(!walk(f.tree).some(node=>node.props.className==='agc-resume'));assert.equal(f.calls.length,0);
 }
 const run={...base,recovery},allowed=render(run),resume=walk(allowed.tree).find(node=>node.props.className==='agc-resume');
 assert(resume);assert.match(renderToStaticMarkup(allowed.tree),/重新核价并继续/);assert.match(renderToStaticMarkup(allowed.tree),/原请求在核价前被拒绝/);assert.equal(allowed.calls.length,0,'显示恢复入口不会自动提交');
 resume.props.onClick();assert.deepEqual(allowed.calls,[['resume',{runId:'quote-run',allowNewSubmissions:true}]]);
 for(const blocked of [{...run,errorCode:'AGENT_TOOL_REJECTED'},{...run,steps:[{id:'prior',tool:'text',taskId:'known-task',task:{id:'known-task',status:'failed',recovery:{available:false}}}]}]){
  const f=render(blocked);assert(!walk(f.tree).some(node=>node.props.className==='agc-resume'));assert.equal(f.calls.length,0);
 }
 const old=render(run,{...run,id:'newer-run'});assert(!walk(old.tree).some(node=>node.props.className==='agc-resume'));
});

test('发送区常驻人民币文字计费说明与输入框关联，自动和逐工具批准不承诺免费或虚构价格',()=>{
 let notice;
 const visit=node=>{
  if(ts.isJsxElement(node)&&node.openingElement.attributes.properties.some(attribute=>ts.isJsxAttribute(attribute)&&attribute.name.getText(ast)==='className'&&attribute.initializer?.text==='agc-billing-notice'))notice=node;
  ts.forEachChild(node,visit);
 };
 visit(workspace);assert(notice);
 for(const approval of ['request','auto']){
  const element=compile('const notice=('+notice.getText(ast)+')',{React,approval},'notice'),html=renderToStaticMarkup(element);
  assert.match(html,/文字规划、回复与编导/);assert.match(html,/电商-api当前人民币价目表计费/);assert.doesNotMatch(html,/免费|¥\s*\d|\$\s*\d/);
  assert.match(html,approval==='request'?/图片、视频等工具逐项确认/:/工具调用也会自动执行并扣除积分/);
 }
 assert(source.includes('aria-describedby="agent-billing-notice"'));
 assert(!source.includes('需要消耗积分的操作由你批准'));
});
