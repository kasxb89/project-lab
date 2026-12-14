import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';
import { collectAgentPreviewFiles, initialAgentPreviewTabs, updateAgentPreviewTabs, agentPreviewWidthFromPointer, agentPreviewWidthFromKey } from '../src/agent-preview-state.mjs';

const uuid=index=>'00000000-0000-4000-8000-'+String(index).padStart(12,'0');
const asset=(index,mime='image/png')=>({id:uuid(index),kind:'product',name:'文件'+index,url:'https://untrusted.example/file?credential=do-not-forward',mime,size:100,createdAt:'2026-10-21T00:00:00Z'});
const source=await readFile(new URL('../src/AgentPreviewPanel.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('AgentPreviewPanel.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const compile=(text,context,result)=>new Function(...Object.keys(context),ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+result+';')(...Object.values(context));
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const icon=()=>null;
const functionNode=name=>ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);
const compileFunction=(name,context)=>compile(functionNode(name).getText(ast).replace(/^export default\s+/,''),context,name);
function panelFixture(files=[]){
 const slots=[],state={closed:0,focused:[]};let cursor=0;
 const useState=initial=>{const index=cursor++;if(!(index in slots))slots[index]=typeof initial==='function'?initial():initial;return [slots[index],value=>{slots[index]=typeof value==='function'?value(slots[index]):value;}];};
 const useRef=initial=>{const index=cursor++;if(!(index in slots))slots[index]={current:initial};return slots[index];};
 const FilePreview=()=>null;
 const Panel=compileFunction('AgentPreviewPanel',{React,useState,useRef,useEffect:()=>{},useId:()=>':preview:',initialAgentPreviewTabs,updateAgentPreviewTabs,FilePreview,fileIcon:()=>icon,X:icon,Plus:icon,PanelRightClose:icon});
 return {state,FilePreview,render(){cursor=0;const tree=Panel({files,onClose:()=>state.closed++});const tabs=walk(tree).find(node=>node.props.role==='tablist');tabs.props.ref.current={querySelector:selector=>({focus:()=>state.focused.push(selector)})};return tree;}};
}

test('预览文件严格从当前会话发送引用及成功实产汇总；全库、planner、失败、演示和未发送草稿不进入',()=>{
 const input=asset(1),output=asset(2,'video/mp4'),unrelated=asset(3),partial=asset(4),fake=asset(5);
 const session={id:'session-a',runs:[{assetIds:[input.id,input.id],roleReferences:[{assetIds:[unrelated.id]}],planner:{status:'succeeded',text:'internal plan',outputs:[unrelated]},steps:[
  {title:'成片',assetIds:[unrelated.id],task:{id:'video',status:'succeeded',mode:'live',outputs:[output,input]}},
  {title:'文案',task:{id:'text-1',status:'succeeded',mode:'live',text:'真实生成的文案',outputs:[]}},
  {title:'失败',task:{id:'failed',status:'failed',mode:'live',text:'失败中间态',outputs:[partial]}},
  {title:'进行中',task:{id:'running',status:'running',mode:'live',outputs:[partial]}},
  {title:'演示',task:{id:'mock',status:'succeeded',mode:'mock',text:'演示文字',outputs:[fake]}}
 ]}]};
 const files=collectAgentPreviewFiles(session,[input,unrelated,partial,fake]);
 assert.deepEqual(files.map(file=>file.id),['asset:'+input.id,'asset:'+output.id,'text:text-1']);
 assert.equal(files[0].source,'attachment');assert.equal(files[1].source,'output');assert.equal(files[2].text,'真实生成的文案');
 assert.equal(files[0].asset.url,'/api/assets/'+input.id+'/file');assert(!JSON.stringify(files).includes('untrusted.example'));
 assert.deepEqual(collectAgentPreviewFiles({id:'session-b',runs:[{assetIds:[unrelated.id],steps:[]}]},[input,unrelated]).map(file=>file.id),['asset:'+unrelated.id]);
 assert.deepEqual(collectAgentPreviewFiles(null,[input,output]),[]);assert.deepEqual(collectAgentPreviewFiles({id:'new',runs:[]},[input]),[]);
 assert.deepEqual(collectAgentPreviewFiles({id:'a',runs:[{assetIds:[input.id]}]},[]),[]);
 assert.deepEqual(collectAgentPreviewFiles({id:'a',runs:[{steps:[{task:{id:'x',status:'succeeded',mode:'local',outputs:[input]}}]}]},[{...input,archived:true}]),[]);
});

test('真实预览标签：重复新建、文件打开、已有文件去重切换、方向键和关闭均更新状态',()=>{
 const files=collectAgentPreviewFiles({id:'a',runs:[{assetIds:[uuid(1)],steps:[]}]},[asset(1)]),f=panelFixture(files);
 const find=predicate=>walk(f.render()).find(predicate),tabs=()=>walk(f.render()).filter(node=>node.props.role==='tab');
 assert.equal(tabs().length,1);assert.equal(tabs()[0].props.children,'新标签页');
 find(node=>node.props['aria-label']==='新建标签').props.onClick();find(node=>node.props['aria-label']==='新建标签').props.onClick();
 assert.equal(tabs().length,3);assert.deepEqual(tabs().map(tab=>tab.props['aria-selected']),[false,false,true]);
 find(node=>node.props.className==='agp-file-card').props.onClick();
 assert.equal(tabs()[2].props.children,files[0].name);assert.equal(find(node=>node.type===f.FilePreview).props.file.id,files[0].id);
 find(node=>node.props['aria-label']==='新建标签').props.onClick();find(node=>node.props.className==='agp-file-card').props.onClick();
 assert.equal(tabs().length,4);assert.deepEqual(tabs().map(tab=>tab.props['aria-selected']),[false,false,true,false]);
 let prevented=0;find(node=>node.props.role==='tablist').props.onKeyDown({key:'Home',preventDefault:()=>prevented++});
 assert.equal(tabs()[0].props['aria-selected'],true);assert.match(f.state.focused.at(-1),/tab-1/);assert.equal(prevented,1);
 tabs()[1].props.onClick();assert.equal(tabs()[1].props['aria-selected'],true);
 find(node=>node.props['aria-label']==='关闭新标签页').props.onClick();assert.equal(tabs().length,3);
 while(tabs().length){find(node=>node.props.className==='agp-tab-close').props.onClick();if(f.state.closed)break;}
 assert.equal(f.state.closed,1);
});

test('H3拼接只把正式成片列为输出，分段与尾帧留在原任务而不混进预览',()=>{
 const segment={...asset(11,'video/mp4'),outputRole:'segment'},lastFrame={...asset(12),outputRole:'last-frame'},final={...asset(13,'video/mp4'),outputRole:'final'},extra={...asset(14,'video/mp4'),outputRole:'final'};
 const task={id:'composed',status:'succeeded',mode:'live',outputs:[segment,lastFrame,final]},session={id:'session-composed',runs:[{steps:[{task}]}]};
 assert.deepEqual(collectAgentPreviewFiles(session).map(file=>file.asset.id),[final.id]);
 task.outputs=[segment,lastFrame];assert.deepEqual(collectAgentPreviewFiles(session),[]);
 task.outputs=[segment,final,extra];assert.deepEqual(collectAgentPreviewFiles(session).map(file=>file.asset.id),[final.id,extra.id]);
 task.metadata={finalOutputId:extra.id};assert.deepEqual(collectAgentPreviewFiles(session).map(file=>file.asset.id),[extra.id]);
 assert.equal(task.outputs.length,3,'保留原始恢复产物');
});

test('真实文件预览支持图片/音视频/文字和下载，文本按内容呈现不执行HTML',()=>{
 const downloads=[],Preview=compileFunction('FilePreview',{React,SourceVideoPlayer:'video',useState:()=>['',()=>{}],ArrowLeft:icon,ArrowDownToLine:icon,Pencil:icon,TextAsset:()=>null,textual:mime=>mime.startsWith('text/'),downloadText:(...args)=>downloads.push(args)});
 for(const [mime,tag]of[['image/png','img'],['video/mp4','video'],['audio/mpeg','audio']]){
  const file=collectAgentPreviewFiles({id:'a',runs:[{assetIds:[uuid(1)]}]},[asset(1,mime)])[0],nodes=walk(Preview({file,onBack:()=>{}}));
  assert.equal(nodes.find(node=>node.type===tag).props.src,'/api/assets/'+uuid(1)+'/file');
  if(mime==='video/mp4'){assert.equal(nodes.find(node=>node.type==='video').props.name,file.name);assert.equal(nodes.find(node=>node.type==='video').props.intrinsic,true);}
  assert.equal(nodes.find(node=>node.type==='a').props.href,'/api/assets/'+uuid(1)+'/file?download=1');
 }
 const file={id:'text:x',kind:'text',name:'文案.txt',mime:'text/plain',source:'output',text:'<script>not markup</script>',taskId:'x'},nodes=walk(Preview({file,onBack:()=>{}}));
 assert.equal(nodes.find(node=>node.type==='pre').props.children,file.text);assert(!nodes.some(node=>node.props.dangerouslySetInnerHTML));
 nodes.find(node=>node.type==='button'&&React.Children.toArray(node.props.children).includes('下载')).props.onClick();assert.deepEqual(downloads,[[file.name,file.text]]);
});

test('会话图片详情的局部编辑入口仅转交当前图片，忙碌或图片失败时阻止编辑，音视频和文字不出现入口',()=>{
 const edits=[],context={React,SourceVideoPlayer:'video',ArrowLeft:icon,ArrowDownToLine:icon,Pencil:icon,TextAsset:()=>null,textual:mime=>mime.startsWith('text/'),downloadText:()=>{}};
 const Preview=compileFunction('FilePreview',{...context,useState:()=>['',()=>{}]});
 const input=collectAgentPreviewFiles({id:'a',runs:[{assetIds:[uuid(1)]}]},[asset(1)])[0];
 const button=(file,disabled=false)=>walk(Preview({file,onBack:()=>{},onEditImage:value=>edits.push(value),disabled})).find(node=>node.type==='button'&&React.Children.toArray(node.props.children).includes('局部编辑'));
 button(input).props.onClick();assert.deepEqual(edits,[input.asset]);
 const disabled=button(input,true);assert.equal(disabled.props.disabled,true);disabled.props.onClick();assert.equal(edits.length,1);
 const FailedPreview=compileFunction('FilePreview',{...context,useState:()=>['图片不可用',()=>{}]});
 const failed=walk(FailedPreview({file:input,onBack:()=>{},onEditImage:value=>edits.push(value)})).find(node=>node.type==='button'&&React.Children.toArray(node.props.children).includes('局部编辑'));
 assert.equal(failed.props.disabled,true);failed.props.onClick();assert.equal(edits.length,1);
 for(const mime of ['video/mp4','audio/mpeg','text/plain']){
  const file=collectAgentPreviewFiles({id:'a',runs:[{assetIds:[uuid(1)]}]},[asset(1,mime)])[0];assert.equal(button(file),undefined);
 }
 assert.equal(button({id:'text:x',kind:'text',name:'文案.txt',mime:'text/plain',source:'output',text:'文案',taskId:'x'}),undefined);
 assert.equal(walk(Preview({file:input,onBack:()=>{}})).some(node=>node.type==='button'&&React.Children.toArray(node.props.children).includes('局部编辑')),false);
});

const cloudSource=await readFile(new URL('../src/AgentCloudWorkspace.tsx',import.meta.url),'utf8'),cloudAst=ts.createSourceFile('AgentCloudWorkspace.tsx',cloudSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function jsxNode(predicate){let match;const visit=node=>{if(predicate(node))match=node;ts.forEachChild(node,visit);};visit(cloudAst);assert(match);return match;}
const attribute=(node,name)=>(node.attributes||node.openingElement?.attributes)?.properties.find(item=>ts.isJsxAttribute(item)&&item.name.getText(cloudAst)===name)?.initializer?.getText(cloudAst);
test('Agent实际接线按owner与会话重建预览状态，新会话不会保留旧文件标签',()=>{
 const panel=jsxNode(node=>ts.isJsxSelfClosingElement(node)&&node.tagName.getText(cloudAst)==='AgentPreviewPanel');
 const openRegionEditor=()=>{};
 const render=(owner,id,busy=false,locked=false,loading=false)=>compile('const panel='+panel.getText(cloudAst),{React,AgentPreviewPanel:()=>null,workspaceStorageKey:key=>owner+'.'+key,id,previewFiles:[],setPreviewOpen:()=>{},openRegionEditor,busy,locked,loading},'panel');
 const keys=[render('owner-a','session-a').key,render('owner-a','session-b').key,render('owner-b','session-a').key,render('owner-a','').key];
 assert.equal(new Set(keys).size,4);
 assert.equal(render('owner-a','session-a').props.onEditImage,openRegionEditor);
 assert.equal(render('owner-a','session-a').props.disabled,false);
 for(const flags of [[true,false,false],[false,true,false],[false,false,true]])assert.equal(render('owner-a','session-a',...flags).props.disabled,true);
 const toggle=jsxNode(node=>ts.isJsxElement(node)&&attribute(node,'className')==='"agc-corner-toggle"');
 let open=false,history=false;const tree=compile('const button='+toggle.getText(cloudAst),{React,SourceIcon:icon,previewOpen:false,togglePreview:()=>open=!open,PanelRight:icon,setSidebar:()=>history=true},'button');
 tree.props.onClick();assert.equal(open,true);assert.equal(history,false);assert.equal(tree.props['aria-controls'],'agent-preview-panel');
});

test('真实分隔栏有22–75%可访问范围，拖拽固定指针，键盘及极限值正确',()=>{
 const separator=jsxNode(node=>ts.isJsxSelfClosingElement(node)&&attribute(node,'role')==='"separator"');
 let width=60,prevented=0;const captured=new Set(),resizePointer={current:null};
 const render=()=>compile('const element='+separator.getText(cloudAst),{React,previewWidth:width,resizePointer,split:{current:{getBoundingClientRect:()=>({right:1000,width:1000})}},setPreviewWidth:value=>width=value,agentPreviewWidthFromPointer,agentPreviewWidthFromKey},'element');
 const currentTarget={setPointerCapture:id=>captured.add(id),hasPointerCapture:id=>captured.has(id),releasePointerCapture:id=>captured.delete(id)};
 let handle=render();assert.equal(handle.props.tabIndex,0);assert.equal(handle.props['aria-orientation'],'vertical');assert.equal(handle.props['aria-valuemin'],22);assert.equal(handle.props['aria-valuemax'],75);assert.equal(handle.props['aria-valuetext'],'预览占60%');
 handle.props.onPointerDown({button:0,pointerId:1,preventDefault:()=>prevented++,currentTarget});handle.props.onPointerMove({pointerId:2,clientX:50});assert.equal(width,60);
 handle.props.onPointerMove({pointerId:1,clientX:400});assert.equal(width,60);handle.props.onPointerMove({pointerId:1,clientX:10});assert.equal(width,75);
 handle.props.onPointerUp({pointerId:1,currentTarget});assert.equal(resizePointer.current,null);assert.equal(captured.size,0);
 render().props.onKeyDown({key:'Home',shiftKey:false,preventDefault:()=>prevented++});assert.equal(width,22);
 render().props.onKeyDown({key:'ArrowLeft',shiftKey:true,preventDefault:()=>prevented++});assert.equal(width,27);
 render().props.onKeyDown({key:'End',shiftKey:false,preventDefault:()=>prevented++});assert.equal(width,75);
 assert.equal(agentPreviewWidthFromPointer({right:1000,width:1000},999),22);assert.equal(prevented,4);
});
