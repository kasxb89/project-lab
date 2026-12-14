import type { Asset } from '../../lib/business';
import type { CloneDraft } from '../../lib/clone';
import { materialRole } from '../../lib/creation';
import { newWorkProject,workFrameSource } from '../../lib/workbench';
import type { WorkProject,WorkRuntime } from '../../lib/workbench';

/** Preserve user settings for review; choosing this draft never starts a project or tool. */
export function cloneWorkbenchDraft(draft:CloneDraft,assets:Asset[],info:WorkRuntime):WorkProject {
  if(!info||!['mock','live'].includes(info.mode)||typeof info.configured!=='boolean'||typeof info.imageModel!=='string'||!info.imageModel.trim()||typeof info.videoModel!=='string'||!info.videoModel.trim())throw new Error('无法确认工作台实际模型，请恢复网络后重试');
  if(new Set(draft.assetIds).size!==draft.assetIds.length)throw new Error('复刻素材存在重复，请重新选择');
  const selected=draft.assetIds.map(id=>assets.find(asset=>asset.id===id&&!asset.archived));if(selected.some(asset=>!asset))throw new Error('部分复刻素材已归档或失效，请重新选择');
  const available=selected as Asset[],sources=available.filter(asset=>asset.mime.startsWith('video/'));
  if(sources.length!==1)throw new Error('高级分镜一次只接受1段原视频；请回到复刻素材选择，仅保留你明确选定的那一段');
  const source=sources[0];if(!Number.isFinite(source.duration)||source.duration!<=0)throw new Error('原视频真实时长尚未核验，请先重新上传或核验素材');
  const frames:Asset[]=[],replacements:Asset[]=[];
  for(const asset of available){
    if(asset.id===source.id)continue;
    const role=materialRole(asset,draft.assetRoles);
    if(asset.kind==='frame'&&role==='reference'){
      if(!asset.mime.startsWith('image/')||!Number.isFinite(asset.timestamp)||asset.timestamp!<0||asset.timestamp!>source.duration!+0.05||workFrameSource(asset,source.id)!=='matching')throw new Error('关键帧未能核实来自当前原视频，请移除或重新选择真实抽帧');
      frames.push(asset);
    }else{
      if(!/^(image|audio)\//.test(asset.mime)||!['product','person','background','audio'].includes(asset.kind)&&!(['image','frame'].includes(asset.kind)&&asset.mime.startsWith('image/')&&['product','person','background'].includes(role)))throw new Error('素材“'+asset.name+'”不适用于工作台替换，请明确选择商品、人物、背景或音频用途');
      replacements.push(asset);
    }
  }
  if(replacements.length>18||frames.length>120)throw new Error('工作台最多18项替换素材、120张真实关键帧；请先减少素材后再转入');
  const project=newWorkProject(info);
  return {...project,title:'深度复刻分镜草稿',referenceId:source.id,instruction:draft.prompt,assetIds:replacements.map(asset=>asset.id),frameIds:frames.map(asset=>asset.id),assetRoles:Object.fromEntries(replacements.map(asset=>[asset.id,materialRole(asset,draft.assetRoles)])),roleIds:[...(draft.roleIds||[])],settings:{...project.settings,ratio:draft.ratio,resolution:draft.resolution,duration:draft.duration,audio:draft.audio}};
}
