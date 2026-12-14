import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, writeFile, lstat, readdir, unlink, rmdir} from 'node:fs/promises';
import {join, basename, resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {prepareCloneReconstruction, cloneGenerationSource, validateCloneAnalysisAssets} from './clone-reconstruction.mjs';
import {cloneReconstructionApplication, cloneReconstructionRequest, restoreCloneAnalysisInputs} from '../src/clone-reconstruction.mjs';
import {validateVideoDirectorPlan} from './video-director-plan.mjs';
import {createCreativeTools} from './creative-tools.mjs';
import {MediaFiles, findFfmpeg} from './providers/media-files.mjs';
import {OwnedMap, withOwner} from './tenant-context.mjs';
import ts from 'typescript';

const video={id:'93000000-0000-4000-8000-000000000001',mime:'video/mp4',kind:'reference',source:'upload',name:'自产合成白杯测试片.mp4',duration:4};
const picture={id:'93000000-0000-4000-8000-000000000002',mime:'image/png',kind:'product',source:'upload',name:'目标商品.png'};
const sourcePlan=()=>({title:'原片节奏重建',summary:'重建已观察到的镜头',subjects:[],scenes:[{start:0,end:4,title:'白杯缓慢移动',description:'只参考已采样画面中的构图与动作',camera:'慢推',prompt:'A plain white ceramic cup moves slowly across a neutral table in soft light.',dialogue:'',assetIds:[video.id]}],audioAssetIds:[],notes:[]});
const draft=()=>({tool:'clone',skill:'分镜复刻',prompt:'保持白杯与镜头节奏',selected:[video.id],roleIds:[],assetRoles:{[video.id]:'reference'},settings:{modelId:'happywan',duration:4,ratio:'16:9',resolution:'480p',audio:false,language:'中文'}});

test('复刻先提交独立director分析，确认后才提交video，视频请求仅使用采样图；修改时恢复原片',()=>{
  const current=draft(), analysis=cloneReconstructionRequest(current);
  assert.equal(analysis.tool,'director');assert.equal(analysis.settings.cloneReconstruction,true);assert.equal(analysis.directorPlan,undefined);assert.equal(analysis.cloneUserPrompt,current.prompt);assert.deepEqual(analysis.assetIds,[video.id]);
  const frameIds=['actual-frame-1','actual-frame-2'], task={id:'analysis-task',assetRoles:current.assetRoles,metadata:{cloneReconstruction:{method:'sampled-frame-script',sourceVideoId:video.id,generationAssetIds:frameIds,samples:frameIds.map(assetId=>({assetId})),userPrompt:current.prompt}}};
  const applied=cloneReconstructionApplication(task), ready={...current,...applied,directorPlan:{scenes:[]},directorTaskId:task.id,settings:{...current.settings,cloneReconstruction:true}}, generation=cloneReconstructionRequest(ready);
  assert.equal(generation.tool,'video');assert.equal(generation.cloneAnalysisTaskId,task.id);assert.equal(generation.settings.cloneReconstruction,undefined);assert.deepEqual(generation.assetIds,frameIds);assert(!generation.assetIds.includes(video.id));assert.equal(applied.prompt,current.prompt);
  const reopened=cloneReconstructionRequest({...ready,director:true});assert.equal(reopened.tool,'director');assert.deepEqual(reopened.assetIds,[video.id]);assert.equal(reopened.directorPlan,undefined);assert.equal(reopened.cloneAnalysisTaskId,undefined);
  const edited=restoreCloneAnalysisInputs({...ready,directorPlan:undefined,directorTaskId:undefined});assert.deepEqual(edited.selected,[video.id]);assert.equal(edited.cloneFrameIds,undefined);assert.equal(cloneReconstructionRequest(edited).tool,'director');assert.deepEqual(current,draft());
});

test('实际UI处理函数要求分析与生成各自确认当前报价，未确认不创建任务',async()=>{
  const source=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8'), ast=ts.createSourceFile('CreationWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX), component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='CreationWorkspace'), declaration=component.body.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='runCreditAction'), code=ts.transpileModule(declaration.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
  for(const request of [cloneReconstructionRequest(draft()),{...cloneReconstructionRequest(draft()),tool:'video',settings:{...draft().settings}}]) {
    const form={current:draft()}, reviews=[], sent=[], quote={enabled:true,chargeable:true,credits:100,sufficientBalance:true,fingerprint:request.tool+'-current-price',requiresConfirmation:true}, context={creditSubmitting:{current:false},setBusy:()=>{},setError:value=>{assert.equal(value,'');},epoch:{current:0},form,mounted:{current:true},flush:async()=>{},accountApi:{quote:async()=>quote},validCreativeQuote:()=>true,creativeQuoteNeedsConfirmation:(current,accepted)=>accepted?.fingerprint!==current.fingerprint,creditReview:undefined,creditTrigger:{current:null},document:{activeElement:null},setQuoteClock:()=>{},setCreditReview:review=>reviews.push(review),workspaceApi:{async generate(body){sent.push(body);return{id:'new-'+request.tool,tool:request.tool,settings:{duration:4}};}},setTasks:()=>{},setSelectedTask:()=>{},update:change=>{form.current=change(form.current);},setPreviewTab:()=>{},setQuoted:()=>{},setQuoteReload:()=>{}};
    const invoke=new Function(...Object.keys(context),code+';return runCreditAction;')(...Object.values(context));await invoke({kind:'generate',request});assert.equal(sent.length,0);assert.equal(reviews.length,1);assert.deepEqual(reviews[0].action.request,request);await invoke(reviews[0].action,reviews[0].quote,false,reviews[0].scope);assert.equal(sent.length,1);assert.equal(sent[0].quoteFingerprint,quote.fingerprint);
  }
});

test('只保存已实际观察的采样时刻，本地重建不改台词和时间线，恢复复用同一素材',async()=>{
  const task={id:'analysis-task',settings:{duration:4}}, director=validateVideoDirectorPlan(sourcePlan(),{assets:[video],duration:4}), saved=new Map(), calls=[], samples=[{assetId:video.id,duration:4,timestamps:[.5,1.5,2.5,3.5]}];
  const options={task,director,assets:[video],samples,media:{async frameAt(source,time){assert.equal(source,video);calls.push(time);return{bytes:Buffer.from('actual decoded frame')}}},findFrame:step=>saved.get(step),saveFrame:async(output,origin)=>{assert(output.bytes.length);const frame={id:`94000000-0000-4000-8000-${String(saved.size+1).padStart(12,'0')}`,mime:'image/png',taskId:task.id,sourceVideoId:origin.sourceVideoId,sourceTime:origin.sourceTime};saved.set(origin.step,frame);return frame;}};
  const first=await prepareCloneReconstruction(options), second=await prepareCloneReconstruction(options);
  assert.deepEqual(calls,samples[0].timestamps);assert.deepEqual(first,second);assert.equal(first.provenance.nativeVideoReference,false);assert.deepEqual(first.director.scenes.map(scene=>[scene.start,scene.end,scene.dialogue,scene.prompt]),director.scenes.map(scene=>[scene.start,scene.end,scene.dialogue,scene.prompt]));assert.deepEqual(first.director.scenes[0].assetIds,first.frames.map(frame=>frame.id));assert.match(first.director.notes.join(' '),/不保证逐帧/);assert.deepEqual(director,validateVideoDirectorPlan(sourcePlan(),{assets:[video],duration:4}));
  for(const times of [[],[NaN],[4],[.5,.5],[1,.5]])await assert.rejects(prepareCloneReconstruction({...options,samples:[{...samples[0],timestamps:times}]}),/真实视频采样时间/);
  const corrupt=new Map(saved);corrupt.values().next().value.sourceTime=100;await assert.rejects(prepareCloneReconstruction({...options,findFrame:step=>corrupt.get(step)}),/来源不一致/);
  for(const inputs of [[],[picture],[video,{...video,id:'other'}],[video,{...picture,mime:'audio/wav'}],[{...video,duration:1}]])assert.throws(()=>validateCloneAnalysisAssets(inputs));
});

test('真实返回中的视频主体只映射为该分析实际观察的采样图，保留描述约束，公共schema和未知/重复引用仍严格',async()=>{
  const raw=sourcePlan(), description='无图案纯白圆柱形陶瓷马克杯，杯口平整、杯壁有柔和高光，圆形把手位于右侧，整体外观保持稳定。';
  raw.subjects=[{id:'white-mug',title:'白色马克杯',description,assetIds:[video.id]}];raw.scenes[0].subjectIds=['white-mug'];raw.constraints='保持杯子无图案、右侧圆形把手与原稿时间线。';
  assert.throws(()=>validateVideoDirectorPlan(raw,{assets:[video],duration:4}),/稳定主体参考图/);
  const before=structuredClone(raw), saved=new Map(), options={task:{id:'paid-analysis',settings:{duration:4}},director:raw,assets:[video],samples:[{assetId:video.id,duration:4,timestamps:[.5,1.5,2.5,3.5]}],media:{async frameAt(){return{bytes:Buffer.from('locally decoded frame')}}},findFrame:step=>saved.get(step),saveFrame:async(_output,origin)=>{const frame={id:`95000000-0000-4000-8000-${String(saved.size+1).padStart(12,'0')}`,taskId:'paid-analysis',mime:'image/png',sourceVideoId:origin.sourceVideoId,sourceTime:origin.sourceTime};saved.set(origin.step,frame);return frame;}};
  const result=await prepareCloneReconstruction(options);assert.equal(result.director.subjects[0].description,description);assert.equal(result.director.constraints,raw.constraints);assert.deepEqual(result.director.subjects[0].assetIds,result.frames.map(frame=>frame.id));assert.deepEqual(result.director.scenes[0].subjectIds,['white-mug']);assert.deepEqual(result.provenance.subjectFrameBindings,[{subjectId:'white-mug',sourceVideoId:video.id,assetIds:result.frames.map(frame=>frame.id)}]);assert.deepEqual(raw,before);
  assert.deepEqual(validateVideoDirectorPlan(result.director,{assets:result.frames,duration:4}),result.director);
  for(const change of [plan=>plan.subjects[0].assetIds.push('unselected-source'),plan=>plan.subjects[0].assetIds.push(video.id),plan=>plan.scenes[0].assetIds.push(video.id),plan=>plan.scenes[0].assetIds.push('unselected-scene'),plan=>{plan.scenes[0].end=3;},plan=>{plan.notes='not-an-array';}]){const broken=structuredClone(raw);change(broken);await assert.rejects(prepareCloneReconstruction({...options,director:broken}),{code:'INVALID_VIDEO_DIRECTOR_PLAN'});}
});

test('生成必须绑定同一用户成功分析的图片集合和时长，拒绝伪造或跨用户分析ID',()=>{
  const reconstruction={method:'sampled-frame-script',sourceVideoId:video.id,generationAssetIds:[picture.id]}, map=new Map(), assets=new Map();
  const store={creativeJobs:new OwnedMap(map),assets:new OwnedMap(assets)}, model={protocol:'happywan-videos'}, input={tool:'video',directorPlan:{},cloneAnalysisTaskId:'source'};
  withOwner('owner-a',()=>{store.assets.set(video.id,{...video});store.creativeJobs.set('source',{id:'source',tool:'director',status:'succeeded',settings:{duration:4,cloneReconstruction:true},metadata:{cloneReconstruction:reconstruction}});const options={store,model,assetIds:[picture.id],duration:4};assert.deepEqual(cloneGenerationSource(input,options),reconstruction);for(const changed of [{duration:5},{assetIds:[video.id]},{model:{protocol:'unsupported'}}])assert.throws(()=>cloneGenerationSource(input,{...options,...changed}));});
  withOwner('owner-b',()=>assert.throws(()=>cloneGenerationSource(input,{store,model,assetIds:[picture.id],duration:4})));
});

// The opt-in scope is this task's registered scratch, never the user's project,
// an existing profile, or a SQLite fixture. The receipt retains only identities.
async function temporaryScope(t) {
  const root=resolve(process.env.CODEX_TASK_SCRATCH), dir=await mkdtemp(join(root,'clone-reconstruction-test-')), baseline=await lstat(dir), receipt=join(root,basename(dir)+'.json'), sourceIds=new Set([video.id]);
  await writeFile(receipt,JSON.stringify({task_id:'ecommerce-full-link-20261210',status:'active',origin:'Fresh synthetic lavfi video and controlled provider transport, no production data',ephemeral_disposable:true,path:dir,dev:baseline.dev,inode:baseline.ino,uid:baseline.uid,ctime:baseline.ctimeMs}));
  t.after(async()=>{
    const identity=await lstat(dir);assert.equal(identity.dev,baseline.dev);assert.equal(identity.ino,baseline.ino);assert.equal(identity.uid,baseline.uid);assert(!identity.isSymbolicLink());const leaves=[];
    for(const name of ['assets','outputs']){const path=join(dir,name), stat=await lstat(path).catch(error=>error.code==='ENOENT'?undefined:Promise.reject(error));if(!stat)continue;assert(stat.isDirectory()&&!stat.isSymbolicLink());for(const entry of await readdir(path,{withFileTypes:true})){assert(entry.isFile()&&!entry.isSymbolicLink());assert(name==='assets'?sourceIds.has(entry.name):/^[a-f0-9-]{36}\.(?:mp4|png|vision\.jpg|vision-source)$/.test(entry.name));const leaf=join(path,entry.name), info=await lstat(leaf), bytes=await readFile(leaf);leaves.push({path:leaf,dev:info.dev,inode:info.ino,uid:info.uid,size:info.size,mtime:info.mtimeMs,sha256:createHash('sha256').update(bytes).digest('hex')});}}
    await writeFile(receipt,JSON.stringify({task_id:'ecommerce-full-link-20261210',status:'cleaning',origin:'Synthetic FFmpeg clone test',ephemeral_disposable:true,path:dir,dev:baseline.dev,inode:baseline.ino,uid:baseline.uid,leaves}));
    for(const leaf of leaves){const now=await lstat(leaf.path);assert.equal(now.dev,leaf.dev);assert.equal(now.ino,leaf.inode);assert.equal(now.uid,leaf.uid);assert.equal(now.size,leaf.size);assert(!now.isSymbolicLink());await unlink(leaf.path);}
    for(const name of ['assets','outputs'])await rmdir(join(dir,name)).catch(error=>{if(error.code!=='ENOENT')throw error;});await rmdir(dir);await writeFile(receipt,JSON.stringify({task_id:'ecommerce-full-link-20261210',status:'closed',origin:'Synthetic FFmpeg clone test; all exact generated media removed',path:dir,removedBytes:leaves.reduce((sum,leaf)=>sum+leaf.size,0),sha256:createHash('sha256').update(JSON.stringify(leaves)).digest('hex')}));
  });
  return{dir,sourceIds};
}

test('真实FFmpeg视频→分析采样→持久图片→独立HappyWan请求；检查点恢复零新增文字请求', {skip:!process.env.CODEX_TASK_SCRATCH}, async t=>{
  const {dir,sourceIds}=await temporaryScope(t), ffmpeg=await findFfmpeg(), run=promisify(execFile);await mkdir(join(dir,'assets'));
  await run(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-f','lavfi','-i','color=black:size=320x180:rate=24:duration=4','-vf','drawbox=x=100+10*t:y=65:w=60:h=50:color=white:t=fill','-an','-c:v','libx264','-pix_fmt','yuv420p','-f','mp4',join(dir,'assets',video.id)]);
  const store={assets:new Map([[video.id,{...video}]]),records:new Map(),creativeJobs:new Map(),async persist(){for(const asset of this.assets.values())sourceIds.add(asset.id);}},media=new MediaFiles({dataDir:dir,ffmpegPath:ffmpeg}), calls={text:0,video:0}, bodies=[], raw=sourcePlan();
  raw.subjects=[{id:'white-mug',title:'白色马克杯',description:'无图案纯白圆柱形陶瓷马克杯，圆形把手位于右侧，整体外观保持稳定。',assetIds:[video.id]}];raw.scenes[0].subjectIds=['white-mug'];raw.constraints='保持杯子原有外观与镜头安排。';
  assert.throws(()=>validateVideoDirectorPlan(raw,{assets:[video],duration:4}),/稳定主体参考图/);
  let interruptExtraction=true;const realFrameAt=media.frameAt.bind(media);media.frameAt=async(...args)=>{if(interruptExtraction){interruptExtraction=false;throw new Error('Controlled local interruption after paid-text checkpoint, before any extracted output');}return realFrameAt(...args);};
  const config={ffmpegPath:ffmpeg,textBaseUrl:'https://text.fixture.invalid/v1',textKey:'synthetic-clone-text-key',textModel:'verified-text-model',analysisProvider:'openai-compatible',analysisBaseUrl:'https://text.fixture.invalid/v1',analysisKey:'synthetic-clone-text-key',analysisModel:'verified-text-model',modelRoutes:{happywan:{protocol:'happywan-videos',model:'happywan',baseUrl:'https://happywan.fixture.invalid/api/v1',apiKey:'synthetic-clone-video-key'}}};
  const tools=createCreativeTools({store,provider:{info:()=>({mode:'live'}),media},dataDir:dir,config,fetchImpl:async(address,init)=>{const body=JSON.parse(init.body);bodies.push(body);if(new URL(address).hostname==='happywan.fixture.invalid'){calls.video++;return Response.json({code:'InvalidParameter',message:'Controlled rejection after inspecting native input'},{status:400});}calls.text++;assert(body.messages.some(message=>JSON.stringify(message.content).includes('data:image/jpeg;base64,')));assert.match(body.messages[0].content,/不是原生视频参考/);return Response.json({model:'verified-text-model',usage:{prompt_tokens:200,completion_tokens:150,total_tokens:350},choices:[{finish_reason:'stop',message:{content:JSON.stringify(raw)}}]});}});
  const analysis=tools.validate(cloneReconstructionRequest(draft()));store.creativeJobs.set(analysis.id,analysis);await assert.rejects(tools.execute(analysis),{code:'CLONE_RECONSTRUCTION_FAILED'});assert.equal(calls.text,1);assert.equal(analysis.outputs.length,0);assert.deepEqual(JSON.parse(analysis.checkpoint.results.text.content),raw);const paidCheckpoint=structuredClone(analysis.checkpoint.results.text);analysis.status='failed';assert.equal(tools.recoveryInfo(analysis).requiresNewSubmissions,false);
  const result=await tools.resume(analysis,{allowNewSubmissions:false});Object.assign(analysis,result,{status:'succeeded'});assert.equal(calls.text,1);assert.equal(calls.video,0);assert.deepEqual(analysis.checkpoint.results.text,paidCheckpoint);assert.equal(result.outputs.length,4);assert(result.outputs.every(frame=>frame.source==='extracted'&&frame.mime==='image/png'&&frame.sourceVideoId===video.id));assert.equal(result.metadata.director.subjects[0].description,raw.subjects[0].description);assert.equal(result.metadata.director.constraints,raw.constraints);
  for(const frame of result.outputs){const bytes=await readFile(join(dir,'assets',frame.id));assert.equal(bytes.toString('hex',0,8),'89504e470d0a1a0a');}
  const applied=cloneReconstructionApplication(analysis), request=cloneReconstructionRequest({...draft(),...applied,directorPlan:result.metadata.director,directorTaskId:analysis.id}), render=tools.validate(request);assert.equal(render.tool,'video');assert.deepEqual(render.assetIds,result.outputs.map(frame=>frame.id));assert.equal(render.cloneReconstruction.analysisTaskId,analysis.id);assert.equal(calls.video,0,'Validation/quoting is not approval to send a video request');
  await assert.rejects(tools.execute(render),{code:'MODEL_REQUEST_FAILED'});assert.equal(calls.video,1);assert.equal(calls.text,1);const native=bodies.at(-1);assert.equal(native.model,'happywan');assert.equal(native.input.media.length,4);assert(native.input.media.every(item=>item.type==='reference_image'));assert.match(native.input.prompt,/不保证逐帧/);assert.doesNotMatch(JSON.stringify(native),/video_url/);
  const before=structuredClone(analysis.checkpoint);analysis.status='failed';analysis.metadata={textUsage:result.metadata.textUsage};const recovered=await tools.resume(analysis,{allowNewSubmissions:false});assert.equal(calls.text,1);assert.equal(calls.video,1);assert.deepEqual(recovered.outputs.map(frame=>frame.id),result.outputs.map(frame=>frame.id));assert.deepEqual(analysis.checkpoint,before);assert.deepEqual(recovered.metadata.textUsage,result.metadata.textUsage);
});
