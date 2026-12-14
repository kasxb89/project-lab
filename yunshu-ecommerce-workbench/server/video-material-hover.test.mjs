import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {readFile} from 'node:fs/promises';
import {videoMaterialGroups,videoMaterialSlots,swapVideoFrameOrder} from '../src/video-material-slots.mjs';
import {createYcapiCatalog} from './ycapi-catalog.mjs';

const source=await readFile(new URL('../src/VideoMaterialSlots.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('VideoMaterialSlots.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length,0);
const code=ts.transpileModule(ast.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getText(ast).replace(/^export default\s+/,'' )).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText;
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const images=Array.from({length:7},(_,i)=>({id:'original-'+i,name:'原图'+(i+1)+'.webp',mime:'image/webp',url:'/api/assets/original-'+i+'/file',kind:'image',size:1024}));
const icon=()=>null;
function harness(extra={}){
 const slots=[],effects=[],listeners=new Map(),calls={preview:[],remove:[],replace:[],pick:[],role:[],reorder:[],focused:0,restored:0};let index=0,tree;
 const useState=initial=>{const i=index++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return[slots[i],value=>slots[i]=typeof value==='function'?value(slots[i]):value];};
 const useRef=initial=>{const i=index++;return slots[i]??={current:initial};};
 const useEffect=(effect,deps)=>{const i=index++,old=slots[i];if(!old||deps.some((value,n)=>value!==old.deps[n]))effects.push(()=>{old?.cleanup?.();slots[i]={deps,cleanup:effect()};});};
 const document={body:{style:{overflow:''}},activeElement:{focus:()=>calls.restored++},getElementById:()=>({querySelector:()=>({focus:()=>calls.focused++})}),addEventListener:(name,callback)=>listeners.set(name,callback),removeEventListener:name=>listeners.delete(name)};
 class Element{constructor(inside=false){this.inside=inside;}closest(){return this.inside?{}:null;}}
 const Component=new Function('React','useState','useRef','useEffect','useId','document','Element','videoMaterialGroups','videoMaterialSlots','swapVideoFrameOrder','ArrowUp','Film','Mic','MoreHorizontal','Plus','Upload','X',code+';return VideoMaterialSlots;')(React,useState,useRef,useEffect,()=>':materials:',document,Element,videoMaterialGroups,videoMaterialSlots,swapVideoFrameOrder,...Array(7).fill(icon));
 let props={materials:images,assetRoles:Object.fromEntries(images.map(a=>[a.id,'reference'])),limits:{maxImages:30,maxVideos:3,maxAudio:3},onPreview:asset=>calls.preview.push(asset.id),onRemove:id=>calls.remove.push(id),onReplace:(asset,purpose)=>calls.replace.push([asset.id,purpose]),onPick:purpose=>calls.pick.push(purpose),onRoleChange:(...args)=>calls.role.push(args),onReorder:ids=>calls.reorder.push(ids),...extra};
 const render=()=>{index=0;tree=Component(props);for(const node of walk(tree))if(node.props.ref&&node.props.role==='dialog')node.props.ref.current={querySelector:()=>({focus(){}}),querySelectorAll:()=>[]};return tree;};
 const flush=()=>{for(let i=0;i<5;i++){for(const effect of effects.splice(0))effect();render();}return tree;};
 const root=()=>walk(tree).find(node=>node.props['aria-label']==='视频参考素材');
 const slot=purpose=>walk(root()).find(node=>typeof node.key==='string'&&node.key.endsWith(purpose)&&String(node.props.className||'').startsWith('vm-slot '));
 const panel=label=>walk(tree).find(node=>node.props.role==='group'&&node.props['aria-label']===(label||'图片')+'素材列表');
 const button=(label,within=tree)=>walk(within).find(node=>node.type==='button'&&node.props['aria-label']===label);
 const hover=purpose=>{slot(purpose).props.onPointerEnter({pointerType:'mouse'});flush();};
 const leave=purpose=>{slot(purpose).props.onPointerLeave();flush();};
 const update=values=>{props={...props,...values};render();flush();};
 render();flush();return {calls,hover,leave,slot,panel,button,flush,update,document,listeners,Element,get tree(){return tree;},get props(){return props;},html:()=>renderToStaticMarkup(tree),unmount:()=>{for(const state of slots)state?.cleanup?.();}};
}

test('鼠标移入即展开原7图网格、移出折叠；纯悬停不改素材、角色或提交任务',()=>{
 const f=harness(),before=structuredClone(f.props.materials),roles={...f.props.assetRoles};assert.equal(f.panel(),undefined);assert.equal(f.button('预览原图1.webp').props['aria-expanded'],false);
 f.hover('product');assert(f.panel());const previews=walk(f.panel()).filter(node=>node.type==='button'&&String(node.props.className)==='vm-hover-preview');assert.equal(previews.length,7);assert.deepEqual(previews.map(node=>node.props.children.props.asset.id),images.map(x=>x.id));assert.equal(f.button('预览原图1.webp').props['aria-expanded'],true);assert.equal(f.calls.preview.length,0);
 f.leave('product');assert.equal(f.panel(),undefined);assert.deepEqual(f.calls,{preview:[],remove:[],replace:[],pick:[],role:[],reorder:[],focused:0,restored:0});assert.deepEqual(f.props.materials,before);assert.deepEqual(f.props.assetRoles,roles);f.unmount();
});
test('网格逐项预览/替换/移除与添加绑定准确原ID，不误删资产库或其他素材',()=>{
 const f=harness();f.hover('product');f.button('预览原图6.webp',f.panel()).props.onClick();f.flush();assert.deepEqual(f.calls.preview,[images[5].id]);assert.equal(f.panel(),undefined);
 f.hover('product');f.button('替换原图4.webp',f.panel()).props.onClick();f.flush();assert.deepEqual(f.calls.replace,[[images[3].id,'product']]);assert.equal(f.panel(),undefined);
 f.hover('product');f.button('移除原图3.webp',f.panel()).props.onClick();f.flush();assert.deepEqual(f.calls.remove,[images[2].id]);assert(f.panel(),'移除单项时仍可继续管理当前组');assert.equal(f.props.materials.length,7,'子组件不直接变更资产/任务数据');
 f.button('继续添加图片',f.panel()).props.onClick();f.flush();assert.deepEqual(f.calls.pick,['product']);assert.equal(f.panel(),undefined);f.unmount();
});
test('键盘展开与Escape/移出焦点折叠，触屏点开与点外关闭均可用',()=>{
 const f=harness();f.slot('product').props.onFocusCapture({target:{matches:()=>true}});f.flush();assert(f.panel());assert.equal(f.calls.focused,1);
 f.slot('product').props.onPointerLeave();f.flush();assert(f.panel(),'键盘操作不受鼠标离开影响');let prevented=false,stopped=false;f.slot('product').props.onKeyDown({key:'Escape',preventDefault:()=>prevented=true,stopPropagation:()=>stopped=true});f.flush();assert.equal(f.panel(),undefined);assert(prevented&&stopped);
 f.slot('product').props.onPointerEnter({pointerType:'touch'});f.flush();assert.equal(f.panel(),undefined);f.slot('product').props.onPointerDownCapture({pointerType:'touch'});f.button('预览原图1.webp').props.onClick();f.flush();assert(f.panel());assert.equal(f.calls.preview.length,0,'第一次触屏只展开');
 f.listeners.get('pointerdown')({target:new f.Element(true)});f.flush();assert(f.panel());f.listeners.get('pointerdown')({target:new f.Element(false)});f.flush();assert.equal(f.panel(),undefined);
 f.slot('product').props.onFocusCapture({target:{matches:()=>true}});f.flush();f.slot('product').props.onBlurCapture({currentTarget:{contains:()=>false},relatedTarget:null});f.flush();assert.equal(f.panel(),undefined);f.unmount();assert.equal(f.listeners.size,0);
});
test('编号沿用全部素材顺序，图片/角色/视频/声音分组互斥；切模式与删空收起展开层',()=>{
 const video={id:'video',name:'原视频.mp4',mime:'video/mp4',url:'/api/assets/video/file'},audio={id:'voice',name:'原声音.wav',mime:'audio/wav',url:'/api/assets/voice/file'};
 const mixed=[images[0],images[1],video,audio,images[2]],f=harness({materials:mixed,assetRoles:{[images[0].id]:'reference',[images[1].id]:'person',[images[2].id]:'background'}});
 f.hover('product');const numbered=walk(f.panel()).filter(node=>node.props.className==='vm-hover-number');assert.deepEqual(numbered.map(node=>node.props.children),[1,5]);f.hover('person');assert.equal(f.panel(),undefined);assert(f.panel('角色'));assert.equal(walk(f.panel('角色')).find(n=>n.props.className==='vm-hover-number').props.children,2);
 f.hover('reference');assert(f.panel('参考视频'));f.update({settings:{providerParams:{mode:'text-to-video'}}});assert.equal(f.panel('参考视频'),undefined);
 f.hover('audio');assert(f.panel('声音'));f.update({materials:mixed.filter(x=>x.id!==audio.id)});assert.equal(f.panel('声音'),undefined);f.unmount();
});
test('已达上限仍可预览/移除，禁止继续添加；不支持的旧素材仍能显式移除',()=>{
 const f=harness({limits:{maxImages:7,maxVideos:0,maxAudio:0}});f.hover('product');assert.equal(f.button('继续添加图片',f.panel()).props.disabled,true);assert(f.button('预览原图7.webp',f.panel()));assert(f.button('移除原图7.webp',f.panel()));
 f.update({limits:{maxImages:0,maxVideos:0,maxAudio:0}});f.hover('product');assert(f.panel());assert.equal(f.button('继续添加图片',f.panel()),undefined);assert(f.button('移除原图7.webp',f.panel()));f.unmount();
});
test('所有已接视频模型的素材容量及首尾帧顺序不被悬停交互改写',()=>{
 const videos=createYcapiCatalog().list().videos;assert.equal(videos.length,37);
 for(const model of videos){const f=harness({model,settings:{providerParams:{mode:'first-last'}}});const before=structuredClone(f.props.materials),roles={...f.props.assetRoles};const product=f.slot('product');if(product){f.hover('product');if(f.panel())assert.equal(walk(f.panel()).filter(n=>n.props.className==='vm-hover-tile').length,7);f.leave('product');}assert.deepEqual(f.props.materials,before,model.id);assert.deepEqual(f.props.assetRoles,roles,model.id);f.unmount();}
 const first=harness({materials:images.slice(0,2),settings:{providerParams:{mode:'first-last'}}});first.hover('product');assert.deepEqual(walk(first.panel('首尾帧图片')).filter(n=>n.props.className==='vm-hover-frame').map(n=>n.props.children),['首帧','尾帧']);walk(first.tree).find(n=>n.type==='button'&&n.props.children==='交换首尾帧').props.onClick();assert.deepEqual(first.calls.reorder,[[images[1].id,images[0].id]]);first.unmount();
});
