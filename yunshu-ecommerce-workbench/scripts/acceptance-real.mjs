import {mkdir,readFile,writeFile} from 'node:fs/promises';
const base='http://127.0.0.1:4174/api';
async function call(path,body){const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const result=await r.json();if(!r.ok)throw Error(result.error);return result;}
const referenceId = process.env.ACCEPTANCE_REFERENCE_ID;
const frameIds = (process.env.ACCEPTANCE_FRAME_IDS || '').split(',').map(id => id.trim()).filter(Boolean);
const productId = process.env.ACCEPTANCE_PRODUCT_ID;
if (!referenceId || !productId || frameIds.length !== 6 || new Set(frameIds).size !== 6) throw Error('Set ACCEPTANCE_REFERENCE_ID, ACCEPTANCE_PRODUCT_ID and six comma-separated ACCEPTANCE_FRAME_IDS');
const assets = await call('/assets');
if (!assets.some(a => a.id === productId)) throw Error('Product fixture is missing');
await mkdir('research/acceptance', {recursive:true, mode:0o700});
const reference = assets.find(a => a.id === referenceId);
const frames = assets.filter(a => frameIds.includes(a.id));
if(!reference||frames.length!==6)throw Error('演示素材缺失');
const project=await call('/projects',{title:'真实验收：米白背景换海蓝背景',referenceId:reference.id,frameIds:frames.map(a=>a.id),assetIds:[productId],instruction:'保留绿色瓶身与商品标签、镜头动作和节奏，将米白背景替换为海蓝色摄影棚。不要新增人物、字幕或水印。',settings:{duration:4,ratio:'9:16',resolution:'768P',audio:false}});
await writeFile('.data/acceptance-project.json',JSON.stringify({projectId:project.id,createdAt:new Date().toISOString()},null,2),{mode:0o600});
const job=await call('/projects/'+project.id+'/analyze',{});console.log(JSON.stringify({projectId:project.id,jobId:job.id,stage:job.stage,mode:job.mode}));
for(let attempt=0;attempt<150;attempt++){
 await new Promise(resolve=>setTimeout(resolve,2000));const task=await call('/jobs/'+job.id);
 if(!['queued','running'].includes(task.status)){console.log(JSON.stringify({status:task.status,error:task.error,stage:task.stage}));if(task.status!=='succeeded')process.exitCode=1;else{const p=await call('/projects/'+project.id);await writeFile('research/acceptance/real-analysis.json',JSON.stringify(p.analysis,null,2));console.log(JSON.stringify({summary:p.analysis.summary,scenes:p.analysis.scenes.map(({id,start,end,sourceStart,sourceEnd,description,dialogue})=>({id,start,end,sourceStart,sourceEnd,description,dialogue})),usage:p.analysis.usage,audioTranscribed:p.analysis.audioTranscribed}));}break;
 }
}
