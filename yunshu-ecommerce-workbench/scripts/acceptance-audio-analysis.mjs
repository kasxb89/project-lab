import {readFile,writeFile} from 'node:fs/promises';
const base='http://127.0.0.1:4174/api';
async function call(path,body){const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const data=await r.json();if(!r.ok)throw Error(data.error);return data;}
async function wait(path){for(let i=0;i<180;i++){const task=await call(path);if(!['queued','running'].includes(task.status)){if(task.status!=='succeeded')throw Error(task.error);return task;}await new Promise(resolve=>setTimeout(resolve,2000));}throw Error('任务超时，查询原任务，不自动重提');}
const composition=JSON.parse(await readFile('research/acceptance/real-local-composition.json','utf8'));
const source=composition.outputs[0];
const framing=await call('/creative/jobs',{tool:'frames',assetIds:[source.id],settings:{mode:'per-second',interval:1}});
const frames=await wait('/creative/jobs/'+framing.id);
const project=await call('/projects',{title:'真实验收：有声成片分析（仅分析）',referenceId:source.id,frameIds:frames.outputs.map(x=>x.id),assetIds:[],instruction:'识别这条绿色精华瓶蓝色背景短片的画面和原声对白，不把标签文字当对白。此项目只验收分析，不生成新图片或视频。',settings:{duration:4,resolution:'480p',ratio:'9:16',audio:true}});
const job=await call('/projects/'+project.id+'/analyze',{});
await writeFile('.data/acceptance-audio-analysis-job.json',JSON.stringify({projectId:project.id,jobId:job.id},null,2),{mode:0o600});
console.log(JSON.stringify({projectId:project.id,jobId:job.id}));await wait('/jobs/'+job.id);
const saved=await call('/projects/'+project.id);
await writeFile('research/acceptance/real-audio-analysis.json',JSON.stringify(saved.analysis,null,2));
console.log(JSON.stringify({audioAnalyzed:saved.analysis.audioAnalyzed,audioTranscribed:saved.analysis.audioTranscribed,dialogue:saved.analysis.scenes.map(x=>({text:x.dialogue,status:x.dialogueStatus,start:x.start,end:x.end})),usage:saved.analysis.usage}));
