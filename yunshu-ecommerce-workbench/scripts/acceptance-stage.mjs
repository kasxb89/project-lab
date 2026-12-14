import { readFile, writeFile } from 'node:fs/promises';
const base = 'http://127.0.0.1:4174/api';
const phase = process.argv[2];
if (!['confirm','images','videos','compose','status'].includes(phase)) throw Error('需指定 confirm、images、videos、compose 或 status。');
const { projectId } = JSON.parse(await readFile('.data/acceptance-project.json','utf8'));
async function request(path,body,method='POST') {
  const response = await fetch(base+path,{method:body===undefined?'GET':method,headers:body===undefined?{}:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const result = await response.json(); if(!response.ok)throw Error(result.error); return result;
}
let project = await request('/projects/'+projectId);
if (phase === 'confirm') {
  if (Object.keys(project.sceneOutputs||{}).length) throw Error('已有生成结果，不自动改分镜。');
  const previous = project.analysis;
  if (!previous?.scenes?.length) throw Error('真实分析尚未完成。');
  const groups = [previous.scenes[0],previous.scenes[4]];
  const scenes = groups.map((scene,index)=>({...scene,start:index*2,end:index*2+2,sourceStart:index?2.981:0,sourceEnd:index?5.962:2.981,title:index?'产品近景收尾':'产品亮相',description:index?'绿色精华瓶正面近景，瓶身略放大；保留米色标签、浅米色瓶盖和柔和高光。海蓝色摄影棚背景。':'绿色精华瓶居中正面展示，保留米色标签、浅米色瓶盖和平台上的柔和阴影。海蓝色摄影棚背景。',camera:'保持源视频缓慢推近的运动参考，连续平稳，不新增硬切。',replacementPrompt:'背景换成明亮的海蓝色摄影棚，保留绿色瓶身与商品标签 PURE LEAF / BOTANICAL SERUM / 30 ML，仅去掉画面叠加的 SAMPLE、A moment of calm 和底部宣传字幕。不要新增人物或水印。',dialogue:''}));
  project = await request('/projects/'+projectId,{analysis:{...previous,summary:'真实抽帧分析经人工确认后，合并为两个连续的2秒镜头。保留原商品与标签，将米白背景换为海蓝色；仅移除画面叠加字幕和水印。',scenes,notes:[...previous.notes,'为本次有限预算验收，人工将6个抽帧描述合并为2个连续镜头；镜头分组为人工确认，来源与真实模型用量仍保留。']}},'PATCH');
  await writeFile('research/acceptance/confirmed-storyboard.json',JSON.stringify(project.analysis,null,2));
  console.log(JSON.stringify({projectId,scenes:project.analysis.scenes.map(s=>({id:s.id,start:s.start,end:s.end,sourceStart:s.sourceStart,sourceEnd:s.sourceEnd})),phase}));
} else if (phase === 'status') {
  console.log(JSON.stringify({projectId,sceneOutputs:project.sceneOutputs,result:project.result}));
} else {
  const job = await request('/projects/'+projectId+'/generate',{phase});
  console.log(JSON.stringify({projectId,jobId:job.id,phase,status:job.status}));
  await writeFile('.data/acceptance-'+phase+'-job.json',JSON.stringify({projectId,jobId:job.id,phase},null,2));
  for (let i=0;i<600;i++) {
    await new Promise(resolve=>setTimeout(resolve,2000));
    const task = await request('/jobs/'+job.id);
    if(i%15===0)console.log(JSON.stringify({status:task.status,stage:task.stage,progress:task.progress}));
    if(['queued','running'].includes(task.status))continue;
    console.log(JSON.stringify({status:task.status,stage:task.stage,error:task.error}));
    await writeFile('research/acceptance/real-'+phase+'-job.json',JSON.stringify(task,null,2));
    if(task.status!=='succeeded'){process.exitCode=1;break;}
    project=await request('/projects/'+projectId);
    await writeFile('research/acceptance/real-project.json',JSON.stringify(project,null,2));
    console.log(JSON.stringify({sceneOutputs:project.sceneOutputs,result:project.result}));break;
  }
}
