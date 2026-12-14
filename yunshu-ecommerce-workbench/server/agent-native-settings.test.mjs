import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {normalizeAgentNativeSettings} from '../shared/agent-native-settings.mjs';
import {applyAgentPreferencesToPlan} from '../shared/agent-preferences.mjs';
import {validateAgentPlan} from './agent-workflow.mjs';
import {createYcapiCatalog} from './ycapi-catalog.mjs';
import {validateYcapiSettings} from '../shared/ycapi-parameters.mjs';

const catalog=createYcapiCatalog({config:{ycapi:{apiKey:'synthetic-native-plan-no-network'}}}),list=catalog.list(),models=[...list.images,...list.videos],image=catalog.get('ycapi-gpt-image-2');
const actualSettings=()=>({modelId:image.id,aspect_ratio:'1:1',resolution:'2K',quality:'high',count:1,mode:'text-to-image',output_format:'png'});
const plan=(settings=actualSettings(),tool='image')=>({summary:'先说明能力，再生成一张耳机电商图',steps:[{id:'explain',title:'说明创作能力',tool:'text',prompt:'简要说明可协助的创作能力',assetIds:[],dependsOn:[],settings:{}},{id:'headphones',title:'生成耳机电商图',tool,prompt:'简洁白色背景的耳机电商主图',assetIds:[],dependsOn:['explain'],settings}]});
const checked=(settings,model=image)=>validateAgentPlan(plan(settings,model.kind),[],[model]).steps[1].settings;

test('actual failed earphone plan accepts only its misplaced native fields, preserves values and reaches the same canonical settings as a correctly nested plan',()=>{
  const source=plan(),saved=structuredClone(source),prepared=applyAgentPreferencesToPlan(source,{},models),direct=validateAgentPlan(source,[],models),fromPreferences=validateAgentPlan(prepared,[],models);
  assert.deepEqual(source,saved,'the stored planner result must remain unchanged');assert.deepEqual(fromPreferences,direct);
  const settings=direct.steps[1].settings;assert.deepEqual(settings.providerParams,{aspect_ratio:'1:1',count:1,mode:'text-to-image',output_format:'png',quality:'high',resolution:'2K'});
  assert.equal(settings.ratio,'1:1');assert.equal(settings.resolution,'2K');assert.equal(settings.imageResolution,'2K');assert.equal(settings.quality,'high');assert.equal(settings.format,'png');assert.equal(settings.count,1);
  for(const key of ['mode','aspect_ratio','output_format'])assert.equal(Object.hasOwn(settings,key),false,key);
  assert.deepEqual(settings,checked({modelId:image.id,providerParams:{mode:'text-to-image',aspect_ratio:'1:1',resolution:'2K',quality:'high',count:1,output_format:'png'}}));
});

test('normalization runs before preference selection, so explicit native values override preferred aliases without an extra model choice',()=>{
  const prefs={image:{modelIds:[image.id],ratio:'9:16',imageResolution:'4K',quality:'medium',format:'jpeg'}},source=plan(),prepared=applyAgentPreferencesToPlan(source,prefs,models),settings=validateAgentPlan(prepared,[],models).steps[1].settings;
  assert.equal(settings.modelId,image.id);assert.equal(settings.ratio,'1:1');assert.equal(settings.resolution,'2K');assert.equal(settings.quality,'high');assert.equal(settings.format,'png');assert.deepEqual(source.steps[1].settings,actualSettings());
});

test('duplicate native enum spelling may canonicalize case, but a different value or mixed scalar type is never silently overwritten',()=>{
  const equivalent=checked({...actualSettings(),mode:'TEXT-TO-IMAGE',output_format:'PNG',providerParams:{mode:'text-to-image',output_format:'png'}});assert.equal(equivalent.providerParams.mode,'text-to-image');assert.equal(equivalent.providerParams.output_format,'png');
  for(const settings of [{...actualSettings(),providerParams:{mode:'image-edit'}},{...actualSettings(),providerParams:{aspect_ratio:'16:9'}},{...actualSettings(),providerParams:{output_format:'jpeg'}},{...actualSettings(),mode:true,providerParams:{mode:'true'}}])assert.throws(()=>checked(settings),{code:'AGENT_PLAN_INVALID'});
  const mj=catalog.get('ycapi-mj_imagine');assert.throws(()=>checked({modelId:mj.id,seed:1,providerParams:{seed:'1'}},mj),{code:'AGENT_PLAN_INVALID'});
});

test('unknown keys, uploads, prompt and provider credentials cannot become native parameters, even if a schema claims an unsafe name',()=>{
  const unsafe=['images','videos','audios','url','prompt','cref','sref','extra','apiKey','authorization','token','secret','base_url','endpoint','lane','lane_id','pinned_lane_id','provider','model_id','reference_urls'];
  for(const key of unsafe){const model={...image,paramSchema:{...image.paramSchema,[key]:{type:'string'}}},settings={modelId:image.id,[key]:'untrusted-value'};assert.throws(()=>normalizeAgentNativeSettings(settings,model),{code:'AGENT_PLAN_INVALID'},key);}
  for(const providerParams of [null,[],123,'raw'])assert.throws(()=>normalizeAgentNativeSettings({...actualSettings(),providerParams},image),{code:'AGENT_PLAN_INVALID'});
  assert.throws(()=>normalizeAgentNativeSettings({modelId:image.id,unsupported:'value'},image),{code:'AGENT_PLAN_INVALID'});
  assert.throws(()=>normalizeAgentNativeSettings({modelId:image.id,attachments:'https://unowned.invalid/file'},image),{code:'AGENT_PLAN_INVALID'});
  assert.throws(()=>normalizeAgentNativeSettings({modelId:image.id,images:['foreign-asset']},image),{code:'AGENT_PLAN_INVALID'});
});

test('scalar normalization does not accept arrays or objects under a flat field; proper nested multi-enum parameters keep the original schema contract',()=>{
  const model={...image,paramSchema:{...image.paramSchema,tags:{type:'multi_enum',enum:['a','b']}}};
  for(const value of [['a'],{value:'a'},'a'])assert.throws(()=>normalizeAgentNativeSettings({modelId:model.id,tags:value},model),{code:'AGENT_PLAN_INVALID'});
  const nested={modelId:model.id,providerParams:{tags:['a']}};assert.deepEqual(normalizeAgentNativeSettings(nested,model),nested);
});

test('schema validation still rejects invalid enum/range/availability and conflicting common aliases after normalization',()=>{
  for(const settings of [{...actualSettings(),mode:'unsupported-mode'},{...actualSettings(),aspect_ratio:'100:1'},{...actualSettings(),output_format:'exe'},{...actualSettings(),ratio:'9:16'},{...actualSettings(),format:'jpeg'}])assert.throws(()=>checked(settings),{code:'AGENT_PLAN_INVALID'});
  const mj=catalog.get('ycapi-mj_imagine');for(const settings of [{modelId:mj.id,seed:-1},{modelId:mj.id,seed:Infinity},{modelId:mj.id,seed:'1'},{modelId:mj.id,mode:'multi-reference',draft:true}])assert.throws(()=>checked(settings,mj),{code:'AGENT_PLAN_INVALID'});
  const valid=checked({modelId:mj.id,seed:4294967295,mode:'text-to-image',tile:false,style:'RAW',version:'6'},mj);assert.equal(valid.providerParams.seed,4294967295);assert.equal(valid.providerParams.style,'raw');assert.equal(valid.providerParams.tile,false);
});

test('only an explicit same-kind YCAPI model can authorize lifting; legacy and implicit selections remain strict',()=>{
  const settings=actualSettings(),legacy={...image,id:'legacy-image',protocol:'openai-images'},legacySettings={...settings,modelId:legacy.id};assert.deepEqual(normalizeAgentNativeSettings(legacySettings,legacy),legacySettings);
  assert.deepEqual(normalizeAgentNativeSettings(settings,{...image,id:'different-model'}),settings);assert.throws(()=>checked(legacySettings,legacy),{code:'AGENT_PLAN_INVALID'});
  assert.throws(()=>validateAgentPlan(plan({...settings,modelId:undefined}),[],models),{code:'AGENT_PLAN_INVALID'});assert.throws(()=>validateAgentPlan(plan(settings,'text'),[],models),{code:'AGENT_PLAN_INVALID'});
  const old={summary:'旧图片参数',steps:[{id:'image',title:'旧模型图片',tool:'image',prompt:'真实提示词',assetIds:[],dependsOn:[],settings:{modelId:legacy.id,ratio:'1:1',imageResolution:'2k'}}]};assert.deepEqual(validateAgentPlan(old,[],[legacy]).steps[0].settings,old.steps[0].settings);
});

test('H3 duration keeps legacy target semantics and the native 15-second segment rule while a misplaced mode is normalized',()=>{
  const model=catalog.get('ycapi-minimax-h3'),settings={modelId:model.id,mode:'text-to-video',duration:240,resolution:'768p',count:1},canonical=checked(settings,model);
  assert.equal(canonical.targetDuration,240);assert.equal(canonical.duration,15);assert.equal(canonical.providerParams.duration,'15');assert.equal(canonical.providerParams.mode,'text-to-video');assert.equal(canonical.resolution,'768p');
  assert.throws(()=>checked({...settings,targetDuration:240,duration:8},model),{code:'AGENT_PLAN_INVALID'});assert.throws(()=>checked({...settings,providerParams:{duration:'14'}},model),{code:'AGENT_PLAN_INVALID'});
});

test('all 62 catalog models and their valid mode defaults keep identical canonical parameters through flat/native and preference/direct boundaries',t=>{
  const common=new Set(['modelId','ratio','resolution','imageResolution','duration','targetDuration','audio','format','quality','language','visualOnly','count','providerParams']);let cases=0;
  assert.equal(models.length,62);
  for(const model of models)for(const mode of [undefined,...(model.paramSchema.mode?.enum||[])]){
    const providerParams=validateYcapiSettings({modelId:model.id,prompt:'受控模型参数检查',providerParams:mode===undefined?{}:{mode}},model,{requireAssets:false}).providerParams;
    const nested={modelId:model.id,providerParams},flat={modelId:model.id,providerParams:{...providerParams}};
    for(const [key,value]of Object.entries(providerParams))if(!common.has(key)&&['string','number','boolean'].includes(typeof value)){flat[key]=value;delete flat.providerParams[key];}
    const expected=checked(nested,model);assert.deepEqual(checked(flat,model),expected,model.id+':'+mode);
    const prepared=applyAgentPreferencesToPlan(plan(flat,model.kind),{},models);assert.deepEqual(validateAgentPlan(prepared,[],models).steps[1].settings,expected,'preference path '+model.id+':'+mode);cases++;
  }
  assert(cases>=62);t.diagnostic(`${models.length} models, ${cases} finite default/mode cases; not all Cartesian parameter combinations`);
});

test('both real planner prompt branches show a valid nested GPT2 example only while that model is in the current catalog',async()=>{
  const source=await readFile(new URL('./agent-workflow.mjs',import.meta.url),'utf8'),ast=ts.createSourceFile('agent-workflow.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS),declaration=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='plannerPrompt');
  const prompt=new Function('plannerModels',declaration.getText(ast)+';return plannerPrompt;')(()=>({models:[],parameters:[]}));
  for(const size of [20,12000]){
    const run={prompt:'测'.repeat(size),assetIds:[]},text=prompt(run,'',[image]);assert.match(text,/providerParams.*不平铺|不平铺.*providerParams/);const example=JSON.parse(text.match(/GPT2图片正确示例：settings=(\{.*?\})，仅选当前目录支持的值。/)[1]);
    assert.deepEqual(example,{modelId:image.id,providerParams:{mode:'text-to-image',aspect_ratio:'1:1',resolution:'2K',quality:'high',count:1,output_format:'png'}});assert.deepEqual(checked(example),checked(actualSettings()));assert.doesNotMatch(prompt(run,'',[]),/GPT2图片正确示例/);
  }
});
