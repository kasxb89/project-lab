import {mkdir,readFile,writeFile,copyFile} from 'node:fs/promises';
import {join} from 'node:path';
const base='http://127.0.0.1:4174';
async function json(path,body,method='POST'){
 const response=await fetch(base+path,{method:body===undefined?'GET':method,headers:body===undefined?{}:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
 const result=await response.json();if(!response.ok)throw Error(result.error);return result;
}
async function wait(path){for(let i=0;i<120;i++){const task=await json(path);if(!['queued','running'].includes(task.status)){if(task.status!=='succeeded')throw Error(task.error);return task;}await new Promise(resolve=>setTimeout(resolve,1000));}throw Error('本地任务等待超时');}
const voiceAssetId = process.env.ACCEPTANCE_VOICE_ID;
if (!voiceAssetId) throw Error('Set ACCEPTANCE_VOICE_ID to a local voice fixture ID');
await mkdir('research/acceptance', {recursive:true, mode:0o700});
const {projectId}=JSON.parse(await readFile('.data/acceptance-project.json','utf8'));
let project=await json('/api/projects/'+projectId);
project=await json('/api/projects/'+projectId,{analysis:{...project.analysis,summary:'真实抽帧分析经人工确认，验收采用一个连续的4秒镜头。保留原商品与标签，将米白背景换为海蓝色；仅移除画面叠加字幕和水印。'}},'PATCH');
let job=await json('/api/projects/'+projectId+'/generate',{phase:'compose'});await wait('/api/jobs/'+job.id);
project=await json('/api/projects/'+projectId);
await writeFile('research/acceptance/real-project.json',JSON.stringify(project,null,2));
await copyFile(join('.data','outputs',project.result.videoUrl.split('/').pop()),'research/acceptance/replica-background-changed.mp4');
const form=new FormData();form.append('kind','reference');form.append('file',new Blob([await readFile('research/acceptance/replica-background-changed.mp4')],{type:'video/mp4'}),'真实验收-蓝色背景.mp4');
const upload=await fetch(base+'/api/assets',{method:'POST',body:form});const source=await upload.json();if(!upload.ok)throw Error(source.error);
job=await json('/api/creative/jobs',{tool:'editor',clips:[{id:source.id,start:0,end:4,volume:0}],settings:{ratio:'9:16',resolution:'480p',fps:30,audio:true,audioTracks:[{id:voiceAssetId,start:0,end:3.6,offset:0,speed:1,volume:1}]}});
const edited=await wait('/api/creative/jobs/'+job.id);
const mixed=await fetch(base+edited.outputs[0].url);if(!mixed.ok)throw Error('无法读取混音结果');
await writeFile('research/acceptance/replica-with-local-voice.mp4',Buffer.from(await mixed.arrayBuffer()));
await writeFile('research/acceptance/real-local-composition.json',JSON.stringify({projectId,coreResult:project.result,sourceAsset:source.id,voiceAsset:voiceAssetId,editorTaskId:job.id,outputs:edited.outputs,paidRequests:0,note:'同一真实 H3 画面经剪辑台合入Qwen官方示例角色新口播，未重新生成画面。'},null,2));
console.log(JSON.stringify({projectId,video:project.result.videoUrl,editorTaskId:job.id,outputs:edited.outputs.map(x=>({id:x.id,url:x.url,duration:x.duration}))}));
