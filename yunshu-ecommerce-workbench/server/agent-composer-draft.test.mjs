import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { agentComposerDraft, readAgentComposerDraft, validateAgentComposerDraft } from '../src/agent-composer-draft.mjs';

const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const asset=(n,extra={})=>({id:id(n),mime:'image/png',...extra});
const role=(n,images,extra={})=>({id:id(n),archived:false,data:{authorized:true,imageIds:images,...extra}});
const initial=()=>agentComposerDraft({prompt:'未发送的真实想法',assetIds:[id(1),id(2),id(3)],roleAssetIds:{[id(9)]:[id(1),id(2)]}});

test('Agent草稿：刷新保留文字、附件与显式角色；仅序列化UUID和prompt，不保存文件或额外凭据字段',()=>{
 const original=initial(),encoded=JSON.stringify(agentComposerDraft({...original,file:{base64:'forbidden-file-bytes'},apiKey:'forbidden-key',approvalMode:'auto'}));
 assert.deepEqual(readAgentComposerDraft(encoded),original);assert.doesNotMatch(encoded,/base64|forbidden|apiKey|approvalMode/);
 const checked=validateAgentComposerDraft(readAgentComposerDraft(encoded),[asset(1),asset(2),asset(3)],[role(9,[id(1),id(2)])]);
 assert.deepEqual(checked,{draft:original,removedAssets:0,removedRoles:0});
 for(const raw of ['旧版本纯文字草稿','123','true','null'])assert.equal(readAgentComposerDraft(raw).prompt,raw);
});
test('Agent草稿：当前owner资产清单是权威，跨账户/归档/未知引用移除，角色改变不沿用旧绑定',()=>{
 const original=initial();
 const foreign=validateAgentComposerDraft(original,[],[]);assert.deepEqual(foreign.draft.assetIds,[]);assert.deepEqual(foreign.draft.roleAssetIds,{});assert.equal(foreign.draft.prompt,original.prompt);assert.equal(foreign.removedAssets,3);assert.equal(foreign.removedRoles,1);
 const archived=validateAgentComposerDraft(original,[asset(1),asset(2,{archived:true}),asset(3)],[role(9,[id(1),id(2)])]);assert.deepEqual(archived.draft.assetIds,[id(1),id(3)]);assert.deepEqual(archived.draft.roleAssetIds,{});
 for(const roles of [[role(9,[id(1),id(3)])],[role(9,[id(1),id(2)],{authorized:false})],[]]){const checked=validateAgentComposerDraft(original,[asset(1),asset(2),asset(3)],roles);assert.equal(checked.removedAssets,0);assert.equal(checked.removedRoles,1);assert.deepEqual(checked.draft.roleAssetIds,{});}
});
test('Agent草稿：数量/类型/UUID受限，缺少角色完整图片时不保留身份绑定',()=>{
 const value=agentComposerDraft({prompt:'x'.repeat(13000),assetIds:[id(1),id(1),'not-an-id',...Array.from({length:60},(_,index)=>id(index+2))],roleAssetIds:{[id(99)]:[id(1),id(80)],'not-a-role':[id(1)]}});
 assert.equal(value.assetIds.length,50);assert.equal(value.prompt.length,12000);assert.deepEqual(value.roleAssetIds,{});
 assert.deepEqual(validateAgentComposerDraft(agentComposerDraft({assetIds:[id(1)]}),[asset(1,{mime:'application/octet-stream'})],[]).draft.assetIds,[]);
});
test('旧版13–50项草稿不按新消息12项上限静默截断，刷新仍完整保留待用户处理',()=>{
 for(const count of [13,30,31,50]){
  const original={prompt:'保留旧草稿',assetIds:Array.from({length:count},(_,index)=>id(index+1))};
  const restored=readAgentComposerDraft(JSON.stringify(original));assert.deepEqual(restored.assetIds,original.assetIds);
  const checked=validateAgentComposerDraft(restored,Array.from({length:count},(_,index)=>asset(index+1)),[]);
  assert.deepEqual(checked.draft.assetIds,original.assetIds);assert.equal(checked.removedAssets,0);
 }
});
test('Agent实际初始化：Home明确交接覆盖旧草稿，普通刷新用owner分区的结构化草稿',async()=>{
 const source=await readFile(new URL('../src/AgentCloudWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('AgentCloudWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),workspace=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='AgentCloudWorkspace');
 const declaration=workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]).find(node=>node.name.getText(ast)==='[initialDraft]');
 const javascript=ts.transpileModule('const '+declaration.getText(ast)+';return initialDraft;',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
 const load=(owner,handoff)=>new Function('useState','workspaceStorageKey','sessionStorage','localStorage','agentComposerDraft','readAgentComposerDraft',javascript)(factory=>[factory()],key=>owner+':'+key,{getItem:key=>handoff?.[key]??null},{getItem:key=>key==='owner-a:agentCloud.draft'?JSON.stringify(initial()):null},agentComposerDraft,readAgentComposerDraft);
 assert.deepEqual(load('owner-a').draft,initial());assert.deepEqual(load('owner-b').draft,agentComposerDraft());
 const home=load('owner-a',{'owner-a:replica.initialPrompt':'首页新想法','owner-a:replica.initialAssets':JSON.stringify([id(3)])});assert.equal(home.draft.prompt,'首页新想法');assert.deepEqual(home.draft.assetIds,[id(3)]);assert.deepEqual(home.draft.roleAssetIds,{});assert.equal(home.storageKey,'owner-a:agentCloud.draft');
});
