import test from 'node:test';
import assert from 'node:assert/strict';
import { createYcapiCatalog } from './ycapi-catalog.mjs';
import { canvasTaskInput, cloneGraph, normalizeCanvasNode, selectCanvasModel } from '../shared/canvas-workflow.mjs';
import { buildYcapiParams, validateYcapiSettings } from '../shared/ycapi-parameters.mjs';
import { modelParameterFields, modelParameterErrors, updateModelParameter } from '../shared/model-parameter-settings.mjs';

const catalog = createYcapiCatalog({ config: { ycapi: { apiKey: 'offline-fixture-only' } } });
const image = () => ({ id:crypto.randomUUID(),name:'frame.jpg',mime:'image/jpeg',size:1024,width:1024,height:1024 });
const node = (model, assets, settings) => ({id:crypto.randomUUID(),type:model.kind,title:model.name,prompt:'按参考图生成',text:'',assetIds:assets.map(asset=>asset.id),dependencies:[],settings});

test('真实Canvas模型选择→保存打开→taskInput：首帧/首尾帧不重新注入被模型隐藏的比例',()=>{
  for (const id of ['ycapi-minimax-h3','ycapi-seedance-2-5']) for(const mode of ['first-frame','first-last']) {
    const model=catalog.get(id),assets=Array.from({length:mode==='first-last'?2:1},image);
    const selected=selectCanvasModel(node(model,assets,{providerParams:{mode}}),model);
    assert.equal(selected.settings.ratio,undefined);
    const reopened=normalizeCanvasNode(selected),copied=cloneGraph({nodes:[selected]}).nodes[0];
    for(const saved of [reopened,copied]) {
      assert.equal(saved.settings.ratio,undefined);
      const input=canvasTaskInput(saved,[saved],assets,model);
      assert.equal(input.settings.ratio,undefined);
      assert.equal(input.settings.providerParams.aspect_ratio,undefined);
      const params=buildYcapiParams({model,settings:input.settings,prompt:input.prompt,assets,referenceUrls:Object.fromEntries(assets.map((asset,index)=>[asset.id,'https://owned-fixture.invalid/frame-'+index+'.jpg']))});
      assert.equal(params.aspect_ratio,undefined);
      assert.equal(params.images.length,assets.length);
    }
  }
});

test('原生size与resolution并存时canonical节点保留原生字段，不用9:16冲突覆盖',()=>{
  for(const id of ['ycapi-doubao-seedream-5-0-pro','ycapi-qwen-image-3.0','ycapi-gpt-image-2-official','ycapi-wan2.7-image']) {
    const model=catalog.get(id),settings=validateYcapiSettings({modelId:id,providerParams:{mode:'text-to-image'},prompt:'画一个杯子'},model,{requireAssets:false});
    assert.equal(settings.ratio,undefined);
    const source=node(model,[],settings),request=canvasTaskInput(source,[source],[],model);
    assert.deepEqual(request.settings.providerParams,settings.providerParams);
    assert.equal(request.settings.ratio,undefined);
  }
});

test('原生缺省字段留给schema默认；显式无效历史值仍报错，旧适配器默认保持原行为',()=>{
  const model=catalog.get('ycapi-minimax-h3'),asset=image();
  const source=node(model,[asset],{modelId:model.id,providerParams:{mode:'first-frame'}});
  assert.deepEqual(normalizeCanvasNode(source).settings,source.settings);
  assert.doesNotThrow(()=>canvasTaskInput(source,[source],[asset],model));
  assert.throws(()=>canvasTaskInput({...source,settings:{...source.settings,ratio:'9:16'}},[source],[asset],model),/不可用/);
  const legacy=normalizeCanvasNode({...source,settings:{modelId:'legacy-h3'}});
  assert.equal(legacy.settings.ratio,'9:16');assert.equal(legacy.settings.resolution,'480p');assert.equal(legacy.settings.duration,5);assert.equal(legacy.settings.audio,true);
});

test('真实默认抽帧mode→YCAPI H3→文生模式→240秒：设置、pressed值与Canvas请求始终一致',()=>{
  const model=catalog.get('ycapi-minimax-h3');
  const legacy={id:crypto.randomUUID(),type:'video',title:'合成节点',prompt:'合成长片检查',text:'',assetIds:[],dependencies:[],settings:{modelId:'minimax-h3',mode:'per-second',resolution:'480p',ratio:'9:16',duration:5,audio:true}};
  const chosen=selectCanvasModel(legacy,model);
  assert.equal(chosen.settings.mode,undefined);assert.equal(chosen.settings.providerParams.mode,'first-frame');
  assert.equal(modelParameterFields(model,chosen.settings).find(field=>field.key==='mode').value,'first-frame');
  let settings=updateModelParameter(chosen.settings,model,'mode','text-to-video');
  assert.equal(settings.mode,undefined);assert.equal(modelParameterFields(model,settings).find(field=>field.key==='mode').value,'text-to-video');
  settings={...settings,targetDuration:240,duration:15,providerParams:{...settings.providerParams,duration:'15'}};
  const draft={...chosen,settings};assert.deepEqual(modelParameterErrors(model,settings),[]);
  const request=canvasTaskInput(draft,[draft],[],model);
  assert.equal(request.settings.targetDuration,240);assert.equal(request.settings.duration,15);assert.equal(request.settings.mode,'text-to-video');assert.equal(request.settings.providerParams.mode,'text-to-video');
  const params=buildYcapiParams({model,settings:request.settings,prompt:request.prompt});assert.equal(params.mode,'text-to-video');assert.equal(params.duration,'15');
  assert.equal(legacy.settings.mode,'per-second');assert.equal(chosen.settings.providerParams.mode,'first-frame');
});

test('mode edits keep compatible selected materials, resolution/count and explicit conflicting raw requests remain rejected',()=>{
  const model=catalog.get('ycapi-minimax-h3'),assets=[image()];
  const original=node(model,assets,{modelId:'minimax-h3',mode:'per-second',resolution:'2k',duration:8,providerParams:{mode:'first-frame',resolution:'2k',duration:'8',count:1}});
  const selected=selectCanvasModel(original,model),edited={...selected,settings:updateModelParameter(selected.settings,model,'mode','reference')};
  const request=canvasTaskInput(edited,[edited],assets,model);
  assert.deepEqual(request.assetIds,original.assetIds);assert.equal(request.settings.resolution,'2k');assert.equal(request.settings.count,1);assert.equal(request.settings.duration,8);assert.equal(request.settings.providerParams.mode,'reference');
  const conflicting={...edited,settings:{...edited.settings,mode:'first-frame'}};
  assert(modelParameterErrors(model,conflicting.settings).some(error=>error.includes('冲突')));
  assert.throws(()=>canvasTaskInput(conflicting,[conflicting],assets,model),/mode 与 providerParams.mode 冲突/);
});
