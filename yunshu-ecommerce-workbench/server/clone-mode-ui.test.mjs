import { planningSettings } from '../shared/planning-settings.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {CLONE_MODES,cloneMode,cloneModeIssue,cloneModeChange,cloneRequestPrompt,clonePromptBudget} from '../src/clone-modes.mjs';
import {characterReplacementIssue,characterReplacementRequest} from '../src/clone-reconstruction.mjs';
import {createCreationDraftSaver} from '../src/creation-draft-save.mjs';
const workspaceSource=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8');
const workspaceAst=ts.createSourceFile('CreationWorkspace.tsx',workspaceSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(workspaceAst.parseDiagnostics.length,0);
const workspace=workspaceAst.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='CreationWorkspace');
const code=(name,context,outer=false)=>new Function('planningSettings',...Object.keys(context),ts.transpileModule((outer?workspaceAst.statements:workspace.body.statements).find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name).getText(workspaceAst),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return '+name)(planningSettings,...Object.values(context));
const menuSource=await readFile(new URL('../src/CloneModeMenu.tsx',import.meta.url),'utf8'),menuAst=ts.createSourceFile('CloneModeMenu.tsx',menuSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const menu=menuAst.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='CloneModeMenu');
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const draft=()=>({tool:'clone',prompt:' 保留原片节奏，商品使用已选白瓷杯。 ',selected:['reference-video','owned-cup'],roleIds:['owned-person'],assetRoles:{'reference-video':'reference','owned-cup':'product'},settings:{modelId:'ycapi-minimax-h3',ratio:'9:16',resolution:'768p',duration:15,audio:true},counts:Array(9).fill(1),skill:'',director:false,autoDirector:false,directorPlan:{scenes:[{id:'stale'}]},directorTaskId:'old-plan'});

test('复刻方式只沿用data.skill；空值默认为深度，切换保留用户prompt、素材顺序与模型并清旧稿',()=>{
 assert.equal(cloneMode('').name,'深度复刻');const before=draft(),after={...before,...cloneModeChange('分镜复刻')};
 assert.equal(after.skill,'分镜复刻');assert.equal(after.prompt,before.prompt);assert.equal(after.settings,before.settings);assert.equal(after.selected,before.selected);assert.equal(after.assetRoles,before.assetRoles);assert.equal(after.roleIds,before.roleIds);assert.equal(after.directorPlan,undefined);assert.equal(after.directorTaskId,undefined);assert.equal(after.director,false);
 assert.equal(cloneModeChange('元素替换').skill,'元素替换');assert.equal(cloneMode('元素替换').name,'人物替换');assert.equal(cloneModeIssue('元素替换'),undefined);assert.equal(cloneModeIssue('分镜复刻'),undefined);
});
for(const modelId of ['minimax-h3','ycapi-minimax-h3'])test(modelId+'的quote/submit实际共用编译后的模式指令，切换不能只换label',async()=>{
 const current={...draft(),...cloneModeChange('分镜复刻'),settings:{...draft().settings,modelId}},context={tool:'clone',assets:[],isSet:false,cloneRequestPrompt,MODULES:Array.from({length:9},(_,index)=>'module'+index)};
 const request=code('creationRequest',context)(current),captured=[];await code('submit',{isDeep:true,cloneModeIssue,clonePromptBudget,promptLimit:modelId==='minimax-h3'?4000:10000,form:{current},setError:reason=>assert.fail(reason),runCreditAction:async action=>captured.push(action),creationRequest:code('creationRequest',context)})();
 assert.deepEqual(captured[0],{kind:'generate',request});assert.equal(request.settings.modelId,modelId);assert.equal(request.skill,'分镜复刻');assert.match(request.prompt,/复刻方式：分镜复刻/);assert.match(request.prompt,/镜头顺序、景别变化/);assert(request.prompt.endsWith(current.prompt));assert.deepEqual(request.assetIds,current.selected);assert.deepEqual(request.roleIds,current.roleIds);assert.equal(request.directorPlan,undefined);
 const deep=code('creationRequest',context)({...current,skill:''});assert.match(deep.prompt,/复刻方式：深度复刻/);assert.notEqual(deep.prompt,request.prompt);assert.match(request.prompt,/不代表已经完成自动逐镜分析/);assert.equal(current.prompt,draft().prompt);
});
test('人物替换即使直接调用submit也拒绝不受支持的模型或缺少原片照片，不会回退到其它复刻模式',async()=>{
 let error='';await code('submit',{isDeep:true,cloneModeIssue,clonePromptBudget,promptLimit:4000,characterReplacementIssue,modelChoices:[],assets:[],form:{current:{...draft(),skill:'元素替换'}},setError:value=>error=value,runCreditAction:()=>assert.fail('不能提交缺少照片的视频编辑'),creationRequest:()=>assert.fail('不能编译无效请求')})();assert.match(error,/支持人物替换/);
});
test('人物替换不能绕入抽帧重建的高级工作台',async()=>{let error='';await code('advanced',{cloneModeIssue,form:{current:{...draft(),skill:'元素替换'}},setError:value=>error=value,setBusy:()=>assert.fail('不可用方式不能进入创建流程')})();assert.match(error,/本页核价与提交/);});
test('新建实际回调从defaults创建空skill，清除上一个项目复刻方式及导演稿',async()=>{
 const defaults=code('defaults',{},true),state={next:null,epoch:3,path:0};
 const context={setBusy:()=>{},flush:async()=>{},epoch:{get current(){return state.epoch;},set current(value){state.epoch=value;}},ids:{current:new Map([[3,'old-draft']])},setDraftId:value=>assert.equal(value,''),defaults,tool:'clone',modelChoices:[],preferredCatalogModel:()=>undefined,modelSettings:()=>assert.fail('空目录不改模型'),lastSaved:{current:new Map()},replaceDraft:value=>state.next=value,backup:()=>{},syncDraftPath:()=>state.path++,setError:reason=>{if(reason)assert.fail(reason);},message:reason=>reason.message};
 const memory=new Map(),draftSaver=createCreationDraftSaver({storage:{getItem:key=>memory.get(key)??null,setItem:(key,value)=>memory.set(key,value)},create:async()=>assert.fail('New draft preparation must not create a record'),save:async id=>({id})});
 Object.assign(context,{cacheKey:'clone-fixture',draftSaver,draftSessions:{current:new Map([[3,draftSaver.open('clone-fixture',{id:'old-draft',data:draft()})]])}});context.startDraftSession=code('startDraftSession',context);
 await code('newDraft',context)();assert.equal(state.next.skill,'');assert.equal(state.next.prompt,'');assert.deepEqual(state.next.selected,[]);assert.equal(state.next.directorPlan,undefined);assert.equal(state.epoch,4);assert.equal(state.path,1);
});
function menuFixture(){
 const refs=[],effects=[],handlers=new Map(),state={selected:[],closed:0,focus:0,toggled:0};
 const context={React,CLONE_MODES,cloneMode,Check:props=>React.createElement('svg',props),ChevronDown:props=>React.createElement('svg',props),useRef:value=>{const ref={current:value};refs.push(ref);return ref;},useEffect:effect=>effects.push(effect),document:{addEventListener:(kind,callback)=>handlers.set(kind,callback),removeEventListener:(kind,callback)=>{if(handlers.get(kind)===callback)handlers.delete(kind);}}};
 const Component=new Function('planningSettings',...Object.keys(context),ts.transpileModule(menu.getText(menuAst).replace(/^export default /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return CloneModeMenu;')(planningSettings,...Object.values(context));
 const tree=Component({value:'分镜复刻',open:true,onToggle:()=>state.toggled++,onClose:()=>state.closed++,onSelect:value=>state.selected.push(value)});refs[0].current={contains:target=>target?.inside===true};refs[1].current={focus:()=>state.focus++};const cleanup=effects[0]();
 return{tree,state,handlers,cleanup};
}
test('真实菜单三种可用模式含人物替换，切换/外点/Escape关闭并回触发焦点',()=>{
 const f=menuFixture();try{const nodes=walk(f.tree),trigger=nodes.find(node=>node.props['aria-label']==='复刻方式：分镜复刻');assert.equal(trigger.props['aria-expanded'],true);const cards=nodes.filter(node=>node.props.className?.startsWith('creation-clone-mode-card'));assert.equal(cards.length,3);assert.equal(cards[1].props['aria-pressed'],true);assert.equal(cards[2].props.disabled,false);assert.match(renderToStaticMarkup(f.tree),/人物替换/);
  cards[2].props.onClick();assert.deepEqual(f.state.selected,['元素替换']);assert.equal(f.state.focus,1);
  f.handlers.get('click')({target:{inside:true}});assert.equal(f.state.closed,1);f.handlers.get('click')({target:{inside:false}});assert.equal(f.state.closed,2);assert.equal(f.state.focus,2);
  let prevented=false;f.handlers.get('keydown')({key:'Escape',preventDefault:()=>prevented=true});assert.equal(prevented,true);assert.equal(f.state.closed,3);assert.equal(f.state.focus,3);
 }finally{f.cleanup();assert.equal(f.handlers.size,0);}
});
test('菜单尺寸契约与source证据一致，原图44px而非生成替代图，人物文案仅限deep',async()=>{
 const css=await readFile(new URL('../src/creation.css',import.meta.url),'utf8');assert.match(css,/width:442px;height:226\.5px/);assert.match(css,/grid-template-columns:repeat\(2,minmax\(0,202px\)\);grid-auto-rows:76px/);assert.match(css,/width:44px;height:44px/);
 assert.match(workspaceSource,/characterReplacing\?'新主人公照片'/);assert.match(workspaceSource,/picker==='person'\?\(isDeep\?'人物':'角色'\)/);
 for(const mode of CLONE_MODES)assert.match(mode.icon,/^\/source\/clone-mode-(deep|storyboard|replace)\.png$/);
});

test('真实H3原上限扣除非空前缀后，满额用户文字编译恰好合法且quote/submit一致',async()=>{
 const catalog=JSON.parse(await readFile(new URL('../shared/ycapi-catalog.json',import.meta.url),'utf8'));
 const actual=catalog.models.find(model=>model.id==='minimax-h3');assert.equal(actual.max_prompt_chars,10000);
 for(const [modelId,limit]of [['minimax-h3',4000],['ycapi-minimax-h3',actual.max_prompt_chars]])for(const skill of ['', '深度复刻','分镜复刻']){
  const budget=clonePromptBudget(skill,limit),prompt='字'.repeat(budget.inputMaxLength),full=clonePromptBudget(skill,limit,prompt);assert.equal(full.error,undefined);assert.equal(full.remaining,0);assert.equal(full.compiledLength,limit);assert.equal(cloneRequestPrompt(skill,prompt).length,limit);assert(clonePromptBudget(skill,limit,prompt+'多').error);
  const current={...draft(),...cloneModeChange(skill||'深度复刻'),skill,prompt,settings:{...draft().settings,modelId}},context={tool:'clone',assets:[],isSet:false,cloneRequestPrompt,MODULES:Array.from({length:9},(_,index)=>'module'+index)},request=code('creationRequest',context)(current),actions=[];
  await code('submit',{isDeep:true,cloneModeIssue,clonePromptBudget,promptLimit:limit,form:{current},setError:reason=>assert.fail(reason),runCreditAction:async action=>actions.push(action),creationRequest:code('creationRequest',context)})();assert.deepEqual(actions[0].request,request);assert.equal(request.prompt.length,limit);
 }
});
test('空/空白说明的placeholder独立计算，不把placeholder误扣为非空开销；旧超长草稿拒绝提交不截断',async()=>{
 for(const skill of ['', '分镜复刻']){
  const empty=clonePromptBudget(skill,4000,''),single=clonePromptBudget(skill,4000,'X'),blank=clonePromptBudget(skill,4000,'   ');assert.equal(empty.inputMaxLength,single.inputMaxLength);assert.equal(empty.overhead,single.compiledLength-1);assert.equal(empty.compiledLength,cloneRequestPrompt(skill,'').length);assert.equal(blank.compiledLength,empty.compiledLength);assert(empty.compiledLength>empty.overhead);assert.equal(empty.error,undefined);assert.equal(blank.error,undefined);assert(clonePromptBudget(skill,empty.compiledLength-1,'').error);
  const prompt='长'.repeat(empty.inputMaxLength+1),current={...draft(),skill,prompt};let error='';await code('submit',{isDeep:true,cloneModeIssue,clonePromptBudget,promptLimit:4000,form:{current},setError:value=>error=value,runCreditAction:()=>assert.fail('不能提交超长说明'),creationRequest:()=>assert.fail('不能自动截断后提交')})();assert.match(error,/超过当前模型提示词上限/);assert.equal(current.prompt,prompt);
 }
});
