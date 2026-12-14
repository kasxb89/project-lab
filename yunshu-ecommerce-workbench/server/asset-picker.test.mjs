import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { uploadAssetBatch, batchUploadFailureMessage } from '../src/asset-batch-upload.mjs';

// Execute the actual component with a small hook scheduler: no browser, external
// requests, copied event handlers, or paid model calls are involved.
const source=await readFile(new URL('../src/AssetPicker.tsx',import.meta.url),'utf8'),parsed=ts.createSourceFile('AssetPicker.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(parsed.parseDiagnostics.length,0,'AssetPicker must parse before its real handlers can be exercised');
const code=parsed.statements.filter(node=>!ts.isImportDeclaration(node)&&!ts.isExportAssignment(node)).map(node=>node.getText(parsed).replace(/^export\s+(?:default\s+)?/,'')).join('\n');
const compiled=ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText;
const selectorSource=await readFile(new URL('../src/RoleSelector.tsx',import.meta.url),'utf8'),selectorAst=ts.createSourceFile('RoleSelector.tsx',selectorSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),referenceNode=selectorAst.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='roleReferences');
const roleReferences=new Function(ts.transpileModule(referenceNode.getText(selectorAst).replace(/^export\s+/,''),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return roleReferences;')();
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const label=node=>React.Children.toArray(node.props.children).map(child=>typeof child==='string'||typeof child==='number'?child:React.isValidElement(child)?label(child):'').join('');
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const asset=(n,kind='image',extra={})=>({id:id(n),kind:kind==='image'?'person':kind==='video'?'reference':'audio',mime:kind+'/fixture',name:`素材${n}`,url:'/api/assets/'+id(n)+'/file',size:100,source:'upload',createdAt:'2026-10-21T00:00:00Z',...extra});
function harness(props={},records={},overrides={}){
 const slots=[],effects=[],uploads=[],published=[],calls=[],events=[],afterUnmount=[],defaults={assets:[],onClose:()=>events.push('close'),onSelect:(files,roles)=>calls.push({files,roles}),onUploaded:files=>published.push(...files),...props};let cursor=0,tree,live=true;
 const useState=initial=>{const index=cursor++;if(!(index in slots))slots[index]=typeof initial==='function'?initial():initial;return[slots[index],value=>{if(!live)afterUnmount.push(index);slots[index]=typeof value==='function'?value(slots[index]):value;}];};
 const useRef=initial=>{const index=cursor++;if(!(index in slots))slots[index]={current:initial};return slots[index];};
 const useEffect=(effect,deps)=>{const index=cursor++,previous=slots[index];if(!previous||!deps||deps.some((value,i)=>value!==previous.deps[i])){effects.push(()=>{previous?.cleanup?.();slots[index]={deps,cleanup:effect()};});}};
 const api={upload:async(file,kind,metadata)=>{uploads.push({file,kind,metadata});return asset(100+uploads.length,'image',{mime:file.type,name:file.name});},assets:async()=>defaults.assets,...overrides.api};
 const workspaceApi={records:async type=>records[type]||[],asset:async(assetId,value)=>({...defaults.assets.find(item=>item.id===assetId),...value}),...overrides.workspaceApi};
 const fetch=overrides.fetch||(async url=>{assert.equal(url,'/source/face-library.json');return new Response(JSON.stringify({version:1,items:[]}));});
 const Icon=props=>React.createElement('svg',props),Embedded=()=>null;
 const context={React,useState,useRef,useEffect,api,workspaceApi,roleReferences,assetSource:item=>item.source==='generated'?'generated':item.source==='local'?'local':'upload',uploadAssetBatch,batchUploadFailureMessage,inspectImage:async()=>({width:432,height:768}),inspectAudio:async()=>({duration:5}),inspectVideo:async()=>({duration:4}),validateMediaFile:()=>{},AssetsWorkspace:Embedded,RoleAudioRecorder:Embedded,MediaThumbnail:({asset})=>React.createElement('span',{'data-lazy-thumbnail':asset.id}),fetch,document:{activeElement:null,body:{style:{overflow:''}},addEventListener:()=>{},removeEventListener:()=>{}},...Object.fromEntries(['AudioLines','Check','FolderOpen','LoaderCircle','Plus','Search','Upload','UserRound','X'].map(name=>[name,Icon]))};
 const Component=new Function(...Object.keys(context),compiled+';return AssetPicker;')(...Object.values(context));
 const render=()=>{cursor=0;tree=Component(defaults);return tree;};
 const flush=async()=>{for(let i=0;i<4;i++){for(const effect of effects.splice(0))effect();await delay(0);render();}return tree;};
 const find=predicate=>walk(tree).find(predicate),button=text=>find(node=>node.type==='button'&&label(node)===text),input=aria=>find(node=>node.type==='input'&&node.props['aria-label']===aria),select=aria=>find(node=>node.type==='select'&&node.props['aria-label']===aria),cards=()=>walk(tree).filter(node=>node.type==='button'&&String(node.props.className||'').split(' ').includes('ap-card'));
 const unmount=()=>{live=false;for(const slot of slots)slot?.cleanup?.();effects.length=0;};
 render();return{render,flush,unmount,afterUnmount,button,input,select,cards,find,slots,uploads,published,calls,events,props:defaults,get tree(){return tree;},html:()=>renderToStaticMarkup(tree)};
}

test('普通图片上传保持中性图片分类，只有明确的人物/人脸入口才上传为person',async()=>{
 for(const [props,expected]of [[{accept:'image'},'image'],[{accept:'all'},'image'],[{accept:'image',uploadKind:'person'},'person'],[{accept:'image',initialTab:'faces'},'person'],[{accept:'image',uploadKind:'background'},'background'],[{accept:'image',uploadKind:'product'},'product']]){
  const h=harness(props);await h.flush();const input=h.find(node=>node.type==='input'&&node.props.type==='file');
  await input.props.onChange({target:{files:[new File(['controlled-local-image'],'门店照片.png',{type:'image/png'})]}});await h.flush();
  assert.equal(h.uploads.length,1);assert.equal(h.uploads[0].kind,expected);assert.deepEqual(h.uploads[0].metadata,{width:432,height:768});
 }
});
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};

test('素材选择器真实TSX：原站结构、动态标题/说明/上限、初始勾选与image-only不显示录音',async()=>{
 const basic=harness();await basic.flush();const html=basic.html();for(const text of['添加素材','已选 0/12','我的资产','角色库','人脸库','全部资产','按文件名搜索素材','上传素材','上传文件','录音','全选','取消','确认选择'])assert(html.includes(text),text);
 const image=harness({assets:[asset(1)],accept:'image',title:'添加图片',description:'图片最多添加30个素材；图片最多30个。',maxSelection:30,initialSelectedIds:[id(1)]});await image.flush();assert.match(image.html(),/已选 1\/30/);assert.match(image.html(),/图片最多添加30个素材/);assert.equal(image.button('录音'),undefined);assert.equal(image.cards()[0].props['aria-pressed'],true);
});

test('音视频入口真实列表与上传均拒绝图片，人脸/角色tab和静态图导入入口不出现',async()=>{
 const h=harness({accept:'media',assets:[asset(1),asset(2,'video'),asset(3,'audio')]});await h.flush();assert.equal(h.cards().length,2);assert(!h.html().includes('角色库'));assert(!h.html().includes('人脸库'));
 const fileInput=h.find(node=>node.type==='input'&&node.props.type==='file');assert(!fileInput.props.accept.includes('image/'));await fileInput.props.onChange({target:{files:[new File(['png'],'image.png',{type:'image/png'})]}});await h.flush();assert.equal(h.uploads.length,0);assert.match(h.html(),/此入口不支持该素材类型/);
});

test('库目录、文件名、来源和类型筛选作用于真实资产，不清除跨筛选已选内容',async()=>{
 const files=[asset(1,'image',{libraryId:'library-a'}),asset(2,'video',{source:'generated'}),asset(3,'audio')],h=harness({assets:files},{library:[{id:'library-a',title:'测试资产库',data:{}}]});await h.flush();
 h.cards()[0].props.onClick();await h.flush();h.select('资产库目录').props.onChange({target:{value:'library-a'}});await h.flush();assert.equal(h.cards().length,1);assert.match(h.html(),/已选 1\/12/);
 h.select('资产库目录').props.onChange({target:{value:''}});h.button('AI生成的').props.onClick();await h.flush();assert.equal(h.cards().length,1);assert.match(h.html(),/素材2/);
 h.button('全部').props.onClick();h.button('音频').props.onClick();await h.flush();assert.equal(h.cards().length,1);assert.match(h.html(),/素材3/);
 h.input('按文件名搜索素材').props.onChange({target:{value:'不存在'}});await h.flush();assert.equal(h.cards().length,0);assert.match(h.html(),/已选 1\/12/);
});

test('角色整组容量原子校验：完整授权图片明确点选才传roleID，缺一图片即去除绑定',async()=>{
 const files=[asset(1),asset(2),asset(3)],role={id:'role-a',title:'明确选择角色',data:{imageIds:[id(1),id(2)],authorized:true}};
 const limited=harness({assets:files,initialTab:'roles',maxSelection:1},{role:[role]});await limited.flush();limited.cards()[0].props.onClick();await limited.flush();assert.match(limited.html(),/已选 0\/1/);assert.match(limited.html(),/最多选择 1 个素材/);
 const h=harness({assets:files,initialTab:'roles',maxSelection:3},{role:[role]});await h.flush();h.cards()[0].props.onClick();await h.flush();assert.match(h.html(),/已选 2\/3/);await h.button('确认选择（1）').props.onClick();await h.flush();assert.deepEqual(h.calls[0].roles,['role-a']);assert.deepEqual(h.calls[0].files.map(item=>item.id),[id(1),id(2)]);
 h.button('我的资产').props.onClick();await h.flush();h.cards()[0].props.onClick();await h.flush();await h.button('确认选择').props.onClick();await h.flush();assert.deepEqual(h.calls[1].roles,[]);assert.deepEqual(h.calls[1].files.map(item=>item.id),[id(2)]);
 const plain=harness({assets:files,initialSelectedIds:[id(1),id(2)]},{role:[role]});await plain.flush();await plain.button('确认选择').props.onClick();await plain.flush();assert.deepEqual(plain.calls[0].roles,[],'相同图片绝不自动推断角色');
});

test('父级Promise确认拒绝后保留弹层/勾选并显示错误，重复点击确认不重入',async()=>{
 let reject,called=0;const h=harness({assets:[asset(1)],initialSelectedIds:[id(1)],onSelect:()=>{called++;return new Promise((_resolve,no)=>{reject=no;});}});await h.flush();const pending=h.button('确认选择').props.onClick();await h.flush();h.button('确认选择').props.onClick();assert.equal(called,1);reject(new Error('父级总引用数量超限'));await pending;await h.flush();assert.match(h.html(),/父级总引用数量超限/);assert.match(h.html(),/已选 1\/12/);assert.equal(h.events.length,0);
});

test('人脸目录动态按manifest顺序，静态图先本地读取/测量/上传得到UUID后才被选用',async()=>{
 const entries=[{id:'face-2',name:'脸图2.png',category:'目录B',url:'/source/face-library/face-2.png',mime:'image/png',width:0,height:0},{id:'face-1',name:'脸图1.png',category:'目录A',url:'/source/face-library/face-1.png',mime:'image/png',width:9999,height:9999}],requests=[];
 let resolveUpload;const h=harness({initialTab:'faces'},{},{fetch:async url=>{requests.push(url);return url==='/source/face-library.json'?new Response(JSON.stringify({version:1,items:entries})):new Response(new Uint8Array([137,80,78,71]),{headers:{'Content-Type':'image/png'}});},api:{upload:async(file,kind,metadata)=>{assert.equal(kind,'person');assert.deepEqual(metadata,{width:432,height:768});return new Promise(resolve=>{resolveUpload=()=>resolve(asset(99,'image',{mime:'image/png',name:file.name}));});}}});
 await h.flush();const options=walk(h.select('人脸库目录')).filter(node=>node.type==='option').map(node=>label(node));assert.deepEqual(options,['人脸库','目录B','目录A']);
 const operation=h.cards()[0].props.onClick();await h.flush();assert.match(h.html(),/已选 0\/12/);resolveUpload();await operation;await h.flush();assert.match(h.html(),/已选 1\/12/);assert.equal(h.published[0].id,id(99));assert.deepEqual(requests,['/source/face-library.json','/source/face-library/face-2.png']);await h.button('确认选择').props.onClick();await h.flush();assert.equal(h.calls[0].files[0].id,id(99));assert.deepEqual(h.calls[0].roles,[]);
});

test('single只提交一项且不带角色绑定，未授权或缺图角色不可选择，创建复用embedded表单',async()=>{
 const role={id:'role-a',title:'完整角色',data:{imageIds:[id(1),id(2)],authorized:true}},missing={id:'role-missing',title:'缺图角色',data:{imageIds:[id(20)],authorized:true}},unauthorized={id:'role-unauthorized',title:'未授权角色',data:{imageIds:[id(1)],authorized:false}},h=harness({assets:[asset(1),asset(2)],multiple:false,initialTab:'roles'},{role:[role,missing,unauthorized]});await h.flush();assert.equal(h.cards()[1].props.disabled,true);assert.equal(h.cards()[2].props.disabled,true);h.cards()[0].props.onClick();await h.flush();await h.button('确认选择（0）').props.onClick();await h.flush();assert.equal(h.calls[0].files.length,1);assert.deepEqual(h.calls[0].roles,[]);
 h.button('创建角色').props.onClick();await h.flush();const embedded=h.find(node=>node.props.embeddedRoleMethod===null&&typeof node.props.onEmbeddedSaved==='function');assert(embedded);embedded.props.onEmbeddedClose();await h.flush();assert(!h.find(node=>typeof node.props.onEmbeddedSaved==='function'));assert.equal(h.events.length,0,'关闭角色子弹层不关闭素材选择器');
});

test('打开选择器完整刷新服务器资产：新增、改名、归档与移除取代旧props，保留待确认选择',async()=>{
 const previous=[asset(1),asset(2),asset(3)],current=[asset(1,'image',{name:'已改名.png'}),asset(2,'image',{archived:true}),asset(4)],h=harness({assets:previous,initialSelectedIds:[id(1),id(2),id(3)]},{},{api:{assets:async()=>current}});
 await h.flush();assert.deepEqual(h.cards().map(node=>label(node).includes('已改名.png')), [true,false]);assert.equal(h.cards().length,2);assert(!h.html().includes('素材3'));assert.match(h.html(),/已选 3\/12/);assert.match(h.html(),/2 项已失效/);assert.equal(h.button('确认选择').props.disabled,true);
 h.button('移除失效选择').props.onClick();await h.flush();assert.match(h.html(),/已选 1\/12/);assert.equal(h.button('确认选择').props.disabled,false);await h.button('确认选择').props.onClick();assert.deepEqual(h.calls[0].files.map(item=>[item.id,item.name]),[[id(1),'已改名.png']]);
 // A later rerender from a stale parent must not resurrect the removed files.
 h.props.assets=[...previous];await h.flush();assert.equal(h.cards().length,2);assert(!h.html().includes('素材3'));
});

test('刷新失败保留勾选并真实提示，确认被阻止；显式重试成功后才可提交',async()=>{
 let attempts=0;const h=harness({assets:[asset(1)],initialSelectedIds:[id(1)]},{},{api:{assets:async()=>{if(++attempts===1)throw new Error('网络已断开');return[asset(1,'image',{name:'刷新后的文件.png'})];}}});
 await h.flush();assert.match(h.html(),/素材列表刷新失败：网络已断开/);assert.match(h.html(),/已选 1\/12/);assert.equal(h.button('确认选择').props.disabled,true);await h.button('确认选择').props.onClick();await h.flush();assert.equal(h.calls.length,0);
 await h.button('重新加载素材').props.onClick();await h.flush();assert(!h.html().includes('素材列表刷新失败'));assert.equal(h.button('确认选择').props.disabled,false);await h.button('确认选择').props.onClick();assert.equal(h.calls[0].files[0].name,'刷新后的文件.png');
});

test('刷新期间真实完成的上传保留，服务器快照不会覆盖用户的新文件与勾选',async()=>{
 const request=deferred(),h=harness({assets:[asset(1)],initialSelectedIds:[id(1)],maxSelection:2},{},{api:{assets:()=>request.promise}});await h.flush();assert.equal(h.button('确认选择').props.disabled,true);
 const fileInput=h.find(node=>node.type==='input'&&node.props.type==='file');await fileInput.props.onChange({target:{files:[new File(['png'],'new.png',{type:'image/png'})]}});await h.flush();assert.match(h.html(),/已选 2\/2/);
 request.resolve([asset(1,'image',{name:'远端改名.png'})]);await h.flush();assert.equal(h.cards().length,2);assert.match(h.html(),/new.png/);assert.match(h.html(),/远端改名.png/);assert.equal(h.button('确认选择').props.disabled,false);await h.button('确认选择').props.onClick();assert.deepEqual(h.calls[0].files.map(item=>item.id),[id(1),id(101)]);
});

test('重叠刷新只应用最新响应，卸载后成功/失败均不写状态或发布资产',async()=>{
 const first=deferred(),second=deferred();let request=0;const h=harness({assets:[asset(1)],initialTab:'roles'},{},{api:{assets:()=>++request===1?first.promise:second.promise}});await h.flush();h.button('创建角色').props.onClick();await h.flush();const embedded=h.find(node=>typeof node.props.onEmbeddedClose==='function');embedded.props.onEmbeddedClose();await h.flush();assert.equal(request,2);
 second.resolve([asset(2)]);await h.flush();first.resolve([asset(1)]);await h.flush();h.button('我的资产').props.onClick();await h.flush();assert.equal(h.cards().length,1);assert.match(h.html(),/素材2/);assert(!h.html().includes('素材1'));
 for(const failure of[false,true]){const late=deferred(),closed=harness({assets:[asset(9)]},{},{api:{assets:()=>late.promise}});await closed.flush();closed.unmount();failure?late.reject(new Error('迟到失败')):late.resolve([asset(10)]);await delay(0);assert.deepEqual(closed.afterUnmount,[]);assert.deepEqual(closed.published,[]);}
});

test('仅显式允许空选择的调用方能确认0项；取消不发布临时勾选，默认调用方仍禁止空确认',async()=>{
 const ordinary=harness();await ordinary.flush();assert.equal(ordinary.button('确认选择').props.disabled,true);await ordinary.button('确认选择').props.onClick();await ordinary.flush();assert.equal(ordinary.calls.length,0);
 const h=harness({assets:[asset(1)],initialSelectedIds:[id(1)],allowEmptySelection:true});await h.flush();assert.equal(h.cards()[0].props['aria-pressed'],true);
 h.cards()[0].props.onClick();await h.flush();assert.match(h.html(),/已选 0\/12/);assert.equal(h.button('确认选择').props.disabled,false);
 h.button('取消').props.onClick();assert.deepEqual(h.events,['close']);assert.equal(h.calls.length,0,'取消仅关闭，不能清空父级原附件');
 const reopened=harness({assets:[asset(1)],initialSelectedIds:[id(1)],allowEmptySelection:true});await reopened.flush();assert.equal(reopened.cards()[0].props['aria-pressed'],true);reopened.cards()[0].props.onClick();await reopened.flush();await reopened.button('确认选择').props.onClick();await reopened.flush();assert.deepEqual(reopened.calls,[{files:[],roles:[]}]);
});
