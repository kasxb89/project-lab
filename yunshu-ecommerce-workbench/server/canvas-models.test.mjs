import test from 'node:test';
import assert from 'node:assert/strict';
import { canvasGenerationKind, canvasTaskInput, cloneGraph, initializeCanvasNodeModel, inputSignature, normalizeCanvasNode, selectCanvasModel, validateCanvasGeneration } from '../shared/canvas-workflow.mjs';

const descriptor=(id='seedance-2.5',kind='video',patch={})=>({id,name:id,kind,provider:'test',protocol:'test',configured:true,configurationStatus:'ready',executionMode:'live',capabilitiesSource:'configured',capabilities:{ratios:['16:9','9:16'],resolutions:kind==='video'?['720p','1080p']:['1k','2k'],durations:kind==='video'?[4,8,25,60]:[],maxImages:2,maxVideos:1,maxAudio:1,maxGenerationDuration:15,maxReferenceDuration:15,audioOnly:false},...patch});
const imageModel=descriptor('lc-image-2.5-pro','image'),videoModel=descriptor();
const catalog={images:[imageModel,descriptor('lc-image-2.5-fast','image')],videos:[videoModel,descriptor('seedance-2.0')]};
const node=(patch={})=>({id:'node',title:'节点',type:'video',x:0,y:0,prompt:'展示商品',text:'',assetIds:[],dependencies:[],settings:{ratio:'16:9',resolution:'720p',duration:25,audio:true,modelId:videoModel.id},...patch});
const image=id=>({id,name:id,mime:'image/png',kind:'product'}),video=(id,duration)=>({id,name:id,mime:'video/mp4',kind:'reference',duration}),audio=(id,duration)=>({id,name:id,mime:'audio/wav',kind:'audio',duration});

test('画布模型：打开和复制保留720p与所选模型，不写回旧分辨率列表或修改原图',()=>{
  const source=node(),opened=normalizeCanvasNode(source),copy=cloneGraph({nodes:[source],viewport:{x:3,y:5,zoom:2}});
  assert.equal(opened.settings.resolution,'720p');assert.equal(copy.nodes[0].settings.resolution,'720p');assert.equal(copy.nodes[0].settings.modelId,videoModel.id);assert.equal(source.settings.resolution,'720p');
  const legacy=node({settings:{ratio:'16:9',resolution:'720p',duration:25,audio:false}});assert.equal(normalizeCanvasNode(legacy).settings.resolution,'720p');assert.equal(normalizeCanvasNode(legacy).settings.modelId,undefined);
});

test('画布模型：新建图片与视频选目录首项；旧无ID节点仅打开不会升级模型',()=>{
  const old=node({settings:{ratio:'9:16',resolution:'480p',duration:5,audio:true}});
  assert.equal(initializeCanvasNodeModel(old,catalog).settings.modelId,videoModel.id);
  assert.equal(initializeCanvasNodeModel({...old,type:'image'},catalog).settings.modelId,imageModel.id);
  assert.equal(normalizeCanvasNode(old).settings.modelId,undefined);assert.equal(old.settings.modelId,undefined);
  assert.throws(()=>initializeCanvasNodeModel(old,{images:[],videos:[]}),/没有可选/);
});

test('画布模型：明确切换才按目标能力调整参数，不能把图片模型选进视频节点',()=>{
  const limited=descriptor('limited','video',{capabilities:{...videoModel.capabilities,ratios:['9:16'],resolutions:['720p'],durations:[4,8]}}),source=node({settings:{ratio:'16:9',resolution:'1080p',duration:25,audio:false,modelId:videoModel.id}}),selected=selectCanvasModel(source,limited);
  assert.deepEqual(selected.settings,{ratio:'9:16',resolution:'720p',duration:8,audio:false,modelId:'limited',providerParams:{aspect_ratio:'9:16',resolution:'720p',duration:8}});assert.equal(source.settings.modelId,videoModel.id);assert.equal(source.settings.duration,25);
  assert.throws(()=>selectCanvasModel(source,imageModel),/不能使用/);assert.notEqual(inputSignature(source,[source],[]),inputSignature(selected,[selected],[]));
});

test('画布模型：modelId、720p、目标25秒和音频关闭原样进入请求，不把单次15秒当目标上限',()=>{
  const draft=node({settings:{...node().settings,audio:false}}),request=canvasTaskInput(draft,[draft],[],videoModel);
  assert.equal(request.tool,'video');assert.equal(request.settings.modelId,videoModel.id);assert.equal(request.settings.resolution,'720p');assert.equal(request.settings.duration,25);assert.equal(request.settings.audio,false);
  const legacy=node({settings:{ratio:'16:9',resolution:'720p',duration:25,audio:true}});assert.equal(canvasTaskInput(legacy,[legacy],[],videoModel).settings.modelId,undefined);
});

test('画布模型：不支持的历史参数显示错误，执行时不默默改成其它比例、清晰度或时长',()=>{
  for(const patch of [{ratio:'1:1'},{resolution:'480p'},{duration:5}]){
    const draft=node({settings:{...node().settings,...patch}}),before=structuredClone(draft);assert.throws(()=>canvasTaskInput(draft,[draft],[],videoModel),/不支持/);assert.deepEqual(draft,before);
  }
  assert.throws(()=>validateCanvasGeneration(node(),undefined),/已不存在/);
  assert.throws(()=>validateCanvasGeneration(node(),descriptor('different')),/不一致/);
  assert.throws(()=>validateCanvasGeneration(node(),{...videoModel,executionMode:'unavailable'}),/尚未配置/);
  assert.doesNotThrow(()=>validateCanvasGeneration(node(),{...videoModel,executionMode:'mock',configured:false}));
});

test('画布模型：引用上游所选输出后按实际去重素材计数，而非只检查节点直接上传',()=>{
  const first=image('first'),second=image('second'),source=node({id:'source',outputIds:['first','second'],selectedOutputIds:['second']}),draft=node({dependencies:['source']}),single={...videoModel,capabilities:{...videoModel.capabilities,maxImages:1}};
  assert.deepEqual(canvasTaskInput(draft,[source,draft],[first,second],single).assetIds,['second']);
  assert.deepEqual(canvasTaskInput({...draft,assetIds:['second']},[source,draft],[first,second],single).assetIds,['second']);
  assert.throws(()=>canvasTaskInput({...draft,assetIds:['first']},[source,draft],[first,second],single),/最多支持 1 个图片/);
});

test('画布模型：原生总素材40上限与视频、声音各自时长上限均生效',()=>{
  const model={...videoModel,capabilities:{...videoModel.capabilities,maxImages:30,maxVideos:10,maxAudio:10}};
  assert.throws(()=>validateCanvasGeneration(node(),model,[...Array.from({length:30},(_,i)=>image('i'+i)),...Array.from({length:10},(_,i)=>video('v'+i,1)),audio('a',1)]),/合计不能超过 40/);
  assert.throws(()=>validateCanvasGeneration(node(),model,[video('v1',8),video('v2',8)]),/视频参考总时长/);
  assert.throws(()=>validateCanvasGeneration(node(),model,[image('i'),audio('a1',8),audio('a2',8)]),/声音参考总时长/);
  assert.doesNotThrow(()=>validateCanvasGeneration(node(),model,[video('v',15),audio('a',15)]));
});

test('画布模型：输入声音能力与输出音轨开关独立，纯声音仅在模型明确允许时可用',()=>{
  assert.throws(()=>validateCanvasGeneration(node(),videoModel,[audio('voice',4)]),/不能只使用声音/);
  assert.doesNotThrow(()=>validateCanvasGeneration(node(),{...videoModel,capabilities:{...videoModel.capabilities,audioOnly:true}},[audio('voice',4)]));
  assert.doesNotThrow(()=>validateCanvasGeneration(node(),{...videoModel,capabilities:{...videoModel.capabilities,maxAudio:0}},[]));
  assert.equal(canvasTaskInput(node(),[node()],[],{...videoModel,capabilities:{...videoModel.capabilities,maxAudio:0}}).settings.audio,true);
});

test('画布模型：图片模型ID、2K清晰度与参考用途进入图片任务',()=>{
  const reference=image('product'),draft=node({type:'image',assetIds:[reference.id],assetRoles:{product:'product'},settings:{modelId:imageModel.id,ratio:'16:9',resolution:'2k',duration:5,audio:true,format:'png'}}),request=canvasTaskInput(draft,[draft],[reference],imageModel);
  assert.equal(request.tool,'image');assert.equal(request.settings.modelId,imageModel.id);assert.equal(request.settings.resolution,'2k');assert.deepEqual(request.assetRoles,{product:'product'});
});

test('画布模型：抽帧、拆解、声音处理和配音不套生成限制，也不传残留生成modelId',()=>{
  const source=video('source',20),voice=audio('voice',4),unavailable={...videoModel,executionMode:'unavailable'};
  for(const operation of ['frames','breakdown','extract-audio','action-reference']){
    const draft=node({operation,assetIds:[source.id],settings:{...node().settings,resolution:'original',ratio:'original'}}),request=canvasTaskInput(draft,[draft],[source],unavailable);
    assert.equal(canvasGenerationKind(draft),undefined);assert.equal(request.settings.modelId,undefined);if(operation!=='breakdown')assert.equal(request.settings.resolution,'original');
    assert.equal(initializeCanvasNodeModel(draft,{images:[],videos:[]}).settings.modelId,videoModel.id);
  }
  const convert=node({operation:'voice-convert',assetIds:[source.id,voice.id],settings:{...node().settings,referenceText:'原台词'}});assert.equal(canvasTaskInput(convert,[convert],[source,voice],unavailable).settings.modelId,undefined);
  const speech=node({type:'audio',settings:{...node().settings,roleId:'real-voice-role'}});assert.equal(canvasGenerationKind(speech),undefined);assert.equal(canvasTaskInput(speech,[speech],[],unavailable).settings.modelId,undefined);
});
