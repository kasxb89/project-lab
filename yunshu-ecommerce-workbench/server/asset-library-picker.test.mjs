import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';

const source=await readFile(new URL('../src/AssetEditDialog.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('AssetEditDialog.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length,0);
const picker=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='AssetLibraryPicker');
const compiled=ts.transpileModule(picker.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText;
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const label=node=>React.Children.toArray(node.props.children).map(child=>typeof child==='string'?child:React.isValidElement(child)?label(child):'').join('');
const library=(id,title,archived=false)=>({id,title,archived});

function harness({value='',libraries=[library('a','素材库A'),library('b','素材库B'),library('archived','已归档',true)],disabled=false,width=1710,height=896,rect={left:688,top:567,bottom:599,width:334}}={}){
  const props={value,libraries,disabled},slots=[],effects=[],microtasks=[],bindings=[],changes=[],afterUnmount=[],documentEvents=new Map(),windowEvents=new Map();let cursor=0,tree,live=true;
  const document={activeElement:null,addEventListener:(name,listener,capture=false)=>{if(!documentEvents.has(name))documentEvents.set(name,new Map());documentEvents.get(name).set(listener,!!capture);},removeEventListener:(name,listener)=>documentEvents.get(name)?.delete(listener)};
  const node=name=>({name,isConnected:true,tabIndex:0,getClientRects:()=>[{}],focus(){document.activeElement=this;}});
  const close=node('modal-close'),before=node('name-input'),cancel=node('cancel'),save=node('save'),optionNodes=Array.from({length:30},(_,index)=>node('option-'+index));
  const form={querySelectorAll:()=>[close,before,trigger,...optionNodes,cancel,save]};
  const trigger={...node('trigger'),getBoundingClientRect:()=>rect,closest:()=>form};
  const host={...node('host'),contains:target=>target===host||target===trigger||optionNodes.includes(target)};
  const window={innerWidth:width,innerHeight:height,addEventListener:(name,listener)=>{if(!windowEvents.has(name))windowEvents.set(name,new Set());windowEvents.get(name).add(listener);},removeEventListener:(name,listener)=>windowEvents.get(name)?.delete(listener)};
  const useState=initial=>{const index=cursor++;if(!(index in slots))slots[index]=typeof initial==='function'?initial():initial;return[slots[index],next=>{if(!live)afterUnmount.push(index);slots[index]=typeof next==='function'?next(slots[index]):next;}];};
  const useRef=initial=>{const index=cursor++;return slots[index]??={current:initial};};
  const useEffect=(effect,deps)=>{const index=cursor++,previous=slots[index];if(!previous||deps.some((value,i)=>value!==previous.deps[i]))effects.push(()=>{previous?.cleanup?.();slots[index]={deps,cleanup:effect()};});};
  const context={React,useState,useRef,useEffect,useLayoutEffect:useEffect,useId:()=>useRef('asset-library-test').current,window,document,queueMicrotask:callback=>microtasks.push(callback),SourceIcon:props=>React.createElement('svg',{'data-icon':props.name})};
  const Component=new Function(...Object.keys(context),compiled+';return AssetLibraryPicker;')(...Object.values(context));
  const bind=(ref,value)=>{if(typeof ref==='function')ref(value);else ref.current=value;bindings.push(ref);};
  const render=()=>{for(const ref of bindings.splice(0)){if(typeof ref==='function')ref(null);else ref.current=null;}cursor=0;tree=Component({...props,onChange:next=>{changes.push(next);props.value=next;}});let option=0;for(const item of walk(tree)){if(!item.props.ref)continue;bind(item.props.ref,item.props.className==='aw-asset-library-picker'?host:item.props.role==='combobox'?trigger:optionNodes[option++]);}return tree;};
  const flush=()=>{for(let i=0;i<6;i++){for(const effect of effects.splice(0))effect();for(const task of microtasks.splice(0))task();render();}return tree;};
  const find=predicate=>walk(tree).find(predicate),combo=()=>find(item=>item.props.role==='combobox'),options=()=>walk(tree).filter(item=>item.props.role==='option');
  const click=()=>{combo().props.onClick();flush();};
  const key=(key,shiftKey=false)=>{let prevented=false,stopped=false;const list=find(item=>item.props.role==='listbox');(list||combo()).props.onKeyDown({key,shiftKey,preventDefault:()=>prevented=true,stopPropagation:()=>stopped=true});flush();return{prevented,stopped};};
  const emit=(kind,name,event={})=>{
    let stopped=false;event={...event,preventDefault(){this.prevented=true;},stopImmediatePropagation(){stopped=true;}};
    if(kind==='document'){const listeners=[...(documentEvents.get(name)||new Map())];for(const capture of[true,false]){for(const [listener,flag]of listeners){if(flag===capture)listener(event);if(stopped)break;}if(stopped)break;}}else for(const listener of windowEvents.get(name)||[])listener(event);
    flush();return event;
  };
  const update=next=>{Object.assign(props,next);render();flush();};
  const unmount=()=>{live=false;host.isConnected=false;for(const ref of bindings.splice(0)){if(typeof ref==='function')ref(null);else ref.current=null;}for(const slot of slots)slot?.cleanup?.();effects.length=0;};
  render();flush();return{render,flush,find,combo,options,click,key,emit,update,unmount,props,changes,afterUnmount,document,window,rect,close,before,cancel,save,trigger,optionNodes,host,documentEvents,windowEvents,microtasks};
}

test('资产库菜单只列默认及实际未归档库，选项只回调草稿且关闭后焦点回到按钮',()=>{
  const h=harness();assert.equal(label(h.combo()),'默认');h.click();assert.deepEqual(h.options().map(label),['默认','素材库A','素材库B']);assert.deepEqual(h.options().map(item=>item.props['aria-selected']),[true,false,false]);
  const choose=h.options()[1].props.onClick;choose();choose();h.flush();assert.deepEqual(h.changes,['a']);assert.equal(label(h.combo()),'素材库A');assert.equal(h.options().length,0);assert.equal(h.document.activeElement,h.trigger);
  h.click();assert.deepEqual(h.options().map(item=>item.props['aria-selected']),[false,true,false]);h.options()[0].props.onClick();h.flush();assert.deepEqual(h.changes,['a','']);
});

test('上下/Home/End/Enter/Space 完整键盘选择；Tab/Shift+Tab 关菜单并留在编辑弹层内',()=>{
  const h=harness();h.key('ArrowDown');assert.equal(h.document.activeElement,h.optionNodes[0]);h.key('ArrowDown');h.key('Enter');assert.deepEqual(h.changes,['a']);assert.equal(h.document.activeElement,h.trigger);
  h.click();h.key('End');assert.equal(h.document.activeElement,h.optionNodes[2]);h.key('ArrowDown');assert.equal(h.document.activeElement,h.optionNodes[0]);h.key('ArrowUp');assert.equal(h.document.activeElement,h.optionNodes[2]);h.key('Home');h.key(' ');assert.deepEqual(h.changes,['a','']);
  h.click();h.key('Tab');assert.equal(h.document.activeElement,h.cancel);assert.equal(h.options().length,0);h.click();h.key('Tab',true);assert.equal(h.document.activeElement,h.before);assert.deepEqual(h.changes,['a','']);
});

test('Escape 捕获先收起资产库，第二次Escape再交给父弹层；outside不改草稿或抢外部焦点',()=>{
  const h=harness();let parentEscapes=0;h.document.addEventListener('keydown',event=>{if(event.key==='Escape')parentEscapes++;});h.click();
  const first=h.emit('document','keydown',{key:'Escape'});assert.equal(first.prevented,true);assert.equal(parentEscapes,0);assert.equal(h.options().length,0);assert.equal(h.document.activeElement,h.trigger);
  h.emit('document','keydown',{key:'Escape'});assert.equal(parentEscapes,1);h.click();h.document.activeElement=h.before;h.emit('document','pointerdown',{target:h.before});assert.equal(h.options().length,0);assert.equal(h.document.activeElement,h.before);assert.deepEqual(h.changes,[]);
});

test('保存期间禁用真实选择器，已经关闭的旧选项或卸载后的迟到回调不能改草稿',()=>{
  const h=harness();h.click();const late=h.options()[1].props.onClick;h.update({disabled:true});assert.equal(h.combo().props.disabled,true);assert.equal(h.options().length,0);late();h.click();assert.equal(h.options().length,0);assert.deepEqual(h.changes,[]);
  h.update({disabled:false});h.click();const unmounted=h.options()[2].props.onClick;h.unmount();unmounted();assert.deepEqual(h.changes,[]);assert.deepEqual(h.afterUnmount,[]);assert.equal(h.documentEvents.get('pointerdown').size,0);assert.equal(h.documentEvents.get('keydown').size,0);assert.equal(h.windowEvents.get('resize').size,0);
});

test('默认菜单41px、多库最大240px，定位下方4px并随视口/滚动变化防溢出',()=>{
  const h=harness({libraries:[]});h.click();let menu=h.find(item=>item.props.role==='listbox');assert.deepEqual(menu.props.style,{left:688,top:603,width:334,maxHeight:240});
  h.window.innerWidth=390;h.window.innerHeight=844;Object.assign(h.rect,{left:24,top:770,bottom:802,width:342});h.emit('window','resize');menu=h.find(item=>item.props.role==='listbox');assert.equal(menu.props.style.left,24);assert.equal(menu.props.style.top,725);assert.equal(menu.props.style.width,342);
  h.update({libraries:Array.from({length:20},(_,i)=>library('lib-'+i,'资料库'+i))});menu=h.find(item=>item.props.role==='listbox');assert.equal(h.options().length,21);assert.equal(menu.props.style.top,526);assert.equal(menu.props.style.maxHeight,240);
  Object.assign(h.rect,{top:100,bottom:132});h.emit('window','scroll');menu=h.find(item=>item.props.role==='listbox');assert.equal(menu.props.style.top,136);
});

test('归档/删除当前库如实提示重新选择，库列表更新不写草稿或提交保存',()=>{
  const h=harness({value:'deleted'});assert.equal(label(h.combo()),'请选择资产库');h.click();assert.deepEqual(h.options().map(item=>item.props['aria-selected']),[false,false,false]);assert.deepEqual(h.changes,[]);
  h.update({libraries:[library('deleted','刚载入的库')]});assert.equal(label(h.combo()),'刚载入的库');assert.deepEqual(h.changes,[]);h.key('Escape');assert.deepEqual(h.changes,[]);
});

test('延迟Tab焦点任务不能在弹层卸载后重新聚焦旧表单',()=>{
  const h=harness();h.click();const list=h.find(item=>item.props.role==='listbox');list.props.onKeyDown({key:'Tab',shiftKey:false,preventDefault(){},stopPropagation(){}});const before=h.document.activeElement;h.unmount();for(const task of h.microtasks.splice(0))task();assert.equal(h.document.activeElement,before);assert.deepEqual(h.afterUnmount,[]);
});
