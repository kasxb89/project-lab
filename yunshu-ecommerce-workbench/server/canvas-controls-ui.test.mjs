import {modelParameterDescription,modelParameterOptionLabel} from '../src/model-parameter-copy.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';
import {createYcapiCatalog} from './ycapi-catalog.mjs';
import {selectCanvasModel,canvasTaskInput,validateCanvasGeneration,dependsOn,normalizeCanvasNode} from '../shared/canvas-workflow.mjs';
import {modelMaterialRequirements,modelParameterFields,updateModelParameter} from '../shared/model-parameter-settings.mjs';
import {stagedVideoTargetDurationRange,validStagedVideoTargetDuration,videoDurationHint} from '../shared/video-duration-limits.mjs';

const source=await readFile(new URL('../src/CanvasWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CanvasWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='CanvasWorkspace');
const declaration=name=>component.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]).find(node=>node.name.getText(ast)===name);
const compile=(code,context,result)=>new Function(...Object.keys(context),ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+result)(...Object.values(context));
const elements=[];const visit=node=>{if(ts.isJsxElement(node)||ts.isJsxSelfClosingElement(node))elements.push(node);ts.forEachChild(node,visit);};visit(component);
const opening=node=>ts.isJsxElement(node)?node.openingElement:node,attribute=(node,name)=>opening(node).attributes.properties.find(property=>property.name?.getText(ast)===name)?.initializer;
const byClass=cls=>elements.find(node=>attribute(node,'className')?.getText(ast)==='"'+cls+'"');
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const icon=()=>null;
const parameterSource=await readFile(new URL('../src/ModelParameterSettings.tsx',import.meta.url),'utf8'),parameterAst=ts.createSourceFile('ModelParameterSettings.tsx',parameterSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const parameterFunctions=['matching','fileSizeLimit','Field','ModelParameterSettings'].map(name=>parameterAst.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name).getText(parameterAst).replace(/^export default /,''));
const ActualModelParameters=compile(parameterFunctions.join('\n'),{React,modelParameterDescription,modelParameterOptionLabel,modelMaterialRequirements,modelParameterFields,updateModelParameter,stagedVideoTargetDurationRange,validStagedVideoTargetDuration,videoDurationHint},'ModelParameterSettings');
const renderedWalk=node=>!React.isValidElement(node)?[]:typeof node.type==='function'?renderedWalk(node.type(node.props)):[node,...React.Children.toArray(node.props.children).flatMap(renderedWalk)];
const parameterElement=elements.find(node=>opening(node).tagName.getText(ast)==='ModelParameterSettings');
function canvasParameterHarness(initial,model){
 const recordRef={current:{data:{nodes:[structuredClone(initial)]}}},patches=[];
 const update=patch=>{patches.push(patch);recordRef.current={...recordRef.current,data:{...recordRef.current.data,...patch}};};
 const patchNode=compile('const '+declaration('patchNode').getText(ast),{recordRef,dependsOn,update},'patchNode');
 const current=()=>recordRef.current.data.nodes[0];
 const render=()=>renderedWalk(compile('const element='+parameterElement.getText(ast),{React,node:current(),model,active:false,workflowRunning:false,patchNode,ModelParameterSettings:ActualModelParameters},'element'));
 return {recordRef,patchNode,current,render,patches};
}
const defaultDeclaration=ast.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]).find(node=>node.name.getText(ast)==='defaultSettings');
const actualDefaults=compile('const '+defaultDeclaration.getText(ast),{},'defaultSettings');
const nativeModel=id=>({...createYcapiCatalog().get(id),executionMode:'live'});
const videoNode=()=>({id:'native-video',title:'测试视频',type:'video',prompt:'红色小球缓慢旋转',text:'',assetIds:[],dependencies:[],settings:{...actualDefaults('video'),modelId:'minimax-h3',resolution:'768P'}});

test('实际模型切换和模式按钮：旧抽帧mode不冲突，连续模式/时长改动进入同一240秒H3请求',()=>{
 const model=nativeModel('ycapi-minimax-h3'),harness=canvasParameterHarness(videoNode(),model);
 const select=elements.find(node=>opening(node).tagName.getText(ast)==='select'&&attribute(node,'aria-label')?.getText(ast)==="{node.title+'生成模型'}");assert(select);
 const renderedSelect=compile('const element='+select.getText(ast),{React,node:harness.current(),model,modelChoices:[model],patchNode:harness.patchNode,normalizeCanvasNode,selectCanvasModel},'element');
 renderedSelect.props.onChange({target:{value:model.id}});
 assert.equal(harness.current().settings.mode,undefined);assert.equal(harness.current().settings.providerParams.mode,'first-frame');
 const controls=harness.render(),textMode=controls.find(node=>node.type==='button'&&node.props['aria-label']?.includes('文生视频')),target=controls.find(node=>node.type==='input'&&node.props['aria-label']==='目标成片时长（秒）');assert(textMode);assert(target);
 textMode.props.onClick();target.props.onChange({target:{value:'240'}});
 const current=harness.current();assert.equal(current.settings.providerParams.mode,'text-to-video');assert.equal(current.settings.targetDuration,240);assert.equal(current.settings.duration,15);assert.equal(current.settings.mode,undefined);
 assert.equal(harness.render().find(node=>node.type==='button'&&node.props['aria-label']?.includes('文生视频')).props['aria-pressed'],true);
 assert.doesNotThrow(()=>validateCanvasGeneration(current,model,[]));const input=canvasTaskInput(current,[current],[],model);
 assert.equal(input.tool,'video');assert.equal(input.settings.modelId,model.id);assert.equal(input.settings.providerParams.mode,'text-to-video');assert.equal(input.settings.targetDuration,240);assert.equal(Number(input.settings.providerParams.duration),15);assert.deepEqual(input.assetIds,[]);
 const footer=byClass('cw-node-footer'),button=elements.find(node=>opening(node).tagName.getText(ast)==='button'&&node.pos>=footer.pos&&node.end<=footer.end);
 const execute=compile('const button='+button.getText(ast),{React,node:current,referencedIds:[],busy:'',active:false,workflowRunning:false,recoveryState:'new',needsRecoveryApproval:false,issue:'',safeResume:false,explicitNewTask:false,LoaderCircle:icon,SourceIcon:icon},'button');assert.equal(execute.props.disabled,false);
});

test('实际参数回调：同模型使用最新节点，旧模型回调及已删节点不能覆盖当前参数与素材顺序',()=>{
 const model=nativeModel('ycapi-minimax-h3'),initial=selectCanvasModel(videoNode(),model),harness=canvasParameterHarness(initial,model);
 const controls=harness.render(),textMode=controls.find(node=>node.type==='button'&&node.props['aria-label']?.includes('文生视频')),target=controls.find(node=>node.type==='input'&&node.props['aria-label']==='目标成片时长（秒）');assert(textMode);assert(target);
 harness.patchNode(initial.id,{assetIds:['second','first']});textMode.props.onClick();target.props.onChange({target:{value:'240'}});
 assert.deepEqual(harness.current().assetIds,['second','first']);assert.equal(harness.current().settings.providerParams.mode,'text-to-video');
 const replacement=nativeModel('ycapi-wan-3-0'),next=selectCanvasModel(harness.current(),replacement);harness.patchNode(initial.id,{settings:next.settings});const before=structuredClone(harness.current());
 const patchCount=harness.patches.length;textMode.props.onClick();target.props.onChange({target:{value:'15'}});assert.deepEqual(harness.current(),before,'已渲染的H3控件不能写入后选的Wan模型');assert.equal(harness.patches.length,patchCount,'过时回调不新建待保存修订');
 harness.recordRef.current.data.nodes=[];assert.doesNotThrow(()=>textMode.props.onClick());assert.deepEqual(harness.recordRef.current.data.nodes,[]);
});

test('实际模型选择使用最新参数而非旧render，素材和用途绑定保留原顺序',()=>{
 const model=nativeModel('ycapi-minimax-h3'),harness=canvasParameterHarness(videoNode(),model);
 const select=elements.find(node=>opening(node).tagName.getText(ast)==='select'&&attribute(node,'aria-label')?.getText(ast)==="{node.title+'生成模型'}"),rendered=compile('const element='+select.getText(ast),{React,node:harness.current(),model,modelChoices:[model],patchNode:harness.patchNode,normalizeCanvasNode,selectCanvasModel},'element');
 harness.patchNode(harness.current().id,{settings:{...harness.current().settings,duration:12},assetIds:['second','first'],assetRoles:{second:'background',first:'person'}});
 rendered.props.onChange({target:{value:model.id}});
 assert.equal(harness.current().settings.duration,12);assert.equal(harness.current().settings.targetDuration,12);assert.deepEqual(harness.current().assetIds,['second','first']);assert.deepEqual(harness.current().assetRoles,{second:'background',first:'person'});
});

test('实际设置弹层定位：底部与左右边缘、缩放、内容变高和窗口缩小仍在可视区，summary留可关闭间隙',()=>{
 const run=({zoom=1,left=-20,top=640,width=1280,height=720,natural=600,floating=false}={})=>{
  const style={},anchor={left,top,bottom:top+20*zoom},surface={left:0,top:0,right:width,bottom:height};
  const panel={style,scrollHeight:natural,getBoundingClientRect:()=>({width:Math.min(360,Number.parseFloat(style.maxWidth)||Infinity)*zoom,height:Math.min(natural,Number.parseFloat(style.maxHeight)||370)*zoom})};
  const details={open:true,querySelector:selector=>selector.includes('summary')?{getBoundingClientRect:()=>anchor}:panel,getBoundingClientRect:()=>({left,top})};
  const parentElement=floating?{querySelector:()=>({getBoundingClientRect:()=>({left:12,right:68,width:56})}),querySelectorAll:selector=>[{getBoundingClientRect:()=>selector.includes('cw-bottom-controls')?{top:height-100,bottom:height-10,width:180}:{top:30,bottom:64,width:160}}]}:undefined;
  const position=compile('const '+declaration('positionNodeSettings').getText(ast),{viewport:{current:{getBoundingClientRect:()=>surface,parentElement}},camera:{zoom},window:{innerWidth:width,innerHeight:height}},'positionNodeSettings');position(details);
  const rect=panel.getBoundingClientRect(),actual={left:left+Number.parseFloat(style.left)*zoom,top:top+Number.parseFloat(style.top)*zoom,width:rect.width,height:rect.height};
  assert(actual.left>=8-1e-6);assert(actual.left+actual.width<=width-8+1e-6);assert(actual.top>=8-1e-6);assert(actual.top+actual.height<=height-8+1e-6);
  assert(actual.top+actual.height<=anchor.top-8+1e-6||actual.top>=anchor.bottom+8-1e-6,'弹层不得覆盖仍可点击的summary');if(floating){assert(actual.top>=72);assert(actual.top+actual.height<=height-108+1e-6,'不被底部缩放或小地图覆盖');}return{style,position,details};
 };
 run();run({left:1200,top:650});run({zoom:2.5,left:-140,top:600,width:800,height:650});run({zoom:.25,left:1250,top:610});run({left:25,top:25,natural:150});run({left:200,top:320,width:520,height:560,natural:1800});
 const narrow=run({left:-20,top:640,width:641,height:978,floating:true});assert.equal(-20+Number.parseFloat(narrow.style.left),76,'不被左侧12–68工具栏遮住');
});

test('实际pointer入口：抓手/Alt/中键不捕获控件和整个设置面板，背景与节点主体仍可平移',()=>{
 for(const trigger of [{tool:'hand',button:0,altKey:false},{tool:'pointer',button:0,altKey:true},{tool:'pointer',button:1,altKey:false}]){
  const drag={current:null},captures=[],target={closest:selector=>{assert(selector.includes('.cw-node-config'));assert(selector.includes('summary'));return {}}},background={closest:()=>null},context={tool:trigger.tool,drag,camera:{x:10,y:20},nodes:[{id:'node',x:100,y:200}],multi:[],readonly:false,setSelected:()=>{},setMulti:()=>{},setMenu:()=>{}};
  const start=compile('const '+declaration('startDrag').getText(ast),context,'startDrag'),event={...trigger,target,currentTarget:{setPointerCapture:id=>captures.push(id)},pointerId:1,clientX:50,clientY:75,stopPropagation:()=>{}};
  start(event);assert.equal(drag.current,null);assert.deepEqual(captures,[]);
  start({...event,target:background});assert.equal(captures.length,1);assert.equal(drag.current.startX,10);assert.equal(drag.current.startY,20);
  drag.current=null;start({...event,target:background},context.nodes[0]);assert.equal(captures.length,2);assert.deepEqual(drag.current.positions,[{id:'node',x:100,y:200}]);
 }
});

test('实际滚轮入口：设置面板保留原生内滚，背景仍平移和缩放',()=>{
 const viewportElement=elements.find(node=>attribute(node,'onWheel'));assert(viewportElement);const callback=attribute(viewportElement,'onWheel').expression.getText(ast),updates=[],zooms=[];
 const wheel=compile('const callback='+callback,{zoom:value=>zooms.push(value),camera:{x:10,y:20,zoom:1},readonly:false,update:patch=>updates.push(patch),setRecord:()=>{}},'callback');
 wheel({target:{closest:()=>({})},deltaX:10,deltaY:20});assert.equal(updates.length,0);assert.equal(zooms.length,0);
 wheel({target:{closest:()=>null},deltaX:10,deltaY:20});assert.deepEqual(updates[0].viewport,{x:0,y:0,zoom:1});
 wheel({target:{closest:()=>null},deltaX:0,deltaY:20,ctrlKey:true});assert.deepEqual(zooms,[.9]);
});

test('实际新增节点：以当前可视区域和缩放中心定位，保留显式坐标和原有卡片',()=>{
 const original={id:'old',type:'text',x:42,y:80},recordRef={current:{data:{nodes:[original]}}},updates=[];
 const addNode=compile('const '+declaration('addNode').getText(ast),{recordRef,viewport:{current:{clientWidth:1710,clientHeight:896}},window:{innerWidth:1710,innerHeight:896},camera:{x:0,y:0,zoom:1},nodeNames:{text:'文本节点'},normalizeCanvasNode:node=>node,defaultSettings:()=>({}),canvasGenerationKind:()=>undefined,update:patch=>{updates.push(patch);recordRef.current.data.nodes=patch.nodes;},setSelected:()=>{},setMulti:()=>{},setMenu:()=>{}},'addNode');
 addNode('text');const node=updates[0].nodes[1];assert.equal(node.x,696);assert.equal(node.y+25,336,'25px标题下面的卡片与原站y336对齐');assert.deepEqual(updates[0].nodes[0],original);
 addNode('text',[],{x:123,y:456});assert.equal(updates[1].nodes[2].x,123);assert.equal(updates[1].nodes[2].y,456);
});
test('实际节点设置披露：上传、输入连线和文本技能仍可调用原处理器',()=>{
 const node={id:'node',type:'text',assetIds:[],dependencies:[],settings:{},title:'文本节点'},actions=[],patches=[],config=byClass('cw-node-config');assert(config);
 const tree=compile('const element='+config.getText(ast),{React,node,SlidersHorizontal:icon,Upload:icon,FolderOpen:icon,Mic:icon,SourceIcon:icon,nodes:[{id:'source',title:'上游'}],roles:[],assets:[],referencedIds:[],generationKind:undefined,selectUpload:id=>actions.push(['upload',id]),setPickerNode:id=>actions.push(['picker',id]),connect:(from,to)=>actions.push(['connect',from,to]),patchNode:(id,patch)=>patches.push([id,patch])},'element');
 assert.equal(tree.type,'details');assert.equal(tree.props.open,undefined);const nodes=walk(tree);assert(nodes.find(item=>item.type==='summary'));
 nodes.find(item=>item.type==='button'&&React.Children.toArray(item.props.children).includes('上传')).props.onClick();nodes.find(item=>item.type==='button'&&React.Children.toArray(item.props.children).includes('资产库 / 角色')).props.onClick();
 nodes.find(item=>item.type==='select'&&item.props['aria-label']==='文本节点添加输入节点').props.onChange({target:{value:'source'}});
 nodes.find(item=>item.type==='select'&&item.props['aria-label']==='文本节点文本技能').props.onChange({target:{value:'视频脚本'}});
 assert.deepEqual(actions,[['upload','node'],['picker','node'],['connect','source','node']]);assert.deepEqual(patches,[['node',{skill:'视频脚本'}]]);
});
test('实际展开编辑：文本卡修改文本，prompt展开修改提示词，二者不串写',()=>{
 const expanded='node',patches=[],textarea=elements.find(node=>opening(node).tagName.getText(ast)==='textarea'&&attribute(node,'aria-label')?.getText(ast)==='"完整提示词"');assert(textarea);
 const onChange=attribute(textarea,'onChange').expression.getText(ast);
 for(const expandedField of ['text','prompt']){const callback=compile('const callback='+onChange,{expanded,expandedField,patchNode:(id,patch)=>patches.push([id,patch])},'callback');callback({target:{value:'实际编辑内容'}});}
 assert.deepEqual(patches,[['node',{text:'实际编辑内容',outputText:''}],['node',{prompt:'实际编辑内容'}]]);
});
test('实际项目菜单保留手动保存和批量执行，顶栏分享与对话继续可用',()=>{
 const project=byClass('cw-project-menu');assert(project);let saved=0,executed=0;
 const saveButton=elements.find(node=>opening(node).tagName.getText(ast)==='button'&&attribute(node,'aria-label')?.getText(ast)==='"保存画布"');assert(saveButton);compile('const callback='+attribute(saveButton,'onClick').expression.getText(ast),{run:(_label,action)=>action(),saveNow:async()=>saved++,setNotice:()=>{}},'callback')();
 const runButton=elements.find(node=>opening(node).tagName.getText(ast)==='button'&&attribute(node,'onClick')?.expression?.getText(ast)==='runWorkflow');assert(runButton);const tree=compile('const element='+runButton.getText(ast),{React,busy:'',nodes:[{}],runWorkflow:()=>executed++,Play:icon},'element');tree.props.onClick();assert.equal(saved,1);assert.equal(executed,1);
 assert(elements.some(node=>attribute(node,'aria-label')?.getText(ast)==='"分享画布"'));assert(elements.some(node=>attribute(node,'aria-label')?.getText(ast)==='"打开画布对话"'));
});
test('实际历史弹层：Tab循环、Esc关闭和关闭后焦点恢复仍可用',()=>{
 const listeners=new Map(),focus=[],menus=[],previous={focus:()=>focus.push('previous')},first={focus:()=>focus.push('first'),getClientRects:()=>[{}]},last={focus:()=>focus.push('last'),getClientRects:()=>[{}]},document={activeElement:previous,addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name)};
 const effect=component.body.statements.find(node=>ts.isExpressionStatement(node)&&ts.isCallExpression(node.expression)&&node.expression.expression.getText(ast)==='useEffect'&&node.expression.arguments[1]?.getText(ast)==='[menu]').expression.arguments[0];
 const open=compile('const effect='+effect.getText(ast),{menu:'history',document,canvasPanel:{current:{querySelectorAll:()=>[first,last]}},setMenu:value=>menus.push(value)},'effect'),cleanup=open();assert.deepEqual(focus,['first']);let prevented=0;
 document.activeElement=last;listeners.get('keydown')({key:'Tab',shiftKey:false,preventDefault:()=>prevented++});document.activeElement=first;listeners.get('keydown')({key:'Tab',shiftKey:true,preventDefault:()=>prevented++});listeners.get('keydown')({key:'Escape',preventDefault:()=>prevented++});
 assert.deepEqual(focus,['first','first','last']);assert.deepEqual(menus,[null]);assert.equal(prevented,3);cleanup();assert.equal(listeners.size,0);assert.equal(focus.at(-1),'previous');
});
test('实际节点发送：空自由文本禁用，有文案或真实引用可发送，原有在途守卫保留',()=>{
 const footer=byClass('cw-node-footer'),button=elements.find(node=>opening(node).tagName.getText(ast)==='button'&&node.pos>=footer.pos&&node.end<=footer.end),base={id:'text',type:'text',text:'',prompt:'',operation:undefined,dependencies:[]};assert(button);
 const render=(patch={},settings={})=>compile('const button='+button.getText(ast),{React,node:{...base,...patch},referencedIds:[],busy:'',active:false,workflowRunning:false,recoveryState:'new',needsRecoveryApproval:false,issue:'',safeResume:false,explicitNewTask:false,LoaderCircle:icon,SourceIcon:icon,...settings},'button');
 assert.equal(render().props.disabled,true);assert.equal(render({text:'实际文本'}).props.disabled,false);assert.equal(render({prompt:'实际创作指令'}).props.disabled,false);assert.equal(render({}, {referencedIds:['actual-asset']}).props.disabled,false);assert.equal(render({dependencies:['actual-upstream']}).props.disabled,false);assert.equal(render({operation:'chat'}).props.disabled,false);assert.equal(render({type:'image'}).props.disabled,false);assert.equal(render({text:'已有文本'},{active:true}).props.disabled,true);
});

function mutationHarness(initial){
 const nodes=structuredClone(initial),recordRef={current:{data:{nodes:structuredClone(initial)}}},patches=[],errors=[];
 const update=patch=>{patches.push(patch);recordRef.current={...recordRef.current,data:{...recordRef.current.data,...patch}};};
 const context={React,nodes,recordRef,dependsOn,update,setSelected:()=>{},setMulti:()=>{},setError:value=>errors.push(value),readonly:false,X:icon};
 const patchNode=compile('const '+declaration('patchNode').getText(ast),context,'patchNode');
 const outputDeclaration=declaration('selectNodeOutput');
 if(outputDeclaration)context.selectNodeOutput=compile('const '+outputDeclaration.getText(ast),context,'selectNodeOutput');
 return {nodes,recordRef,patches,errors,context,patchNode,current:id=>recordRef.current.data.nodes.find(node=>node.id===id)};
}
const editableNode=(id,patch={})=>({...videoNode(),id,title:id,type:'image',assetIds:[],dependencies:[],...patch});

test('实际删除旧render节点：保留后来新增节点和任务回填，仅移除连接并标记真实下游过期',()=>{
 const root=editableNode('root',{assetIds:['library-image']}),child=editableNode('child',{dependencies:['root'],outputIds:['old-output']}),grandchild=editableNode('grandchild',{dependencies:['child'],outputText:'旧文案'}),f=mutationHarness([root,child,grandchild]);
 const remove=compile('const '+declaration('deleteNodes').getText(ast),f.context,'deleteNodes'),library=[{id:'library-image',archived:false}];
 f.recordRef.current.data.nodes=[root,{...child,prompt:'异步回填后的新指令',outputIds:['new-output']},grandchild,editableNode('added-later',{assetIds:['other-image']})];
 remove(['root']);
 assert.equal(f.current('root'),undefined);assert(f.current('added-later'),'不能把旧render后的新节点删掉');assert.equal(f.current('child').prompt,'异步回填后的新指令');assert.deepEqual(f.current('child').outputIds,['new-output']);assert.deepEqual(f.current('child').dependencies,[]);assert.equal(f.current('child').outdated,true);assert.equal(f.current('grandchild').outdated,true);assert.deepEqual(library,[{id:'library-image',archived:false}],'删除节点不能归档资产库素材');
});

test('实际移除素材及连接的旧控件：保留后来上传素材和新增连接，原素材仍留在资产库',()=>{
 for(const kind of ['asset','dependency']){
  const node=editableNode('current',{assetIds:['remove','keep'],dependencies:['remove-parent','keep-parent']}),f=mutationHarness([node,editableNode('remove-parent'),editableNode('keep-parent')]),library=[{id:'remove',name:'旧素材',archived:false},{id:'keep',name:'保留素材'}];
  const button=elements.find(element=>opening(element).tagName.getText(ast)==='button'&&(kind==='asset'?attribute(element,'aria-label')?.getText(ast).startsWith("{'移除素材 "):attribute(element,'aria-label')?.getText(ast)==='"移除节点引用"'));assert(button);
  const tree=compile('const button='+button.getText(ast),{...f.context,node,id:kind==='asset'?'remove':'remove-parent',asset:library[0],patchNode:f.patchNode},'button');
  f.recordRef.current.data.nodes=[{...node,assetIds:[...node.assetIds,'uploaded-later'],dependencies:[...node.dependencies,'linked-later']},...f.recordRef.current.data.nodes.slice(1),editableNode('linked-later')];
  tree.props.onClick();
  assert.deepEqual(f.current('current').assetIds,kind==='asset'?['keep','uploaded-later']:['remove','keep','uploaded-later']);assert.deepEqual(f.current('current').dependencies,kind==='dependency'?['keep-parent','linked-later']:['remove-parent','keep-parent','linked-later']);assert.equal(library[0].archived,false);
 }
});

test('实际输出引用旧checkbox：保留新输出和其他节点，只使引用方过期且不吞掉最后一项错误',()=>{
 const node=editableNode('source',{outputIds:['first','second'],selectedOutputIds:['first','second']}),child=editableNode('child',{dependencies:['source'],outputIds:['old-child-output']}),f=mutationHarness([node,child]);
 const input=elements.find(element=>opening(element).tagName.getText(ast)==='input'&&attribute(element,'aria-label')?.getText(ast).startsWith("{'引用输出 "));assert(input);
 const tree=compile('const input='+input.getText(ast),{...f.context,node,id:'first',assets:[{id:'first',name:'图片一'}]},'input');
 f.recordRef.current.data.nodes=[{...node,outputIds:['first','second','third'],selectedOutputIds:['first','second','third']},{...child,outputIds:['fresh-child-output']},editableNode('new-node')];
 tree.props.onChange({target:{checked:false}});
 assert.deepEqual(f.current('source').selectedOutputIds,['second','third']);assert.deepEqual(f.current('source').outputIds,['first','second','third']);assert.equal(f.current('source').outdated,undefined);assert.deepEqual(f.current('child').outputIds,['fresh-child-output']);assert.equal(f.current('child').outdated,true);assert(f.current('new-node'));
 const current=f.current('source'),last={...current,selectedOutputIds:['second']};f.recordRef.current.data.nodes[0]=last;
 const lastTree=compile('const input='+input.getText(ast),{...f.context,node:last,id:'second',assets:[{id:'second',name:'图片二'}]},'input'),before=structuredClone(f.recordRef.current.data.nodes);lastTree.props.onChange({target:{checked:false}});assert.deepEqual(f.recordRef.current.data.nodes,before);assert.match(f.errors.at(-1),/至少保留一个/);
 f.recordRef.current.data.nodes[0]={...last,outputIds:['replacement'],selectedOutputIds:['replacement']};const replaced=structuredClone(f.recordRef.current.data.nodes),patchCount=f.patches.length;tree.props.onChange({target:{checked:true}});assert.deepEqual(f.recordRef.current.data.nodes,replaced);assert.equal(f.patches.length,patchCount,'老任务输出已替换后，旧checkbox不能重新添加已不存在的输出');
});
