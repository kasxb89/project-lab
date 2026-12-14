import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

// Exercise the production route hooks with a deterministic React-style scheduler.
// The remaining asset network/role handlers are outside this route-only fixture.
const source=await readFile(new URL('../src/AssetsWorkspace.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('AssetsWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length,0);
const component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='AssetsWorkspace');
const end=component.body.statements.findIndex(node=>ts.isVariableStatement(node)&&node.declarationList.declarations.some(declaration=>declaration.name.getText(ast)==='assetRefresh'));
assert(end>0,'route hooks must be included before asset loading state');
const prefix=component.body.statements.slice(0,end).map(node=>node.getText(ast)).join('\n');
const compiled=ts.transpileModule('function routeState({path,embeddedRoleMethod}){'+prefix+';return {activePath,generated,type,setType,selected,setSelected};}',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;

function harness(props={},initial='/assets'){
 const slots=[],effects=[],listeners=new Map();let cursor=0,current;
 const window={location:new URL('http://fixture.invalid'+initial),addEventListener:(name,handler)=>{if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(handler);},removeEventListener:(name,handler)=>listeners.get(name)?.delete(handler)};
 const useState=initial=>{const index=cursor++;if(!(index in slots))slots[index]=typeof initial==='function'?initial():initial;return[slots[index],value=>slots[index]=typeof value==='function'?value(slots[index]):value];};
 const useRef=initial=>{const index=cursor++;return slots[index]??=( {current:initial} );};
 const useEffect=(effect,deps)=>{const index=cursor++,previous=slots[index];if(!previous||deps.some((value,i)=>value!==previous.deps[i]))effects.push(()=>{previous?.cleanup?.();slots[index]={deps,cleanup:effect()};});};
 const Component=new Function('useState','useRef','useEffect','window',compiled+';return routeState;')(useState,useRef,useEffect,window);
 const render=()=>{cursor=0;return current=Component(props);};
 const flush=()=>{for(let i=0;i<4;i++){for(const effect of effects.splice(0))effect();render();}return current;};
 const route=(path,event)=>{window.location=new URL('http://fixture.invalid'+path);for(const handler of listeners.get(event)||[])handler();return flush();};
 render();flush();return{props,flush,route,listeners,unmount:()=>{for(const slot of slots)slot?.cleanup?.();},get current(){return current;}};
}

test('controlled pushState路由在同一资产组件中同步角色/全部分类，并清除跨分类批量选择',()=>{
 const h=harness({path:'/assets'});assert.equal(h.current.type,'all');h.current.setType('image');h.current.setSelected(['original-selection']);h.flush();assert.equal(h.current.type,'image','普通重渲染不覆盖手工分类');
 h.props.path='/assets#character';h.flush();assert.equal(h.current.type,'role');assert.deepEqual(h.current.selected,[]);
 h.current.setSelected(['role:one']);h.props.path='/assets';h.flush();assert.equal(h.current.type,'all');assert.deepEqual(h.current.selected,[]);
 h.props.path='/assets#character';h.flush();assert.equal(h.current.type,'role');assert.equal([...h.listeners.values()].reduce((total,set)=>total+set.size,0),0,'controlled导航由父级path提供，不重复监听浏览器');
});

test('独立资产页监听hashchange与popstate，前进后退同步并在卸载时移除监听',()=>{
 const h=harness();assert.equal(h.current.type,'all');h.route('/assets#character','hashchange');assert.equal(h.current.type,'role');h.route('/assets','popstate');assert.equal(h.current.type,'all');h.route('/assets#character','popstate');assert.equal(h.current.type,'role');
 h.unmount();assert.equal([...h.listeners.values()].reduce((total,set)=>total+set.size,0),0);
});

test('生成结果页不误进入角色分类，嵌入角色表单的自身选择不受外层hash变化重置',()=>{
 const results=harness({path:'/assets/generated#character'});assert.equal(results.current.generated,true);assert.equal(results.current.type,'all');results.props.path='/assets#character';results.flush();assert.equal(results.current.generated,false);assert.equal(results.current.type,'role');
 const embedded=harness({path:'/assets',embeddedRoleMethod:null});embedded.current.setType('image');embedded.current.setSelected(['draft-choice']);embedded.flush();embedded.props.path='/assets#character';embedded.flush();assert.equal(embedded.current.type,'image');assert.deepEqual(embedded.current.selected,['draft-choice']);
});
