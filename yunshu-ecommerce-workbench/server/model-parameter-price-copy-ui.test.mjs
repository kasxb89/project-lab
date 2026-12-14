import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {createYcapiCatalog} from './ycapi-catalog.mjs';
import {modelMaterialRequirements,modelParameterFields,normalizeModelParameterSettings,updateModelParameter} from '../shared/model-parameter-settings.mjs';
import {stagedVideoTargetDurationRange,validStagedVideoTargetDuration,videoDurationHint} from '../shared/video-duration-limits.mjs';
import {MODEL_PRICE_NOTICE,modelParameterDescription,modelParameterOptionLabel} from '../src/model-parameter-copy.mjs';
import {videoMaterialSlots} from '../src/video-material-slots.mjs';

const raw=await readFile(new URL('../shared/ycapi-catalog.json',import.meta.url),'utf8'),catalogSnapshot=JSON.parse(raw),snapshotHash=createHash('sha256').update(raw).digest('hex');
const catalog=createYcapiCatalog({config:{ycapi:{apiKey:'offline-copy-only'}}}),models=[...catalog.list().images,...catalog.list().videos],byId=id=>models.find(model=>model.id==='ycapi-'+id);
const source=await readFile(new URL('../src/ModelParameterSettings.tsx',import.meta.url),'utf8'),exports={};
new Function('React','require','exports',ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React}}).outputText)(React,name=>{
 if(name==='../shared/model-parameter-settings.mjs')return {modelMaterialRequirements,modelParameterFields,updateModelParameter};
 if(name==='../shared/video-duration-limits.mjs')return {stagedVideoTargetDurationRange,validStagedVideoTargetDuration,videoDurationHint};
 if(name==='./model-parameter-copy.mjs')return {modelParameterDescription,modelParameterOptionLabel};
 if(name.endsWith('.css'))return {};
 throw new Error('Unexpected dependency '+name);
},exports);
const Component=exports.default,walk=node=>!React.isValidElement(node)?[]:typeof node.type==='function'?walk(node.type(node.props)):[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const settingsFor=model=>normalizeModelParameterSettings({modelId:model.id,ratio:'1:1',resolution:'1K',imageResolution:'1K',duration:5,audio:true,count:1},model);
const priceClaim=/价格|费用|计费|收费|折扣|便宜|昂贵|成本|单价|倍价|[¥￥]|省钱|最省|略省|更省|省费|超值|同价|性价比|半价|扣费|消耗|一口价|计价|贵|价越高|price|pricing|cost|discount|expensive|cheaper|billing/i;
function collect(value,path='',list=[]){
 if(value&&typeof value==='object')for(const[key,item]of Object.entries(value)){const current=path+'.'+key;if(typeof item==='string'&&['description','label'].includes(key))list.push({path:current,key,text:item});else collect(item,current,list);}
 return list;
}
const copy=catalogSnapshot.models.flatMap(model=>collect(model.param_schema||model.paramSchema).map(item=>({...item,modelId:model.id}))),affected=copy.filter(item=>priceClaim.test(item.text));

test('62 schema全部134处静态价格文案由展示层精确处理，功能描述不被通用正则删除',()=>{
 assert.equal(models.length,62);assert.equal(affected.length,134);
 for(const item of affected){
  const displayed=item.key==='label'?modelParameterOptionLabel(item.text):modelParameterDescription(item.text);
  assert.notEqual(displayed,item.text,item.modelId+item.path);
  if(item.key==='description')assert(displayed.includes(MODEL_PRICE_NOTICE),item.modelId+item.path);
  const remaining=displayed.replaceAll(MODEL_PRICE_NOTICE,'');assert.doesNotMatch(remaining,priceClaim,item.modelId+item.path);
 }
 for(const item of copy.filter(item=>!priceClaim.test(item.text)))assert.equal(item.key==='label'?modelParameterOptionLabel(item.text):modelParameterDescription(item.text),item.text,item.modelId+item.path);
 assert.equal(modelParameterDescription('未知说明：输入 2~15 秒，最多 3 个；尺寸放大 2 倍，≤30 秒。'),'未知说明：输入 2~15 秒，最多 3 个；尺寸放大 2 倍，≤30 秒。','未知约束原样保留');
});

test('实际Seedream表单保留1K/2K尺寸和2048像素提示；点击2K只传模型原生值，不展示翻倍价格',()=>{
 const model=byId('doubao-seedream-5-0-pro'),before=structuredClone(model);let settings=settingsFor(model);
 const render=()=>Component({model,settings,setSettings:update=>settings=update(settings),showTitle:false});
 const markup=renderToStaticMarkup(render());assert.match(markup,/1K 标准 \/ 2K 高清/);assert.match(markup,/2048×2048/);assert.match(markup,/费用以当前账号实时核价为准/);assert.doesNotMatch(markup,/价格约|倍价|2 倍/);
 const option=walk(render()).find(node=>node.type==='button'&&node.props['aria-label']==='分辨率 2K 高清');assert(option);option.props.onClick();assert.equal(settings.providerParams.resolution,'2k');assert.equal(settings.resolution,'2k');assert.deepEqual(model,before,'展示与点击不得改写目录');
});

test('实际MJ版本条件、视频模式/合计时长限制和语音输入条件保留，免费/倍率推算不再出现',()=>{
 const mj=byId('mj_imagine'),mjDefaults=settingsFor(mj),mjMarkup=renderToStaticMarkup(Component({model:mj,settings:normalizeModelParameterSettings({...mjDefaults,providerParams:{...mjDefaults.providerParams,version:'8.1'}},mj),setSettings:()=>{},showTitle:false}));
 assert.match(mjMarkup,/仅 v7 \/ v8\.1 支持/);assert.match(mjMarkup,/仅 v8\.1 \/ v8\.2 支持/);assert.doesNotMatch(mjMarkup,/不额外收费|成本更低/);
 const get=(id,key)=>catalogSnapshot.models.find(model=>model.id===id).param_schema[key].description;
 const edit=modelParameterDescription(get('seedance-2-5','mode'));assert.match(edit,/输出时长跟随原视频.*duration 不起作用/);assert.match(edit,/duration 是新增部分/);assert.match(edit,/两者都必须上传参考视频/);assert.match(edit,/首帧\/首尾帧不能混用参考媒体/);assert.doesNotMatch(edit,/1\.5|1\.47|便宜/);
 const wan=modelParameterDescription(get('wan-3-0-special','duration'));assert.match(wan,/参考视频时长 \+ 输出时长 ≤ 30 秒/);assert.doesNotMatch(wan,/固定.*价|不影响价格/);
 const avatar=modelParameterDescription(get('kling-avatar','audios'));for(const text of ['mp3/wav/m4a/aac','≤5MB','2~300 秒','视频时长等于语音时长'])assert(avatar.includes(text),text);
});

test('所有实际原生表单默认和每种模式均使用安全文案，表单属性、原生值与约束保持不变',()=>{
 let count=0;
 for(const model of models){
  const defaults=settingsFor(model),modes=model.paramSchema?.mode?.enum||[undefined];
  for(const mode of modes){
   const settings=mode===undefined?defaults:normalizeModelParameterSettings({...defaults,providerParams:{...defaults.providerParams,mode}},model),original=structuredClone(settings),descriptor=structuredClone(model);
   const tree=Component({model,settings,setSettings:()=>assert.fail('Rendering must not write settings'),showTitle:false}),nodes=walk(tree);
   for(const node of nodes){
    if(typeof node.props.title==='string')assert.doesNotMatch(node.props.title.replaceAll(MODEL_PRICE_NOTICE,''),priceClaim,model.id+': title');
    if(node.type==='small'&&typeof node.props.children==='string')assert.doesNotMatch(node.props.children.replaceAll(MODEL_PRICE_NOTICE,''),priceClaim,model.id+': small');
   }
   assert.deepEqual(settings,original);assert.deepEqual(model,descriptor);count++;
  }
 }
 assert(count>=62);
});

test('H3工具素材卡tooltip也去掉静态计费推算，保留数量、格式、时长和1536px上限',async()=>{
 const model=byId('minimax-h3'),settings=normalizeModelParameterSettings({...settingsFor(model),providerParams:{mode:'reference'}},model),slots=videoMaterialSlots([],{},undefined,{model,settings}),video=slots.find(slot=>slot.type==='video');
 assert(video);assert.equal(video.limit,3);for(const text of ['2~15s','≤15s','≤1536px','MP4/MOV','不能与首/尾帧混用',MODEL_PRICE_NOTICE])assert(video.description.includes(text),text);assert.doesNotMatch(video.description,/按秒计费|预估价已包含/);
 assert.equal(createHash('sha256').update(await readFile(new URL('../shared/ycapi-catalog.json',import.meta.url))).digest('hex'),snapshotHash,'源目录快照完全不变');
});
