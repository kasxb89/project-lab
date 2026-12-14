import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as tick } from 'node:timers/promises';
import ts from 'typescript';
import { mergeCreationPickerSelection as merge } from '../src/creation-picker-selection.mjs';
import {createCreationDraftSaver} from '../src/creation-draft-save.mjs';
const assets=[{id:'old',mime:'image/png'},{id:'new',mime:'image/png'},{id:'person',mime:'image/png'},{id:'sound',mime:'audio/wav'},{id:'video',mime:'video/mp4'}];
const base={selected:['old','sound'],assetRoles:{old:'product',sound:'audio'},roleIds:[],assets,roles:[],purpose:'product',maxMaterials:15,limits:{maxImages:9,maxVideos:3,maxAudio:3}};
test('素材确认替换本用途选择、保留其他用途，失败不修改原草稿/资产分类',()=>{
 const input=structuredClone(base),result=merge({...input,chosen:[assets[1],assets[1]]});
 assert.deepEqual(result.selected,['sound','new']);assert.deepEqual(result.assetRoles,{sound:'audio',new:'product'});assert.deepEqual(input,base);
 assert.throws(()=>merge({...base,chosen:[assets[3]]}),/类型不适用/);assert.deepEqual(base.selected,['old','sound']);
 assert.equal(merge({...base,purpose:'reference',accept:'image',chosen:[assets[1]]}).assetRoles.new,'reference');
});
test('只有显式选定且所有图片仍在任务中的授权角色才能绑定，角色图片按人物用途',()=>{
 const role={id:'r',data:{authorized:true,imageIds:['person'],audioId:'sound'}};
 const result=merge({...base,roles:[role],chosen:[assets[2]],chosenRoleIds:['r']});
 assert.deepEqual(result.roleIds,['r']);assert.equal(result.assetRoles.person,'person');assert.equal(result.assetRoles.sound,'audio');
 assert.deepEqual(merge({...base,roles:[role],chosen:[assets[2]]}).roleIds,[]);
 assert.throws(()=>merge({...base,roles:[{...role,data:{...role.data,authorized:false}}],chosen:[assets[2]],chosenRoleIds:['r']}),/授权已变化/);
 assert.throws(()=>merge({...base,roles:[{...role,data:{...role.data,imageIds:['person','old']}}],chosen:[assets[2]],chosenRoleIds:['r']}),/角色图片/);
});
test('总量和单类限制在完整合并后校验，编导仍遵守总量限制',()=>{
 assert.throws(()=>merge({...base,selected:['person','sound'],assetRoles:{person:'person',sound:'audio'},chosen:[assets[1]],limits:{maxImages:1,maxVideos:3,maxAudio:3}}),/最多使用 1 张图片/);
 assert.throws(()=>merge({...base,chosen:[assets[1]],maxMaterials:1,director:true}),/最多 50/);
 assert.throws(()=>merge({...base,chosen:[{id:'missing',mime:'image/png'}]}),/已失效/);
});

// Run the actual TSX confirmation, Escape listener and new-draft handler with
// delayed metadata GETs. No browser, upload or model service is involved.
const source=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CreationWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const named=(statements,name)=>statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name),workspace=named(ast.statements,'CreationWorkspace');
const declarations=workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const compile=(text,context,result)=>new Function(...Object.keys(context),ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return '+result+';')(...Object.values(context));
const defaults=compile(named(ast.statements,'defaults').getText(ast),{},'defaults');
const effects=workspace.body.statements.filter(node=>ts.isExpressionStatement(node)&&node.expression.expression?.getText(ast)==='useEffect').map(node=>node.expression.arguments[0]);
const dismissEffect=effects.find(node=>node.getText(ast).includes("event.key==='Escape'"));
const mountEffect=effects.find(node=>node.getText(ast).includes('mounted.current=true;'));
const cleanup=mountEffect.body.statements.find(node=>ts.isReturnStatement(node)).expression;
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};

function confirmationFixture(){
 const form={current:{...defaults('video'),selected:['old','sound'],assetRoles:{old:'product',sound:'audio'}}},epoch={current:0},mounted={current:true},pickerIntent={current:1},pickerConfirmation={current:null},pickerReplacement={current:null};
 const state={picker:'product',assetWrites:[],roleWrites:[],updates:[],errors:[],requests:[],roleRequests:[],listeners:new Map()};
 const update=change=>{form.current=typeof change==='function'?change(form.current):{...form.current,...change};state.updates.push(structuredClone(form.current));};
 let setPicker=value=>{pickerIntent.current++;state.picker=value;};
 const pickerSetter=declarations.find(node=>node.name.getText(ast)==='setPicker');
 if(pickerSetter)setPicker=compile('const '+pickerSetter.getText(ast),{pickerIntent,pickerReplacement,setPickerState:value=>state.picker=value},'setPicker');
 const shared={form,epoch,mounted,pickerIntent,pickerConfirmation,pickerReplacement,mergeCreationPickerSelection:merge,isDeep:false,maxMaterials:15,modelLimits:base.limits,setAssets:items=>state.assetWrites.push(items),setRoleRecords:items=>state.roleWrites.push(items),setError:value=>state.errors.push(value),update,settingsUpdate:change=>update(draft=>({...draft,settings:change(draft.settings)})),setPicker,api:{assets:()=>{const request=deferred();state.requests.push(request);return request.promise;}},workspaceApi:{records:()=>{const request=deferred();state.roleRequests.push(request);return request.promise;}}};
 const handler=()=>compile(named(workspace.body.statements,'confirmPicker').getText(ast),{...shared,picker:state.picker,pickerRenderIntent:pickerIntent.current,pickerAccept:state.picker==='audio'?'audio':'image'},'confirmPicker');
 const escape=()=>{const document={addEventListener:(name,callback)=>state.listeners.set(name,callback),removeEventListener:name=>state.listeners.delete(name)};compile('const effect='+dismissEffect.getText(ast),{popup:'',picker:state.picker,busy:false,setPopup:()=>{},setPicker,document},'effect')();state.listeners.get('keydown')({key:'Escape'});};
 const replaceDraft=compile(named(workspace.body.statements,'replaceDraft').getText(ast),{update,setPicker,...Object.fromEntries(['setSelectedTask','setPreviewTab','setPopup','setDirectorPreview','setExampleIndex','setCreditReview','setQuoted','setQuoteError','setQuotePending'].map(name=>[name,()=>{}]))},'replaceDraft');
 const memory=new Map(),draftSaver=createCreationDraftSaver({storage:{getItem:key=>memory.get(key)??null,setItem:(key,value)=>memory.set(key,value)},create:async()=>assert.fail('The picker fixture must not create records'),save:async id=>({id})}),draftSessions={current:new Map([[0,draftSaver.open('picker-fixture',{data:form.current})]])};
 const startDraftSession=compile(named(workspace.body.statements,'startDraftSession').getText(ast),{draftSaver,draftSessions,epoch,cacheKey:'picker-fixture'},'startDraftSession');
 const newDraft=compile(named(workspace.body.statements,'newDraft').getText(ast),{form,epoch,startDraftSession,ids:{current:new Map()},lastSaved:{current:new Map()},backup:()=>{},syncDraftPath:()=>{},flush:async()=>{},setBusy:()=>{},setDraftId:()=>{},defaults,tool:'video',preferredCatalogModel:()=>undefined,modelChoices:[],replaceDraft,setError:value=>state.errors.push(value),message:error=>error.message},'newDraft');
 const unmount=()=>compile('const cleanup='+cleanup.getText(ast),{mounted,pickerIntent,modelRequest:{current:{sequence:0}},document:{removeEventListener(){}},window:{removeEventListener(){}},hidden:()=>{},leave:()=>{},savingTimer:{current:null},backup:()=>{},booted:{current:false},saveDraft:async()=>{}},'cleanup')();
 const respond=(index=0)=>{state.requests[index].resolve(assets);state.roleRequests[index].resolve([]);};
 return{form,epoch,mounted,pickerIntent,pickerConfirmation,pickerReplacement,state,handler,escape,newDraft,unmount,respond,open:setPicker};
}

test('真实素材确认在途Esc→新建→晚到：旧选择不写新草稿或关闭新的选择器',async()=>{
 const f=confirmationFixture(),pending=f.handler()([assets[1]]);await tick();f.escape();assert.equal(f.state.picker,null);await f.newDraft();f.open('person');const blank=structuredClone(f.form.current);
 f.respond();await pending;assert.deepEqual(f.form.current,blank);assert.equal(f.state.picker,'person');assert.equal(f.state.updates.length,1);assert.equal(f.state.assetWrites.length,0);assert.equal(f.state.roleWrites.length,0);
});
test('真实确认在切路由/StrictMode清理后，迟到成功和失败均不发布素材或状态',async()=>{
 for(const outcome of['success','failure']){const f=confirmationFixture(),pending=f.handler()([assets[1]]);await tick();f.unmount();f.mounted.current=true;
  if(outcome==='success')f.respond();else{f.state.requests[0].reject(new Error('旧页面读取失败'));f.state.roleRequests[0].resolve([]);}
  await pending;assert.equal(f.state.updates.length,0);assert.equal(f.state.assetWrites.length,0);assert.equal(f.state.roleWrites.length,0);assert.deepEqual(f.state.errors,[]);
 }
});
test('A→B→A重新打开同用途：旧回调不发GET，旧回执不抢新确认的锁或结果',async()=>{
 const f=confirmationFixture(),old=f.handler(),pending=old([assets[1]]);await tick();f.open('person');f.open('product');f.epoch.current+=2;
 const current=f.handler(),fresh=current([assets[1]]);await tick();assert.equal(f.state.requests.length,2);
 await old([assets[1]]);assert.equal(f.state.requests.length,2,'已关闭选择器留下的回调不可启动新读取。');
 f.respond(0);await pending;assert.equal(f.state.updates.length,0);const duplicate=current([assets[1]]);await tick();assert.equal(f.state.requests.length,2,'旧finally不能清掉新确认锁。');
 f.respond(1);await Promise.all([fresh,duplicate]);assert.equal(f.state.updates.length,1);assert.deepEqual(f.form.current.selected,['sound','new']);
});
test('同一草稿在确认等待期间已被编辑时，保留新输入与原选择',async()=>{
 const f=confirmationFixture(),pending=f.handler()([assets[1]]);await tick();f.form.current={...f.form.current,prompt:'用户稍后输入的新内容'};const expected=structuredClone(f.form.current);
 f.respond();await pending;assert.deepEqual(f.form.current,expected);assert.equal(f.state.updates.length,0);
});
test('确认双击只读一次并提交一次；当前确认失败保留输入与picker，显式重试可恢复',async()=>{
 const f=confirmationFixture(),confirm=f.handler(),first=confirm([assets[1]]),duplicate=confirm([assets[1]]);await tick();assert.equal(f.state.requests.length,1);assert.equal(f.state.roleRequests.length,1);
 f.state.requests[0].reject(new Error('素材读取失败'));f.state.roleRequests[0].resolve([]);await Promise.all([assert.rejects(first,/素材读取失败/),assert.rejects(duplicate,/素材读取失败/)]);
 assert.equal(f.state.picker,'product');assert.deepEqual(f.form.current.selected,['old','sound']);assert.equal(f.state.updates.length,0);
 const retry=confirm([assets[1]]);await tick();f.respond(1);await retry;assert.equal(f.state.requests.length,2);assert.equal(f.state.updates.length,1);assert.deepEqual(f.form.current.selected,['sound','new']);assert.equal(f.state.picker,null);
});

test('单项替换保留7图原顺序、其他素材用途和原文件，只替换指定的一项',()=>{
 const pictures=Array.from({length:8},(_,i)=>({id:'picture-'+i,mime:'image/png',kind:'image'}));
 const input={...base,selected:pictures.slice(0,7).map(x=>x.id),assetRoles:Object.fromEntries(pictures.slice(0,7).map((x,i)=>[x.id,i===3?'background':'reference'])),assets:pictures,accept:'image',replaceId:'picture-3',chosen:[pictures[7]]},before=structuredClone(input);
 const result=merge(input);assert.deepEqual(result.selected,['picture-0','picture-1','picture-2','picture-7','picture-4','picture-5','picture-6']);assert.equal(result.assetRoles['picture-7'],'background');assert.equal(result.assetRoles['picture-3'],undefined);for(const id of ['picture-0','picture-1','picture-2','picture-4','picture-5','picture-6'])assert.equal(result.assetRoles[id],input.assetRoles[id]);assert.deepEqual(input,before);
 const unchanged=merge({...input,chosen:[pictures[3]]});assert.deepEqual(unchanged.selected,input.selected);assert.deepEqual(unchanged.assetRoles,input.assetRoles);
});
test('单项替换拒绝空选、复用另一已选素材、类型错误、原素材失效及超量，不删除其他项',()=>{
 const input={...base,replaceId:'old',accept:'image'},before=structuredClone(input);
 for(const chosen of [[],[assets[1],assets[2]],[assets[3]]])assert.throws(()=>merge({...input,chosen}),/同类型|类型不适用/);
 assert.throws(()=>merge({...input,replaceId:'gone',chosen:[assets[1]]}),/待替换素材已变化/);
 assert.throws(()=>merge({...input,selected:['old','new','sound'],chosen:[assets[1]]}),/已在当前任务/);
 assert.throws(()=>merge({...input,assets:assets.map(x=>x.id==='old'?{...x,archived:true}:x),chosen:[assets[1]]}),/待替换素材已变化/);
 assert.throws(()=>merge({...input,chosen:[assets[1]],limits:{maxImages:0,maxVideos:0,maxAudio:3}}),/最多使用/);assert.deepEqual(input,before);
});
test('替换人物参考后仅解绑缺失其原参考的角色，不把旧人物授权转给新图',()=>{
 const role={id:'role',data:{authorized:true,imageIds:['old']}};
 const input={...base,assetRoles:{old:'person',sound:'audio'},roleIds:['role'],roles:[role],purpose:'person',replaceId:'old',accept:'image',chosen:[assets[1]]};
 const result=merge(input);assert.deepEqual(result.selected,['new','sound']);assert.deepEqual(result.roleIds,[]);assert.equal(result.assetRoles.new,'person');assert.deepEqual(input.roleIds,['role']);
});
test('实际选择器替换只提交原位置一次，关闭或重新打开后旧替换回执不能覆盖新草稿',async()=>{
 const f=confirmationFixture();f.open('product','old');const pending=f.handler()([assets[1]]);await tick();f.respond();await pending;assert.deepEqual(f.form.current.selected,['new','sound']);assert.equal(f.state.updates.length,1);assert.equal(f.pickerReplacement.current,null);
 const stale=confirmationFixture();stale.open('product','old');const late=stale.handler()([assets[1]]);await tick();stale.open(null);stale.open('product');assert.equal(stale.pickerReplacement.current,null);stale.respond();await late;assert.deepEqual(stale.form.current.selected,['old','sound']);assert.equal(stale.state.updates.length,0);
});
