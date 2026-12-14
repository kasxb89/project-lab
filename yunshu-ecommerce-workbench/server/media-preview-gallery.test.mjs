import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';

// Exercise the production TSX's handlers with deterministic browser boundaries.
// This fixture neither starts a service nor reads real workspace/model data.
const source=await readFile(new URL('../src/MediaPreviewDialog.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('MediaPreviewDialog.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length,0);
const stripped=ast.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getText(ast).replace(/^export default\s+/,'')).join('\n');
const compiled=ts.transpileModule(stripped,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText;
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const uuid=index=>'00000000-0000-4000-8000-'+String(index).padStart(12,'0');
const asset=(index,mime='image/png')=>({id:uuid(index),kind:mime.startsWith('video/')?'reference':'product',name:'真实文件'+index+(mime.startsWith('image/')?'.png':mime.startsWith('video/')?'.mp4':'.mp3'),url:'https://provider.invalid/do-not-forward',mime,size:123,createdAt:'2026-10-27T00:00:00Z'});

function harness(initial={}){
 const slots=[],effects=[],listeners=new Map(),nodes=new Map(),calls={close:0,changed:[],scrolled:[],afterUnmount:[]};let cursor=0,tree,live=true,props={asset:asset(1),...initial};
 const same=(a,b)=>a?.length===b.length&&b.every((value,index)=>value===a[index]);
 const useState=initial=>{const index=cursor++;if(!(index in slots))slots[index]=typeof initial==='function'?initial():initial;return[slots[index],value=>{if(!live)calls.afterUnmount.push(index);slots[index]=typeof value==='function'?value(slots[index]):value;}];};
 const useRef=initial=>{const index=cursor++;return slots[index]??={current:initial};};
 const useMemo=(fn,deps)=>{const index=cursor++;if(!slots[index]||!same(slots[index].deps,deps))slots[index]={deps,value:fn()};return slots[index].value;};
 const useEffect=(effect,deps)=>{const index=cursor++,old=slots[index];if(!old||!same(old.deps,deps))effects.push(()=>{old?.cleanup?.();slots[index]={deps,cleanup:effect()};});};
 class Element{
  constructor(name,blocked=false){this.name=name;this.blocked=blocked;this.isConnected=true;}
  focus(){document.activeElement=this;}
  closest(selector){return selector.includes('input,textarea')?this.blocked:null;}
  getClientRects(){return[{}];}
  scrollIntoView(options){calls.scrolled.push({name:this.name,options});}
 }
 const origin=new Element('output-list-origin');
 const document={activeElement:origin,body:{style:{overflow:'scroll'}},addEventListener:(name,listener)=>{if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(listener);},removeEventListener:(name,listener)=>listeners.get(name)?.delete(listener)};
 const SourceVideoPlayer=()=>null,icon=()=>null;
 const context={React,useState,useRef,useMemo,useEffect,createPortal:node=>node,SourceVideoPlayer,ChevronLeft:icon,ChevronRight:icon,Download:icon,Music2:icon,X:icon,ZoomIn:icon,ZoomOut:icon,document,HTMLElement:Element,Element,getComputedStyle:()=>({visibility:'visible'})};
 const Component=new Function(...Object.keys(context),compiled+';return MediaPreviewDialog;')(...Object.values(context));
 let focusables=[];
 const getNode=(key)=>{if(!nodes.has(key))nodes.set(key,new Element(key));return nodes.get(key);};
 const render=()=>{
  cursor=0;tree=Component({...props,onClose:()=>calls.close++,onAssetChange:props.onAssetChange===false?undefined:item=>{calls.changed.push(item);props.onAssetChange?.(item);}});focusables=[];
  const visit=(node,hidden=false)=>{
   if(!React.isValidElement(node))return;hidden||=node.props.hidden===true;
   const key=node.props['aria-label']||node.key||node.type,dom=getNode(key);
   if(node.type==='section')dom.querySelectorAll=()=>focusables;
   if(node.props.ref)node.props.ref.current=dom;
   if(!hidden&&(node.type==='button'&&!node.props.disabled||node.type==='a'||node.type==='audio'))focusables.push(dom);
   React.Children.toArray(node.props.children).forEach(child=>visit(child,hidden));
  };visit(tree);return tree;
 };
 const flush=()=>{for(let i=0;i<4;i++){for(const effect of effects.splice(0))effect();render();}return tree;};
 const find=predicate=>walk(tree).find(predicate),button=label=>find(node=>node.type==='button'&&node.props['aria-label']===label);
 const key=(key,options={})=>{const event={key,target:document.activeElement,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},stopPropagation(){this.stopped=true;},...options};for(const listener of listeners.get('keydown')||[])listener(event);flush();return event;};
 const click=label=>{button(label).props.onClick();return flush();};
 const update=next=>{props={...props,...next};render();return flush();};
 const unmount=()=>{live=false;for(const slot of slots)slot?.cleanup?.();effects.length=0;};
 render();flush();return{find,button,key,click,update,unmount,flush,calls,document,origin,nodes,Element,SourceVideoPlayer,get tree(){return tree;},get focusables(){return focusables;}};
}

test('default single preview remains opt-in: no gallery, original media URL, zoom/download and close',()=>{
 const h=harness({onAssetChange:false});assert(!h.find(node=>node.props.className==='mpv-thumbnails'));assert.equal(h.button('上一个文件'),undefined);
 const image=h.find(node=>node.type==='img');assert.equal(image.props.src,'/api/assets/'+uuid(1)+'/file');assert.equal(image.props.style.maxWidth,'calc((100vw - 64px) * 1)');assert.equal(image.props.style.maxHeight,'calc((100dvh - 188px) * 1)');
 h.click('放大');assert.equal(h.find(node=>node.type==='img').props.style.maxWidth,'calc((100vw - 64px) * 1.25)');assert.equal(h.find(node=>node.type==='a').props.download,asset(1).name);
 const event=h.key('ArrowRight');assert.equal(event.defaultPrevented,false);assert.deepEqual(h.calls.changed,[]);h.click('关闭预览');assert.equal(h.calls.close,1);
});

test('gallery only includes usable media once and never forwards provider URLs for asset files',()=>{
 const video=asset(2,'video/mp4'),audio=asset(3,'audio/mpeg');const h=harness({assets:[asset(1),video,{...video,name:'duplicate'},audio,asset(4,'application/json'),{...asset(5),archived:true},null,{...asset(6),url:''}]});
 const thumbs=walk(h.tree).filter(node=>node.type==='button'&&String(node.props.className||'').startsWith('mpv-thumbnail'));assert.equal(thumbs.length,3);assert.equal(thumbs.filter(node=>node.props['aria-pressed']).length,1);
 const thumbVideo=h.find(node=>node.type==='video');assert.equal(thumbVideo.props.src,'/api/assets/'+video.id+'/file');assert.equal(thumbVideo.props.muted,true);assert.equal(thumbVideo.props.preload,'metadata');assert.equal(thumbVideo.props.autoPlay,undefined);assert.equal(thumbVideo.props.controls,undefined);assert.equal(thumbVideo.props.tabIndex,-1);
 const media={duration:1,currentTime:0};thumbVideo.props.onLoadedMetadata({currentTarget:media});assert.equal(media.currentTime,.1);assert(!JSON.stringify(thumbs.map(node=>node.props.children.props?.src)).includes('provider.invalid'));
});

test('gallery rejects noncanonical asset ids before rendering remote thumbnails while legacy single preview stays compatible',()=>{
 const external={...asset(8),id:'external',url:'https://provider.invalid/private.png'},malformed={...asset(9,'video/mp4'),id:'a'.repeat(36)},one=asset(1);
 const h=harness({assets:[one,external,malformed]});assert.equal(walk(h.tree).filter(node=>node.type==='button'&&String(node.props.className||'').startsWith('mpv-thumbnail')).length,1);assert.equal(h.button('下一个文件'),undefined);
 assert(!walk(h.tree).some(node=>typeof node.props.src==='string'&&!node.props.src.startsWith('/api/assets/')));
 const rejected=harness({asset:external,assets:[external]});assert.equal(rejected.tree,null);assert.equal(rejected.calls.close,1);
 const legacy=harness({asset:external,onAssetChange:false});assert.equal(legacy.find(node=>node.type==='img').props.src,external.url);assert.equal(legacy.calls.close,0);
});

test('mixed media navigation wraps both ways, calls parent with actual assets and keys the player',()=>{
 const image=asset(1),video=asset(2,'video/mp4'),h=harness({assets:[image,video]});h.click('下一个文件');const player=h.find(node=>node.type===h.SourceVideoPlayer);assert.equal(player.props.src,'/api/assets/'+video.id+'/file');assert(player.key.includes(video.id));assert.equal(player.props.autoPlay,undefined);
 h.click('下一个文件');assert(h.find(node=>node.type==='img'&&node.props.alt===image.name));h.click('上一个文件');assert(h.find(node=>node.type===h.SourceVideoPlayer));assert.deepEqual(h.calls.changed.map(item=>item.id),[video.id,image.id,video.id]);
 h.update({asset:video});h.click('下一个文件');assert(h.find(node=>node.type==='img'&&node.props.alt===image.name));
});

test('keyboard arrows switch files but leave video/inputs and consumed events to their own controls',()=>{
 const h=harness({assets:[asset(1),asset(2,'video/mp4'),asset(3,'audio/mpeg')]});assert(h.key('ArrowRight').defaultPrevented);assert(h.find(node=>node.type===h.SourceVideoPlayer));
 const input=new h.Element('player/input',true);assert.equal(h.key('ArrowRight',{target:input}).defaultPrevented,false);assert.equal(h.calls.changed.length,1);
 h.key('ArrowRight',{defaultPrevented:true});h.key('ArrowRight',{ctrlKey:true});assert.equal(h.calls.changed.length,1);
 assert(h.key('ArrowLeft').defaultPrevented);assert(h.find(node=>node.type==='img'&&node.props.alt===asset(1).name));
});

test('switching resets image zoom and errors; late errors from the previous source cannot leak',()=>{
 const h=harness({assets:[asset(1),asset(2)]});const old=h.find(node=>node.type==='img'&&node.props.alt===asset(1).name);h.click('放大');old.props.onError();h.flush();assert(h.find(node=>node.props.role==='alert'));
 h.click('下一个文件');assert.equal(h.find(node=>node.props.role==='alert'),undefined);assert.match(h.find(node=>node.type==='img'&&node.props.alt===asset(2).name).props.style.maxWidth,/\* 1\)/);
 old.props.onError();h.flush();assert.equal(h.find(node=>node.props.role==='alert'),undefined);h.unmount();old.props.onError();assert.deepEqual(h.calls.afterUnmount,[]);
});

test('same-id legacy URL changes reset preview and ignore stale media callbacks',()=>{
 const before={...asset(1),id:'legacy-preview',url:'/source/before.png'},after={...before,url:'/source/after.png'};
 const h=harness({asset:before,onAssetChange:false}),old=h.find(node=>node.type==='img');h.click('放大');h.update({asset:after});const current=h.find(node=>node.type==='img');assert.equal(current.props.src,after.url);assert.notEqual(old.key,current.key);assert.match(current.props.style.maxWidth,/\* 1\)/);
 old.props.onError();h.flush();assert.equal(h.find(node=>node.props.role==='alert'),undefined);current.props.onError();h.flush();assert(h.find(node=>node.props.role==='alert'));
});

test('new/reordered files preserve selected identity; archived or removed selection closes without showing stale media',()=>{
 const one=asset(1),two=asset(2),three=asset(3),h=harness({assets:[one,two]});h.click('下一个文件');h.update({assets:[three,two,one]});assert(h.find(node=>node.type==='img'&&node.props.alt===two.name));assert.equal(h.calls.close,0);
 h.update({assets:[three,{...two,archived:true},one]});assert.equal(h.tree,null);assert.equal(h.calls.close,1);h.flush();assert.equal(h.calls.close,1);
 const empty=harness({assets:[]});assert.equal(empty.tree,null);assert.equal(empty.calls.close,1);
});

test('focus stays within the gallery, Escape closes and unmount restores the original output row',()=>{
 const h=harness({assets:[asset(1),asset(2,'video/mp4')]});assert.equal(h.document.body.style.overflow,'hidden');assert.equal(h.document.activeElement.name,'关闭预览');
 const last=h.focusables.at(-1);last.focus();assert(h.key('Tab').defaultPrevented);assert.equal(h.document.activeElement.name,'关闭预览');
 assert(h.key('Tab',{shiftKey:true}).defaultPrevented);assert.equal(h.document.activeElement,last);const escape=h.key('Escape');assert(escape.defaultPrevented);assert(escape.stopped);assert.equal(h.calls.close,1);
 h.unmount();assert.equal(h.document.activeElement,h.origin);assert.equal(h.document.body.style.overflow,'scroll');assert.equal([...h.nodes.values()].filter(node=>node.name==='关闭预览').length,1);
});

test('gallery chrome preserves measured controls and scopes additions away from existing callers',async()=>{
 const css=await readFile(new URL('../src/media-preview.css',import.meta.url),'utf8');assert.match(css,/\.mpv-gallery \.mpv-gallery-previous,[^{]+\{[^}]*width:48px;height:48px/);assert.match(css,/\.mpv-thumbnails\{[^}]*bottom:40px[^}]*gap:8px/);assert.match(css,/\.mpv-thumbnail\{[^}]*width:60px;height:60px/);assert.match(css,/\.mpv-thumbnail\.selected\{border-color:#fff\}/);
 const h=harness({assets:[asset(1)]});assert(h.find(node=>node.props.className==='mpv-thumbnails'));assert.equal(h.button('下一个文件'),undefined);assert.equal(h.calls.close,0);
});

test('short gallery video stages reserve the thumbnail clearance without moving the measured desktop layout',async()=>{
 const css=await readFile(new URL('../src/media-preview.css',import.meta.url),'utf8');
 assert.match(css,/\.mpv-gallery\.mpv-video \.mpv-stage\{top:calc\(\(100dvh - 75dvh\)\/2 - 20px\);bottom:auto;[^}]*height:75dvh/);
 assert.match(css,/@media\(max-height:671px\)\{\.mpv-gallery\.mpv-video \.mpv-stage\{top:min\(48px,8dvh\);bottom:132px;height:auto\}/);
 assert.match(css,/@media\(max-width:600px\)[\s\S]*?\.mpv-gallery\.mpv-video \.mpv-stage\{top:76px;bottom:132px;[^}]*height:auto/);
 for(const [height,mobile] of [[896,false],[600,false],[400,false],[844,true],[700,true],[400,true]]){
  const short=height<=671,top=short?Math.min(48,height*.08):mobile?76:height*.125-20;
  const stageHeight=short||mobile?height-top-132:height*.75,thumbnailTop=height-100;
  assert(top+stageHeight<=thumbnailTop-32,`H=${height} mobile=${mobile} preserves at least 32px between video and thumbs`);
  if(height===896){assert.equal(top,92);assert.equal(stageHeight,672);}
 }
 assert.match(css,/\.mpv-gallery\.mpv-video \.source-video-player\{[^}]*border-radius:12px;overflow:hidden/);
});
