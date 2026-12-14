import test from 'node:test';
import assert from 'node:assert/strict';
import { createModelCatalog } from './provider-catalog.mjs';
import { initializeCanvasNodeModel, preferredCatalogModel } from '../shared/canvas-workflow.mjs';

const catalog=(mode='live',configured=true)=>createModelCatalog({provider:{info:()=>({mode,imageProvider:'toapis'})},config:{imageProvider:'toapis',imageKey:configured?'synthetic-image-key':'',imageModel:'gpt-image-2',imageBaseUrl:'https://image.invalid/v1',videoKey:configured?'synthetic-video-key':'',videoModel:'MiniMax-H3',videoBaseUrl:'https://video.invalid/api/minimax'}}).list();
const blank=type=>({type,prompt:'',assetIds:[],dependencies:[],settings:{ratio:'9:16',resolution:type==='image'?'2k':'480p',duration:5,audio:true}});

test('默认模型：真实 ToAPIs/H3 可用时，新空白选择跳过未映射 LC/Seedance，名称与协议保持真实',()=>{
  const models=catalog(),image=preferredCatalogModel(models.images),video=preferredCatalogModel(models.videos);
  assert.equal(image.id,'toapis-image');assert.equal(image.name,'GPT Image 2 · ToAPIs');assert.equal(image.protocol,'toapis-images');
  assert.equal(video.id,'minimax-h3');assert.equal(video.name,'MiniMax H3');assert.equal(video.protocol,'metaso-h3');
  assert.equal(initializeCanvasNodeModel(blank('image'),models).settings.modelId,image.id);
  assert.equal(initializeCanvasNodeModel(blank('video'),models).settings.modelId,video.id);
  assert.equal(models.images[0].id,'lc-image-2.5-pro');assert.equal(models.images[0].executionMode,'unavailable');assert.equal(models.videos[0].id,'seedance-2.5');assert.equal(models.videos[0].executionMode,'unavailable');
});

test('默认模型：明确的旧选择和参数不因更可用的模型而被静默替换，已删除模型也不偷换',()=>{
  const models=catalog(),old={...blank('video'),settings:{modelId:'seedance-2.5',ratio:'1:1',resolution:'720p',duration:25,audio:false}},before=structuredClone(old);
  assert.equal(preferredCatalogModel(models.videos,'seedance-2.5').id,'seedance-2.5');
  assert.equal(preferredCatalogModel(models.videos,'removed-model'),undefined);
  assert.deepEqual(initializeCanvasNodeModel(old,models),old);assert.deepEqual(old,before);
  const unknown={...old,settings:{...old.settings,modelId:'removed-model'}};assert.deepEqual(initializeCanvasNodeModel(unknown,models),unknown);
});

test('默认模型：无 live 时保持原目录 fallback 和演示模式，不发明已接通模型',()=>{
  for(const models of [catalog('mock'),catalog('live',false)]){
    assert.equal(preferredCatalogModel(models.images).id,'lc-image-2.5-pro');assert.equal(preferredCatalogModel(models.videos).id,'seedance-2.5');
    assert.equal(initializeCanvasNodeModel(blank('video'),models).settings.modelId,'seedance-2.5');
  }
  assert.equal(preferredCatalogModel([]),undefined);assert.throws(()=>initializeCanvasNodeModel(blank('image'),{images:[],videos:[]}),/没有可选/);
});

test('默认模型：优先目录中的首个 live，保留调用者明确恢复的历史原生模型',()=>{
  const choices=[{id:'preview',executionMode:'unavailable'},{id:'first-connected',executionMode:'live'},{id:'second-connected',executionMode:'live'}];
  assert.equal(preferredCatalogModel(choices).id,'first-connected');assert.equal(preferredCatalogModel(choices,'second-connected').id,'second-connected');assert.equal(preferredCatalogModel(choices,'preview').id,'preview');
});
