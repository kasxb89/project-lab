import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';

const costs = { analysis: 2, image: 4, video: 4 };
const approvedPlans = [
  { authorization: 'user-approved-2026-10-11', budget: 20, limits: { analysis: 2, image: 2, video: 2 } },
  { authorization: 'user-approved-2026-10-11-additional-50', budget: 70, limits: { analysis: 8, image: 14, video: 4 } },
  { authorization: 'user-approved-2026-10-12-deep-clone-additional-20', budget: 90, limits: { analysis: 10, image: 16, video: 6 } },
  { authorization: 'user-approved-2026-10-12-video-input-fix-single-15s', budget: 2, limits: { analysis: 0, image: 0, video: 1 }, costs: { video: 2 }, single15Video: true },
  { authorization: 'user-approved-2026-10-12-director-quality-comparison-25s', budget: 2, limits: { analysis: 0, image: 0, video: 2 }, costs: { video: 1 }, comparison25Video: true },
];
const locks = new Map();
function reject(message) { throw new Error(message); }
function approvedPlan(plan) {
  return approvedPlans.find(item => item.authorization === plan.authorization && item.budget === plan.authorizedBudgetCny);
}
async function readPlan(path) {
  const plan = JSON.parse(await readFile(path, 'utf8'));
  const approved = approvedPlan(plan);
  if (!approved || !Array.isArray(plan.attempts)) reject('本次验收必须使用用户已授权的预算文件。');
  const planCosts = approved.costs || costs;
  if (plan.attempts.some(item => !item || !Object.hasOwn(planCosts,item.kind) || item.reservedCny !== planCosts[item.kind])) reject('验收请求记录无效，不发送收费请求。');
  if (approved.comparison25Video && (plan.attempts.some(item => ![13,12].includes(item.duration)) || new Set(plan.attempts.map(item => item.duration)).size !== plan.attempts.length)) reject('25秒对照验收片段记录无效，不发送收费请求。');
  return plan;
}
function validateSingle15Video(body) {
  const allowed = ['model','duration','resolution','ratio','fast_mode','context_ir_enabled','content'];
  if (Object.keys(body).some(key => !allowed.includes(key)) || body.model !== 'MiniMax-H3' || body.duration !== 15 || body.resolution !== '768P' || body.ratio !== '9:16' || body.fast_mode !== false || body.context_ir_enabled !== false) reject('本次2元验收仅允许一条15秒、768P、9:16的H3标准视频。');
  const content = body.content;
  if (!Array.isArray(content) || content.length !== 7) reject('本次验收必须使用一条文字、五张图片及一条音频参考。');
  const texts = content.filter(item => item?.type === 'text');
  const images = content.filter(item => item?.type === 'image_url');
  const audios = content.filter(item => item?.type === 'audio_url');
  const validReference = (item, type) => item.role === `reference_${type}` && typeof item[`${type}_url`]?.url === 'string' && /^(https?:\/\/|mm_file:\/\/|data:)/.test(item[`${type}_url`].url);
  if (texts.length !== 1 || typeof texts[0].text !== 'string' || !texts[0].text.trim() || images.length !== 5 || audios.length !== 1 || !images.every(item => validReference(item, 'image')) || !audios.every(item => validReference(item, 'audio'))) reject('本次验收仅允许五张reference_image及一条reference_audio，且文字不能为空。');
}
function validateComparison25Video(body) {
  const allowed = ['model','duration','resolution','ratio','fast_mode','context_ir_enabled','content'];
  if (Object.keys(body).some(key => !allowed.includes(key)) || body.model !== 'MiniMax-H3' || ![13,12].includes(body.duration) || body.resolution !== '480p' || body.ratio !== '9:16' || body.fast_mode !== false || body.context_ir_enabled !== false) reject('本次2元对照验收仅允许13秒和12秒各一条480p、9:16的H3标准视频。');
  const content = body.content;
  if (!Array.isArray(content) || content.length !== 8) reject('对照验收必须使用一条文字及七张图片参考。');
  const texts = content.filter(item => item?.type === 'text');
  const images = content.filter(item => item?.type === 'image_url');
  const validImage = item => Object.keys(item).every(key => ['type','role','image_url'].includes(key)) && item.role === 'reference_image' && item.image_url && Object.keys(item.image_url).length === 1 && typeof item.image_url.url === 'string' && /^(https?:\/\/|mm_file:\/\/|data:)/.test(item.image_url.url);
  if (texts.length !== 1 || typeof texts[0].text !== 'string' || !texts[0].text.trim() || Object.keys(texts[0]).some(key => !['type','text'].includes(key)) || images.length !== 7 || !images.every(validImage)) reject('对照验收只允许非空文字和七张reference_image，不允许其他媒体或字段。');
}
/** Private acceptance guard. Reservations remain occupied after uncertain submissions. */
export async function createAcceptanceBudgetFetch({planPath,fetchImpl=fetch}) {
  const path=resolve(planPath);const initialPlan=await readPlan(path);const single15Video=approvedPlan(initialPlan).single15Video === true;const comparison25Video=approvedPlan(initialPlan).comparison25Video === true;const limitedVideo=single15Video||comparison25Video;
  return async (input, options={}) => {
    const url=new URL(input instanceof Request?input.url:String(input));
    const method=String(options.method||(input instanceof Request?input.method:'GET')).toUpperCase();
    const pathname = url.pathname.replace(/\/+$/, '');
    if(limitedVideo && !['GET','HEAD','POST'].includes(method))reject('本次2元验收不允许其他写入请求。');
    let kind;
    if(method==='POST'){
      if(pathname.endsWith('/chat/completions'))kind='analysis';
      else if(/\/images\/(edits|generations)$/.test(pathname))kind='image';
      else if(pathname.endsWith('/v2/video_generation'))kind='video';
    }
    if(limitedVideo && method==='POST') {
      if(url.origin !== 'https://metaso.cn' || !['/api/minimax/v1/files/upload','/api/minimax/v2/video_generation'].includes(pathname) || url.search) reject('本次2元验收仅允许秘塔参考素材上传及已授权视频生成，不发送其他POST请求。');
      if(kind !== 'video') {
        const current = await readPlan(path);
        if(current.authorization !== initialPlan.authorization) reject('本次验收授权已变化，不发送请求。');
      }
    }
    if(!kind)return fetchImpl(input,options);
    if(limitedVideo && kind!=='video')reject('本次2元验收不允许分析或生图。');
    const signal=options.signal||(input instanceof Request?input.signal:undefined);
    signal?.throwIfAborted();
    let raw=options.body;
    if(raw===undefined&&input instanceof Request){
      const copy=input.clone();
      raw=copy.headers.get('content-type')?.includes('multipart/form-data')?await copy.formData():await copy.text();
    }
    let body;
    if(raw instanceof FormData){
      for(const key of ['model','n','quality','size'])if(raw.getAll(key).length!==1)reject('验收图片参数缺失或重复，不发送收费请求。');
      body=Object.fromEntries(raw.entries());
    }else{
      try{body=JSON.parse(raw);}catch{reject('验收请求须为可解析的参数对象。');}
    }
    if(!body||typeof body!=='object'||Array.isArray(body))reject('验收请求须为参数对象。');
    if(kind==='analysis' && (body.model!=='kimi-k2.6'||!Number.isInteger(body.max_tokens)||body.max_tokens<1||body.max_tokens>4096||![undefined,false].includes(body.stream)||![undefined,1].includes(body.n)||body.max_completion_tokens!==undefined))reject('验收分析仅允许Kimi、单候选、1至4096输出token。');
    const dimensions = /^([0-9]+)x([0-9]+)$/.exec(body.size || '');
    const toapisImage = body.resolution === '1k' && ['1:1','9:16','16:9','3:4','4:3','21:9'].includes(body.size) && body.response_format === 'url' && body.quality === undefined;
    const poryfImage = ['low','medium'].includes(body.quality) && dimensions && Number(dimensions[1])>0 && Number(dimensions[2])>0 && Number(dimensions[1])*Number(dimensions[2])<=2048*2048;
    if(kind==='image' && (body.model!=='gpt-image-2'||Number(body.n)!==1||!(poryfImage||toapisImage)))reject('验收图片只能单张、低或中质量；ToAPIs回退限1K。');
    if(kind==='video') {
      if(single15Video)validateSingle15Video(body);
      else if(comparison25Video)validateComparison25Video(body);
      else if(body.model!=='MiniMax-H3'||body.duration!==4||!['480p','768P'].includes(body.resolution)||body.fast_mode!==false||body.context_ir_enabled!==false)reject('验收视频只允许单条4秒H3标准480p或768P。');
    }
    const previous=locks.get(path)||Promise.resolve();
    const operation=previous.catch(()=>{}).then(async()=>{
      const plan=await readPlan(path);const reserved=plan.attempts.reduce((sum,item)=>sum+item.reservedCny,0);
      if((limitedVideo || approvedPlan(plan).single15Video || approvedPlan(plan).comparison25Video) && plan.authorization !== initialPlan.authorization)reject('本次验收授权已变化，不发送收费请求。');
      const approved = approvedPlan(plan);const counts = approved.limits;const reservedCny = (approved.costs || costs)[kind];
      if(reserved+reservedCny>plan.authorizedBudgetCny||plan.attempts.filter(item=>item.kind===kind).length>=counts[kind])reject('验收预算或次数已占用；请查询已有任务，不能自动重发。');
      if(comparison25Video && plan.attempts.some(item => item.duration === body.duration))reject('此对照片段已占用预算；请查询已有任务，不能自动重发。');
      signal?.throwIfAborted();
      plan.attempts.push({kind,reservedCny,createdAt:new Date().toISOString(),...(comparison25Video?{duration:body.duration}:{})});
      const temporary=path+'.'+crypto.randomUUID()+'.tmp';
      try{await writeFile(temporary,JSON.stringify(plan,null,2)+'\n',{mode:0o600,flag:'wx'});await rename(temporary,path);}finally{await unlink(temporary).catch(()=>{});}
    });
    locks.set(path,operation);try{await operation;}finally{if(locks.get(path)===operation)locks.delete(path);}
    return fetchImpl(input,options);
  };
}
