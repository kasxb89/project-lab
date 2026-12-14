import {nativeEditPreparation,waitForEditPreparation} from './processing-native-edit.mjs';
import {processingInputIssue} from './processing-tool-inputs.mjs';

const staleMessage='所选片段已变更，本次未提交片段处理';

/** Export the selected timeline interval first, so processing and replacement use the same time base. */
export async function prepareEditorProcessingInput({clip,asset,tool,settings,info,audio=true},{generate,fetchTask,prepareVideo,isCurrent,onTask=()=>{},onAsset=()=>{},onPreparation=()=>{},delay}) {
  if(!clip||!asset||clip.id!==asset.id||!asset.mime?.startsWith('video/'))throw new Error('请先选中有效视频轨道');
  if(!['quality','erase'].includes(tool))throw new Error('不支持的片段处理工具');
  const preparation=nativeEditPreparation(clip,audio),duration=(clip.end-clip.start)/clip.speed;
  if(duration>(tool==='erase'?30:300)+.001)throw new Error(tool==='erase'?'擦除支持 30 秒以内的所选片段，请调整入出点或速度。':'增强支持 5 分钟以内的所选片段，请调整入出点或速度。');
  // A long source is valid when the selected interval is short. Pixel limits still apply to the real source frame.
  const issue=tool==='quality'?processingInputIssue(tool,{...asset,duration},settings,info):null;
  if(issue)throw new Error(issue);
  const current=()=>{if(!isCurrent())throw new Error(staleMessage);};
  current();
  const job=await generate({...preparation,prompt:'片段处理输入准备'});
  onTask(job);current();onPreparation(job.id);
  let video=await waitForEditPreparation(job.id,{fetchTask,isCurrent,onTask,delay,staleMessage});
  onAsset(video);current();
  if(tool==='erase'){
    video=await prepareVideo(video.id,{profile:'erase'});
    onAsset(video);current();
  }
  const actualIssue=processingInputIssue(tool,video,settings,info);
  if(actualIssue)throw new Error(actualIssue);
  if(!Number.isFinite(video.duration)||video.duration<=0)throw new Error('所选片段缺少可验证的实际时长，未提交处理');
  return video;
}

export function processedClipReplacement(clip,output){
  if(!clip||!output?.id||!Number.isFinite(output.duration)||output.duration<=0)throw new Error('处理结果缺少真实时长，未替换轨道');
  return {...clip,id:output.id,start:0,end:output.duration,speed:1,volume:1};
}
