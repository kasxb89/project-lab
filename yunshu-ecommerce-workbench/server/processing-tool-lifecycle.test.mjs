import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';

const source=await readFile(new URL('../src/ProcessingWorkspace.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('ProcessingWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const workspace=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='ProcessingWorkspace');
const declarations=workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const evaluate=(expression,context)=>new Function(...Object.keys(context),ts.transpileModule('return ('+expression+');',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText)(...Object.values(context));
const declaration=(name,context)=>evaluate(declarations.find(node=>node.name.getText(ast)===name).initializer.getText(ast),context);
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const polling=workspace.body.statements.find(node=>ts.isExpressionStatement(node)&&ts.isCallExpression(node.expression)&&node.expression.expression.getText(ast)==='useEffect'&&node.expression.arguments[0].getText(ast).includes('const timer=setInterval'));

function pollFixture(){
 const session={scope:'/editor?canvasId=canvas-a',token:'A'},pending=[],state={tasks:['new-scope-state'],assets:[{id:'existing'}],error:'new-scope-error',interval:null,cleared:false};
 const context={tasks:[{id:'old-task',status:'running'}],activeTask:task=>['queued','running'].includes(task.status),taskId:'old-task',path:session.scope,draftSession:{current:session},mounted:{current:true},workspaceApi:{tasks:()=>{const next=deferred();pending.push(next);return next.promise;}},setTasks:jobs=>state.tasks=jobs,setAssets:updater=>state.assets=updater(state.assets),setError:value=>state.error=value,setInterval:callback=>{state.interval=callback;return 1;},clearInterval:id=>{assert.equal(id,1);state.cleared=true;}};
 const cleanup=evaluate(polling.expression.arguments[0].getText(ast),context)();
 return {state,context,session,pending,cleanup};
}

for(const change of ['same-path-new-draft','other-project','unmount'])test('工具任务轮询 '+change+' 后迟到响应与错误不能进入新界面',async()=>{
 for(const fails of [false,true]){
  const f=pollFixture();f.state.interval();
  if(change==='unmount')f.context.mounted.current=false;
  else f.context.draftSession.current={scope:change==='other-project'?'/editor?canvasId=canvas-b':f.session.scope,token:'B'};
  if(fails)f.pending[0].reject(new Error('old failed poll'));else f.pending[0].resolve([{id:'old-task',status:'succeeded',outputs:[{id:'old-output'}]}]);
  await settle();assert.deepEqual(f.state.tasks,['new-scope-state']);assert.deepEqual(f.state.assets,[{id:'existing'}]);assert.equal(f.state.error,'new-scope-error');
 }
});

test('同一草稿中轮询乱序不回退最新任务状态，旧请求错误不能覆盖更新成功',async()=>{
 const f=pollFixture();f.state.interval();f.state.interval();
 const latest=[{id:'old-task',status:'succeeded',progress:100,outputs:[{id:'real-output'}]}];f.pending[1].resolve(latest);await settle();
 f.pending[0].resolve([{id:'old-task',status:'running',progress:10,outputs:[]}]);await settle();assert.equal(f.state.tasks,latest);assert.equal(f.state.assets[0].id,'real-output');
 f.state.interval();f.state.interval();f.pending[3].resolve(latest);await settle();f.pending[2].reject(new Error('old error'));await settle();assert.equal(f.state.error,'new-scope-error');
 f.cleanup();assert.equal(f.state.cleared,true);
});

test('工具轮询依赖路径和草稿token，cleanup后的响应不写状态',async()=>{
 const dependencies=polling.expression.arguments[1].getText(ast);assert.match(dependencies,/path/);assert.match(dependencies,/draftSession\.current\?\.token/);
 const f=pollFixture();f.state.interval();f.cleanup();f.pending[0].resolve([]);await settle();assert.deepEqual(f.state.tasks,['new-scope-state']);
});

function playerFixture(){
 const state={playing:false,error:'',position:0,pauses:0,plays:[],preview:false},session={scope:'/editor?canvasId=a',token:'A'};
 const video={play:()=>{const next=deferred();state.plays.push(next);return next.promise;},pause:()=>state.pauses++};
 const context={playhead:{current:0},audioMixer:{current:{setVolume:()=>{},activate:async()=>true}},previewPlayback:{current:0},draftSession:{current:session},preview:{current:video},mounted:{current:true},path:session.scope,draftRef:{current:{clips:[{uid:'clip-a'}],audioTracks:[],settings:{audio:true}}},setResultPreview:value=>state.preview=value,setPlaying:value=>state.playing=value,setError:value=>state.error=value,saveNow:async()=>{},lockedPreview:false,displayClip:{uid:'clip-a',volume:1},position:0,displayBase:0,total:4,clipDuration:()=>4,seek:value=>state.position=value,syncAudio:()=>{}};
 return {state,context,session,video,toggle:()=>declaration('togglePlay',{...context,playing:state.playing})()};
}

test('剪辑Play→Pause产生的媒体AbortError不显示播放失败',async()=>{
 const f=playerFixture();f.toggle();assert.equal(f.state.playing,true);f.toggle();assert.equal(f.state.playing,false);assert.equal(f.state.pauses,1);
 f.state.plays[0].reject(new DOMException('user paused','AbortError'));await settle();assert.equal(f.state.error,'');assert.equal(f.state.playing,false);
});

for(const change of ['new-draft','new-video','new-play-intent'])test('旧剪辑play()拒绝 '+change+' 后不停止新播放或覆盖新错误',async()=>{
 const f=playerFixture();f.toggle();
 if(change==='new-draft')f.context.draftSession.current={...f.session,token:'B'};
 if(change==='new-video')f.context.preview.current={play:async()=>{},pause:()=>{}};
 if(change==='new-play-intent'){f.toggle();f.toggle();assert.equal(f.state.plays.length,2);}
 f.state.playing=true;f.state.error='current-draft-state';f.state.plays[0].reject(new Error('old decode failed'));await settle();assert.equal(f.state.playing,true);assert.equal(f.state.error,'current-draft-state');
});

test('当前真实播放失败仍明确提示，暂停保存的旧错误不污染新草稿',async()=>{
 const f=playerFixture();f.toggle();f.state.plays[0].reject(new Error('actual decode failed'));await settle();assert.equal(f.state.playing,false);assert.match(f.state.error,/actual decode failed/);
 const saved=deferred(),g=playerFixture();g.state.playing=true;g.context.saveNow=()=>saved.promise;g.toggle();g.context.draftSession.current={...g.session,token:'new'};g.state.error='new-draft';saved.reject(new Error('old save error'));await settle();assert.equal(g.state.error,'new-draft');
});

test('剪辑快捷键popover点击预览空白关闭，内部和触发按钮不误关闭，费用确认不进入此outside监听',()=>{
 const outside=workspace.body.statements.find(node=>ts.isExpressionStatement(node)&&ts.isCallExpression(node.expression)&&node.expression.expression.getText(ast)==='useEffect'&&node.expression.arguments[0].getText(ast).includes("'.pc-tool-popover,.pc-tool-config'"));
 assert(outside);let handler=null,closed=0,removed=false;
 const context={popup:'shortcuts',setPopup:value=>{assert.equal(value,null);closed++;},document:{addEventListener:(name,value)=>{assert.equal(name,'pointerdown');handler=value;},removeEventListener:(name,value)=>{assert.equal(name,'pointerdown');assert.equal(value,handler);removed=true;}}};
 const cleanup=evaluate(outside.expression.arguments[0].getText(ast),context)();
 handler({target:{closest:selector=>selector.includes('.pc-shortcuts')?{}:null}});assert.equal(closed,0);
 handler({target:{closest:selector=>selector.includes('剪辑快捷键')?{}:null}});assert.equal(closed,0);
 handler({target:{closest:()=>null}});assert.equal(closed,1);cleanup();assert.equal(removed,true);
 evaluate(outside.expression.arguments[0].getText(ast),{popup:'quality-credit',document:{addEventListener:()=>assert.fail('超分费用确认仍用其受理锁/取消专用逻辑')}})();
});
