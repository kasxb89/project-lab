import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';

const source=await readFile(new URL('../src/HomeWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('HomeWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length,0);
const picker=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='HomeModePicker');
const modes=ast.statements.find(node=>ts.isVariableStatement(node)&&node.declarationList.declarations.some(item=>item.name.getText(ast)==='HOME_MODES'));
const compiled=ts.transpileModule(modes.getText(ast)+'\n'+picker.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText;
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const label=node=>React.Children.toArray(node.props.children).map(child=>typeof child==='string'?child:React.isValidElement(child)?label(child):'').join('');

function harness({value='Agent 模式',width=1710,height=896,rect={left:471,top:296,bottom:328}}={}){
  const slots=[],effects=[],microtasks=[],bindings=[],changes=[],afterUnmount=[],documentEvents=new Map(),windowEvents=new Map();let cursor=0,tree,live=true;
  const document={activeElement:null,addEventListener:(name,listener)=>{if(!documentEvents.has(name))documentEvents.set(name,new Set());documentEvents.get(name).add(listener);},removeEventListener:(name,listener)=>documentEvents.get(name)?.delete(listener),querySelectorAll:()=>[before,trigger,...optionNodes,after]};
  const node=name=>({name,isConnected:true,tabIndex:0,getClientRects:()=>[{}],focus(){document.activeElement=this;}});
  const before=node('textarea'),trigger={...node('trigger'),getBoundingClientRect:()=>rect},after=node('microphone'),optionNodes=[0,1,2].map(index=>node('option-'+index));
  const menu={...node('menu'),offsetHeight:156},host={...node('host'),contains:target=>target===host||target===trigger||target===menu||optionNodes.includes(target)};
  const window={innerWidth:width,innerHeight:height,addEventListener:(name,listener)=>{if(!windowEvents.has(name))windowEvents.set(name,new Set());windowEvents.get(name).add(listener);},removeEventListener:(name,listener)=>windowEvents.get(name)?.delete(listener)};
  const useState=initial=>{const index=cursor++;if(!(index in slots))slots[index]=typeof initial==='function'?initial():initial;return[slots[index],next=>{if(!live)afterUnmount.push(index);slots[index]=typeof next==='function'?next(slots[index]):next;}];};
  const useRef=initial=>{const index=cursor++;return slots[index]??={current:initial};};
  const useEffect=(effect,deps)=>{const index=cursor++,previous=slots[index];if(!previous||deps.some((value,i)=>value!==previous.deps[i]))effects.push(()=>{previous?.cleanup?.();slots[index]={deps,cleanup:effect()};});};
  const context={React,useState,useRef,useEffect,useLayoutEffect:useEffect,useId:()=>useRef('home-mode-test').current,window,document,queueMicrotask:callback=>microtasks.push(callback),SourceIcon:props=>React.createElement('svg',{'data-icon':props.name})};
  const Component=new Function(...Object.keys(context),compiled+';return HomeModePicker;')(...Object.values(context));
  const bind=(ref,value)=>{if(typeof ref==='function')ref(value);else ref.current=value;bindings.push(ref);};
  const render=()=>{for(const ref of bindings.splice(0)){if(typeof ref==='function')ref(null);else ref.current=null;}cursor=0;tree=Component({value,onChange:next=>{changes.push(next);value=next;}});let option=0;for(const item of walk(tree)){if(!item.props.ref)continue;const target=item.props.className==='hw-mode-selector'?host:item.props.className==='hw-mode-menu'?menu:item.props.role==='combobox'?trigger:optionNodes[option++];bind(item.props.ref,target);}return tree;};
  const flush=()=>{for(let i=0;i<6;i++){for(const effect of effects.splice(0))effect();for(const job of microtasks.splice(0))job();render();}return tree;};
  const find=predicate=>walk(tree).find(predicate),combo=()=>find(item=>item.props.role==='combobox'),options=()=>walk(tree).filter(item=>item.props.role==='option');
  const click=()=>{combo().props.onClick();flush();};
  const key=(key,shiftKey=false)=>{let prevented=false,stopped=false;const list=find(item=>item.props.role==='listbox');(list||combo()).props.onKeyDown({key,shiftKey,preventDefault:()=>prevented=true,stopPropagation:()=>stopped=true});flush();return{prevented,stopped};};
  const emit=(kind,name,event={})=>{for(const listener of(kind==='document'?documentEvents:windowEvents).get(name)||[])listener(event);flush();};
  const unmount=()=>{live=false;host.isConnected=false;for(const ref of bindings.splice(0)){if(typeof ref==='function')ref(null);else ref.current=null;}for(const slot of slots)slot?.cleanup?.();effects.length=0;};
  render();flush();return{render,flush,find,combo,options,click,key,emit,unmount,changes,afterUnmount,document,window,rect,before,trigger,after,optionNodes,host,documentEvents,windowEvents,microtasks,get tree(){return tree;}};
}

test('首页模式菜单顺序/选中状态与原站一致，显示名称映射为原有内部值',()=>{
  const h=harness();assert.equal(h.combo().props['aria-expanded'],false);assert.equal(label(h.combo()),'Agent 模式');assert.equal(h.options().length,0);h.click();
  assert.equal(h.find(item=>item.props.className==='hw-mode-title').props.children,'创作类型');assert.deepEqual(h.options().map(label),['Agent 模式','视频生成','图片生成']);assert.deepEqual(h.options().map(item=>item.props['aria-selected']),[true,false,false]);assert.equal(h.document.activeElement,h.optionNodes[0]);
  h.options()[1].props.onClick();h.flush();assert.deepEqual(h.changes,['视频模式']);assert.equal(label(h.combo()),'视频生成');assert.equal(h.combo().props['aria-expanded'],false);assert.equal(h.document.activeElement,h.trigger);
  h.click();h.options()[2].props.onClick();h.flush();assert.deepEqual(h.changes,['视频模式','图片模式']);assert.equal(label(h.combo()),'图片生成');
});

test('上下方向、Home/End、Enter/Space 可以完整选模式且选中后焦点回到触发按钮',()=>{
  const h=harness();assert.equal(h.key('ArrowDown').prevented,true);assert.equal(h.document.activeElement,h.optionNodes[0]);h.key('ArrowDown');assert.equal(h.document.activeElement,h.optionNodes[1]);h.key('Enter');assert.deepEqual(h.changes,['视频模式']);assert.equal(h.document.activeElement,h.trigger);
  h.click();h.key('End');assert.equal(h.document.activeElement,h.optionNodes[2]);h.key('ArrowDown');assert.equal(h.document.activeElement,h.optionNodes[0]);h.key('ArrowUp');assert.equal(h.document.activeElement,h.optionNodes[2]);h.key('Home');assert.equal(h.document.activeElement,h.optionNodes[0]);h.key(' ');assert.deepEqual(h.changes,['视频模式','Agent 模式']);assert.equal(h.document.activeElement,h.trigger);
});

test('Escape 取消不更改模式并归还焦点，outside 点击关闭且不会抢走外部按钮焦点',()=>{
  const h=harness();h.click();const event=h.key('Escape');assert.deepEqual(event,{prevented:true,stopped:true});assert.equal(h.options().length,0);assert.deepEqual(h.changes,[]);assert.equal(h.document.activeElement,h.trigger);
  h.click();h.emit('document','pointerdown',{target:h.optionNodes[1]});assert.equal(h.options().length,3);h.document.activeElement=h.after;h.emit('document','pointerdown',{target:h.after});assert.equal(h.options().length,0);assert.equal(h.document.activeElement,h.after);assert.deepEqual(h.changes,[]);
});

test('Tab 与 Shift+Tab 不选择模式，关闭后按正常页面顺序进入前后可操作控件',()=>{
  const h=harness();h.click();assert.equal(h.key('Tab').prevented,true);assert.equal(h.options().length,0);assert.equal(h.document.activeElement,h.after);assert.deepEqual(h.changes,[]);
  h.click();h.key('Tab',true);assert.equal(h.document.activeElement,h.before);assert.equal(h.options().length,0);assert.deepEqual(h.changes,[]);
});

test('菜单锚定 trigger，并随滚动/resize 调整在手机视口内，空间不足时上翻',()=>{
  const h=harness();h.click();let menu=h.find(item=>item.props.className==='hw-mode-menu');assert.deepEqual(menu.props.style,{left:471,top:340,maxHeight:872});
  h.window.innerWidth=390;h.window.innerHeight=844;Object.assign(h.rect,{left:330,top:740,bottom:772});h.emit('window','resize');menu=h.find(item=>item.props.className==='hw-mode-menu');assert.equal(menu.props.style.left,222);assert.equal(menu.props.style.top,572);assert(menu.props.style.left+156<=h.window.innerWidth-12);
  Object.assign(h.rect,{left:34,top:292,bottom:324});h.emit('window','scroll');menu=h.find(item=>item.props.className==='hw-mode-menu');assert.equal(menu.props.style.left,34);assert.equal(menu.props.style.top,336);
});

test('关闭/卸载移除全局监听，延迟 Tab 焦点任务不能影响已经卸载的页面',()=>{
  const h=harness();h.click();assert.equal(h.documentEvents.get('pointerdown').size,1);assert.equal(h.windowEvents.get('resize').size,1);h.key('Escape');assert.equal(h.documentEvents.get('pointerdown').size,0);assert.equal(h.windowEvents.get('resize').size,0);assert.equal(h.windowEvents.get('scroll').size,0);
  h.click();const list=h.find(item=>item.props.role==='listbox');list.props.onKeyDown({key:'Tab',shiftKey:false,preventDefault(){},stopPropagation(){}});const before=h.document.activeElement;h.unmount();for(const task of h.microtasks.splice(0))task();assert.equal(h.document.activeElement,before);assert.equal(h.documentEvents.get('pointerdown').size,0);assert.equal(h.windowEvents.get('resize').size,0);assert.deepEqual(h.afterUnmount,[]);
});

test('三种新显示名称仍走原有实际发送路由，不提交额外模型请求',()=>{
  const home=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='HomeWorkspace'),send=home.body.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='send');
  const code=ts.transpileModule(send.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
  for(const [mode,expected] of[['Agent 模式','/agent-cloud'],['视频模式','/toolbox/video-generation'],['图片模式','/toolbox/image-generation']]){
    const calls=[],saved=new Map();new Function('mode','sessionStorage','workspaceStorageKey','prompt','references','onNavigate',code+';send();')(mode,{setItem:(key,value)=>saved.set(key,value)},key=>key,'真实提示词',['asset-id'],path=>calls.push(path));assert.deepEqual(calls,[expected]);assert.equal(saved.get('replica.initialPrompt'),'真实提示词');assert.equal(saved.get('replica.initialAssets'),'["asset-id"]');
  }
});
