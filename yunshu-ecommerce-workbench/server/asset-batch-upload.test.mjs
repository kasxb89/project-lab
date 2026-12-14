import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { uploadAssetBatch, batchUploadFailureMessage } from '../src/asset-batch-upload.mjs';

test('批量上传：中间失败仍继续后续文件，成功项和失败文件分别保留',async()=>{
 const attempted=[],result=await uploadAssetBatch([{name:'first.png'},{name:'broken.png'},{name:'last.png'}],async file=>{attempted.push(file.name);if(file.name==='broken.png')throw new Error('图片文件不完整');return {id:file.name};});
 assert.deepEqual(attempted,['first.png','broken.png','last.png']);assert.deepEqual(result.saved.map(asset=>asset.id),['first.png','last.png']);assert.equal(result.failures.length,1);assert.match(batchUploadFailureMessage(result.failures),/broken.png：图片文件不完整/);
});
test('批量上传：文件已保存但移入库失败不伪称上传失败，不丢失已保存结果',async()=>{
 const result=await uploadAssetBatch([{name:'saved.png'}],async()=>({id:'saved'}),async()=>{throw new Error('库已归档');});
 assert.equal(result.saved.length,1);assert.equal(result.failures[0].saved,true);assert.match(batchUploadFailureMessage(result.failures),/文件已保存，但移入资产库失败.*库已归档/);
});
const source=await readFile(new URL('../src/AssetsWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('AssetsWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const pickerSource=await readFile(new URL('../src/AssetPicker.tsx',import.meta.url),'utf8'),pickerAst=ts.createSourceFile('AssetPicker.tsx',pickerSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const getUpload=name=>{const parsed=name==='AssetPicker'?pickerAst:ast,workspace=parsed.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);return workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]).find(node=>node.name.getText(parsed)==='upload');};
const compile=(declaration,context)=>new Function(...Object.keys(context),ts.transpileModule('const '+declaration.getText(declaration.getSourceFile())+';return upload;',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText)(...Object.values(context));

test('实际资产页上传：部分成功后仍refresh，显示保存数量及失败项',async()=>{
 let pending,notice='',error='',refreshed=0;
 const upload=compile(getUpload('AssetsWorkspace'),{uploadAssetBatch,batchUploadFailureMessage,library:'',uploadLocal:async file=>{if(file.name==='bad.png')throw new Error('文件损坏');return {id:'saved'};},refresh:async()=>refreshed++,setNotice:value=>notice=value,run:(_label,action)=>pending=action().catch(reason=>error=reason.message)});
 upload([{name:'good.png'},{name:'bad.png'}]);await pending;
 assert.equal(refreshed,1);assert.match(notice,/已保存 1 项素材/);assert.match(error,/bad.png：文件损坏/);
});
test('实际素材选择器：部分成功仍向父层发布资产并勾选，重复选择去重',async()=>{
 let uploaded=[],chosen=['saved'],published=[],error='',busy=false;
 const publishNode=pickerAst.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='AssetPicker').body.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='publish');
 const allRef={current:[]},chosenRef={current:['saved']},mounted={current:true},publishVersion={current:0},publishedVersions={current:new Map()},uploadedRef={current:[]},uniqueAssets=items=>[...new Map(items.map(item=>[item.id,item])).values()];
 const context={setUploaded:value=>uploaded=typeof value==='function'?value(uploaded):value,allRef,uniqueAssets,onUploaded:value=>published.push(...value),mounted,publishVersion,publishedVersions,uploadedRef};
 const publish=new Function(...Object.keys(context),ts.transpileModule(publishNode.getText(pickerAst),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return publish;')(...Object.values(context));
 const upload=compile(getUpload('AssetPicker'),{uploadAssetBatch,batchUploadFailureMessage,accept:'all',uploadKind:undefined,tab:'assets',multiple:true,library:'',accepts:()=>true,limit:12,chosen,chosenRef,publish,uploadLocal:async file=>{if(file.name==='bad.png')throw new Error('格式错误');return {id:'saved'};},setBusy:value=>busy=value,setError:value=>error=value,setChosen:value=>chosen=typeof value==='function'?value(chosen):value});
 await upload([{name:'good.png'},{name:'bad.png'}]);assert.equal(uploaded.length,1);assert.equal(published.length,1);assert.deepEqual(chosen,['saved']);assert.match(error,/已保存 1 项素材；1 项失败.*\nbad.png：格式错误/);assert.equal(busy,false);assert.equal(publishedVersions.current.get('saved'),1);assert.deepEqual(uploadedRef.current,uploaded);
});
