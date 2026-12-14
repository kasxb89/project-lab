import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { assetEditDraft,assetEditPatch,assetDownloadUrl,createAssetRefreshState } from '../src/asset-edit-draft.mjs';

const asset={id:'00000000-0000-4000-8000-000000000001',name:'result-video-1.MP4',mime:'video/mp4',libraryId:'old',url:'/api/assets/file?x=1'};
const libraries=[{id:'old',title:'原库'},{id:'new',title:'新库'}];
const source=await readFile(new URL('../src/AssetEditDialog.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('AssetEditDialog.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='AssetEditDialog');
const declarations=component.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const compile=(text,context)=>new Function(...Object.keys(context),ts.transpileModule('return ('+text+');',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText)(...Object.values(context));
const declaration=(name,context)=>compile(declarations.find(node=>node.name.getText(ast)===name).initializer.getText(ast),context);
const jsx=[];const walk=node=>{if(ts.isJsxSelfClosingElement(node)||ts.isJsxOpeningElement(node))jsx.push(node);ts.forEachChild(node,walk);};walk(ast);
const attribute=(node,name)=>node.attributes.properties.find(prop=>ts.isJsxAttribute(prop)&&prop.name.getText(ast)===name)?.initializer;
const findLabel=label=>jsx.find(node=>attribute(node,'aria-label')?.text===label);
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
function fixture(request){
  const state={draft:assetEditDraft(asset),error:'',saving:false,saved:[],closed:0,calls:[]};
  const context={asset,libraries,pending:{current:false},mounted:{current:true},currentAsset:{current:asset.id},draft:state.draft,assetEditPatch,setError:value=>state.error=value,setSaving:value=>state.saving=value,onSaved:value=>state.saved.push(value),onClose:()=>state.closed++,workspaceApi:{asset:async(...args)=>{state.calls.push(args);return request(...args);}}};
  return {state,context,save:()=>declaration('save',{...context,draft:state.draft})(),close:()=>declaration('close',context)()};
}

test('资产名称与扩展名分离，保留大小写和多段文件名；根库原子提交 null',()=>{
  const draft=assetEditDraft(asset);assert.equal(draft.name,'result-video-1');assert.equal(draft.extension,'.MP4');
  draft.name=' 白瓷杯.最终 ';draft.libraryId='';assert.deepEqual(assetEditPatch(draft,libraries),{name:'白瓷杯.最终.MP4',libraryId:null});
  for(const name of['无扩展名','.hidden']){const original={...asset,name},value=assetEditDraft(original);assert.equal(value.extension,'');assert.equal(assetEditPatch(value,libraries).name,name);}
  assert.deepEqual(assetEditDraft({...asset,name:'商品.正面.v2.png'}),{id:asset.id,name:'商品.正面.v2',extension:'.png',libraryId:'old'});
  for(const name of['','  ','/tmp/file','a\\b','a\u0000b','x'.repeat(250)])assert.throws(()=>assetEditPatch({...draft,name},libraries));
  assert.throws(()=>assetEditPatch({...draft,name:'有效',libraryId:'deleted'},libraries),/资产库已不可用/);
});

test('输入名称或选择资产库只改草稿，取消没有 PATCH 或原对象副作用',()=>{
  const f=fixture(async()=>{throw new Error('不应调用');});
  const context={setDraft:change=>f.state.draft=change(f.state.draft),setError:value=>f.state.error=value};
  compile(attribute(findLabel('资产名称'),'onChange').expression.getText(ast),context)({target:{value:'新名称'}});
  const libraryPicker=jsx.find(node=>node.tagName.getText(ast)==='AssetLibraryPicker');
  compile(attribute(libraryPicker,'onChange').expression.getText(ast),context)('new');
  assert.equal(f.state.draft.name,'新名称');assert.equal(f.state.draft.libraryId,'new');assert.equal(asset.name,'result-video-1.MP4');assert.equal(asset.libraryId,'old');
  f.close();assert.equal(f.state.closed,1);assert.equal(f.state.calls.length,0);
});

test('真实保存处理器将名称和库合并为一次 PATCH，同步双保存只提交一次',async()=>{
  const pending=deferred(),f=fixture(()=>pending.promise);f.state.draft={...f.state.draft,name:'新名称',libraryId:'new'};
  const save=f.save();f.save();f.close();assert.equal(f.state.calls.length,1);assert.equal(f.state.closed,0);
  assert.deepEqual(f.state.calls[0],[asset.id,{name:'新名称.MP4',libraryId:'new'}]);
  const updated={...asset,name:'新名称.MP4',libraryId:'new'};pending.resolve(updated);await save;
  assert.deepEqual(f.state.saved,[updated]);assert.equal(f.state.saving,false);assert.equal(f.context.pending.current,false);
});

test('失败保留名称与库草稿可重试，未验证名称不会发请求',async()=>{
  const f=fixture(async()=>{throw new Error('保存失败');});f.state.draft.name='重试名称';
  await f.save();assert.equal(f.state.saved.length,0);assert.equal(f.state.draft.name,'重试名称');assert.equal(f.state.error,'保存失败');assert.equal(f.state.saving,false);
  f.state.draft.name=' ';await f.save();assert.equal(f.state.calls.length,1);assert.match(f.state.error,/请填写/);
});

test('卸载或切换资产后迟到保存结果/错误不能关闭新编辑框或覆盖其状态',async()=>{
  for(const outcome of['resolve','reject'])for(const stale of['unmount','switch']){
    const pending=deferred(),f=fixture(()=>pending.promise),save=f.save();
    if(stale==='unmount')f.context.mounted.current=false;else f.context.currentAsset.current='another';
    if(outcome==='resolve')pending.resolve({...asset,name:'旧响应.MP4'});else pending.reject(new Error('旧错误'));
    await save;assert.deepEqual(f.state.saved,[]);assert.equal(f.state.error,'');assert.equal(f.state.closed,0);
  }
});

test('刷新晚到不得抹掉已保存名称/库；更新查询仍读取其它窗口修改，过时列表不覆盖新列表',()=>{
  const state=createAssetRefreshState(),read=state.begin(),updated={...asset,name:'已保存.MP4',libraryId:'new'};
  state.record(updated);assert.deepEqual(state.merge(read,[asset]),[updated]);
  const next=state.begin(),external={...updated,name:'外部修改.MP4'};assert.deepEqual(state.merge(next,[external]),[external]);
  const newest=state.begin();assert.equal(state.merge(next,[asset]),null);assert.deepEqual(state.merge(newest,[external]),[external]);
});

test('卡片预览、独立编辑和下载分别接线；保存 A 时不会关闭 B 的编辑框',async()=>{
  const parent=await readFile(new URL('../src/AssetsWorkspace.tsx',import.meta.url),'utf8'),parentAst=ts.createSourceFile('AssetsWorkspace.tsx',parent,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),elements=[];
  const visit=node=>{if(ts.isJsxOpeningElement(node)||ts.isJsxSelfClosingElement(node))elements.push(node);ts.forEachChild(node,visit);};visit(parentAst);
  const attr=(node,name)=>node.attributes.properties.find(prop=>ts.isJsxAttribute(prop)&&prop.name.getText(parentAst)===name)?.initializer;
  const preview=elements.find(node=>attr(node,'className')?.text==='aw-asset-preview');let shown=null,edited=null;
  compile(attr(preview,'onClick').expression.getText(parentAst),{batch:false,asset,setPreviewAsset:value=>shown=value,toggle:()=>{throw new Error('不应批选');}})();assert.equal(shown,asset);
  const edit=elements.find(node=>attr(node,'title')?.text==='编辑');compile(attr(edit,'onClick').expression.getText(parentAst),{asset,setEditingAsset:value=>edited=value})();assert.equal(edited,asset);
  const editor=elements.find(node=>node.tagName.getText(parentAst)==='AssetEditDialog');assert.equal(attr(editor,'key').expression.getText(parentAst),'editingAsset.id');
  let current={id:'b'},applied=null,notice='';compile(attr(editor,'onSaved').expression.getText(parentAst),{applyAsset:value=>applied=value,setEditingAsset:change=>current=change(current),setNotice:value=>notice=value})({...asset,name:'保存成功.MP4'});
  assert.equal(applied.id,asset.id);assert.equal(current.id,'b');assert.equal(notice,'资产已保存');assert(parent.includes('<MediaPreviewDialog asset={previewAsset}'));
  assert.equal(assetDownloadUrl(asset),'/api/assets/'+asset.id+'/file?download=1');assert.equal(assetDownloadUrl({id:'example',url:'/source/file?x=1'}),'/source/file?x=1&download=1');
});
