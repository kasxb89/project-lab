import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source=await readFile(new URL('../src/AssetsWorkspace.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('AssetsWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='AssetsWorkspace');
const declaration=name=>component.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]).find(node=>node.name.getText(ast)===name);
const compile=(name,context)=>new Function(...Object.keys(context),ts.transpileModule('const '+declaration(name).getText(ast)+';return '+name,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText)(...Object.values(context));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
const role=id=>({id,title:id,data:{imageIds:[id+'-face'],audioId:id+'-old-audio',authorized:true,voice:{id:id+'-voice'}}});
function fixture(){
 const a=role('a'),b=role('b'),state={roles:[a,b],data:structuredClone(a.data),busy:'',error:'',notice:'',open:true},roleContext={current:0},roleAudioOperation={current:null},roleMounted={current:true},calls=[],writes=[],pending=new Map([['a',deferred()],['b',deferred()]]);
 const write=(key,value)=>{writes.push(key);state[key]=typeof value==='function'?value(state[key]):value;};
 const context={roleContext,roleAudioOperation,roleMounted,onEmbeddedClose:undefined,setRoleData:value=>write('data',value),setRoles:value=>write('roles',value),setBusy:value=>write('busy',value),setError:value=>write('error',value),setNotice:value=>write('notice',value),setRoleOpen:value=>write('open',value),workspaceApi:{deleteRoleVoice:async id=>{calls.push(id);return pending.get(id).promise;}},run:async(label,action)=>{write('busy',label);write('error','');write('notice','');try{await action();}catch(reason){write('error',reason.message);}finally{write('busy','');}}};
 const handler=current=>compile('changeRoleAudio',{...context,savedRole:current,roleData:state.data,roleSelection:roleContext.current});
 const close=()=>compile('closeRole',context)();
 const open=current=>{roleContext.current++;state.data=structuredClone(current.data);state.open=true;return handler(current);};
 const cleared=current=>({...current,data:{...current.data,voice:undefined}});
 return{a,b,state,roleContext,roleAudioOperation,roleMounted,calls,writes,pending,handler,close,open,cleared};
}
test('当前角色更换录音只清除该角色音色，保留人物资料并提示保存',async()=>{
 const f=fixture(),change=f.handler(f.a),work=change({id:'new-audio'});assert.deepEqual(f.calls,['a']);f.pending.get('a').resolve(f.cleared(f.a));await work;
 assert.equal(f.state.roles.find(item=>item.id==='a').data.voice,undefined);assert.equal(f.state.roles.find(item=>item.id==='b').data.voice.id,'b-voice');assert.equal(f.state.data.audioId,'new-audio');assert.equal(f.state.data.voice,undefined);assert.deepEqual(f.state.data.imageIds,['a-face']);assert.equal(f.state.busy,'');assert.match(f.state.notice,/旧音色已清除/);
});
test('关闭A后打开B，A迟到成功只同步A记录，不能清除B音色或替换B录音',async()=>{
 const f=fixture(),work=f.handler(f.a)({id:'a-new-audio'});f.close();f.open(f.b);f.state.busy='B自己的操作';const before=structuredClone(f.state.data);f.pending.get('a').resolve(f.cleared(f.a));await work;
 assert.deepEqual(f.state.data,before);assert.equal(f.state.busy,'B自己的操作');assert.equal(f.state.notice,'');assert.equal(f.state.roles.find(item=>item.id==='a').data.voice,undefined);
});
test('A到B再回A，旧响应不能覆盖再次打开后尚未保存的新编辑',async()=>{
 const f=fixture(),work=f.handler(f.a)({id:'old-request-audio'});f.close();f.open(f.b);f.close();f.open(f.a);f.state.data.audioId='newer-unsaved-audio';f.state.data.category='新分类';const before=structuredClone(f.state.data);f.pending.get('a').resolve(f.cleared(f.a));await work;assert.deepEqual(f.state.data,before);
});
test('旧面板录音回调在角色切换后才调用时不能再发送清音色请求',async()=>{
 const f=fixture(),old=f.handler(f.a);f.close();f.open(f.b);const before=structuredClone(f.state),work=old({id:'late-recording'});f.pending.get('a').resolve(f.cleared(f.a));await work;assert.deepEqual(f.calls,[]);assert.deepEqual(f.state,before);
});
test('双击更换录音只发送一次，关闭A后B可提交自己的清音色请求',async()=>{
 const f=fixture(),change=f.handler(f.a),first=change({id:'a-new'}),duplicate=change({id:'a-second'});assert.deepEqual(f.calls,['a']);f.close();assert.equal(f.state.busy,'');const changeB=f.open(f.b),second=changeB({id:'b-new'});assert.deepEqual(f.calls,['a','b']);const bToken=f.roleAudioOperation.current;f.pending.get('a').resolve(f.cleared(f.a));await Promise.all([first,duplicate]);assert.equal(f.roleAudioOperation.current,bToken);assert.equal(f.state.busy,'正在更新参考录音');assert.equal(f.state.data.audioId,'b-old-audio');f.pending.get('b').resolve(f.cleared(f.b));await second;assert.equal(f.state.data.audioId,'b-new');assert.equal(f.state.busy,'');
});
test('旧请求失败不把错误和忙碌状态写入新角色',async()=>{
 const f=fixture(),work=f.handler(f.a)();f.close();f.open(f.b);f.state.busy='B正在保存';f.state.error='B自己的提示';f.pending.get('a').reject(new Error('A删除失败'));await work;assert.equal(f.state.error,'B自己的提示');assert.equal(f.state.busy,'B正在保存');assert.equal(f.state.data.voice.id,'b-voice');
});
test('卸载后成功或失败都不再写组件状态',async()=>{
 for(const fail of[false,true]){const f=fixture(),work=f.handler(f.a)({id:'new'});f.roleMounted.current=false;const before=f.writes.length;if(fail)f.pending.get('a').reject(new Error('已离页'));else f.pending.get('a').resolve(f.cleared(f.a));await work;assert.equal(f.writes.length,before);}
});
test('没有已保存音色时只更新当前录音，相同音频不发送请求',async()=>{
 const f=fixture(),a={...f.a,data:{...f.a.data,voice:undefined}};f.state.data=structuredClone(a.data);await f.handler(a)({id:'a-old-audio'});assert.deepEqual(f.calls,[]);await f.handler(a)({id:'new'});assert.equal(f.state.data.audioId,'new');assert.equal(f.state.busy,'');assert.deepEqual(f.calls,[]);
});
test('实际挂载清理使旧回调失效，StrictMode重新建立生命周期后当前选择仍可使用',async()=>{
 const effect=component.body.statements.find(node=>ts.isExpressionStatement(node)&&ts.isCallExpression(node.expression)&&node.expression.expression.getText(ast)==='useEffect'&&node.expression.arguments[0].getText(ast).includes('roleMounted.current=true')).expression.arguments[0];
 const f=fixture(),setup=new Function('roleMounted','roleAudioOperation',ts.transpileModule('return '+effect.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText)(f.roleMounted,f.roleAudioOperation),old=f.handler(f.a),cleanup=setup();cleanup();await old({id:'late'});assert.deepEqual(f.calls,[]);assert.equal(f.roleMounted.current,false);const secondCleanup=setup(),work=f.handler(f.a)({id:'current'});assert.deepEqual(f.calls,['a']);f.pending.get('a').resolve(f.cleared(f.a));await work;assert.equal(f.state.data.audioId,'current');secondCleanup();
});
