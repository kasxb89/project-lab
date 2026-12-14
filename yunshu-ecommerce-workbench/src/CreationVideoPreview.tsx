import {useState,type CSSProperties} from 'react';
import type {Asset} from '../shared/types';
import SourceIcon from './SourceIcon';
import SourceVideoPlayer from './SourceVideoPlayer';
import MediaThumbnail from './MediaThumbnail';
import {creationVideoInfo,type PreviewOutput} from './creation-task-preview.mjs';
import './creation-video-preview.css';

export default function CreationVideoPreview({outputs,onTool,disabled=false}:{outputs:PreviewOutput[];onTool:(tool:'editor'|'quality'|'subtitle'|'watermark',asset:Asset)=>void;disabled?:boolean}) {
  const [selected,setSelected]=useState(''),[metadata,setMetadata]=useState<{assetId:string;width:number;height:number;duration:number}>();
  const asset=outputs.find(output=>output.id===selected)||outputs.find(output=>output.outputRole==='final')||outputs.find(output=>output.outputRole!=='segment')||outputs[0];
  if(!asset)return null;
  const info=creationVideoInfo(asset,metadata?.assetId===asset.id?metadata:{}),ratio=info.width&&info.height?info.width/info.height:9/16;
  return <div className="creation-video-preview">
    <div className="creation-video-result-actions" role="group" aria-label="视频结果操作">
      {([['editor','视频编辑','video-result-edit'],['quality','画质增强','video-result-quality'],['subtitle','字幕擦除','video-result-subtitle'],['watermark','水印擦除','video-result-watermark']] as const).map(([tool,label,icon])=><button type="button" key={tool} disabled={disabled} onClick={()=>onTool(tool,asset)}><SourceIcon name={icon} size={16}/>{label}</button>)}
      <a href={asset.url+(asset.url.includes('?')?'&':'?')+'download=1'} download={asset.name}><SourceIcon name="agent-download" size={16}/>下载</a>
    </div>
    <div className="creation-video-result-stage" style={{aspectRatio:ratio} as CSSProperties}>
      <SourceVideoPlayer key={asset.id+asset.url} src={asset.url} name={asset.name} onMetadata={value=>setMetadata({assetId:asset.id,...value})}/>
    </div>
    <p className="creation-video-result-info"><span>尺寸 <b>{info.width&&info.height?`${info.width}×${info.height}`:'读取中'}</b></span><i>·</i><span>格式 <b>{info.format}</b></span><i>·</i><span>分辨率 <b>{info.resolution}</b></span><i>·</i><span>比例 <b>{info.ratio}</b></span><i>·</i><span>大小 <b>{info.size}</b></span></p>
    {asset.outputRole==='segment'&&<p className="creation-video-part-note">生成片段 {(asset.segmentIndex||0)+1} · {asset.start}–{asset.end}s，尚未得到完整最终成片。</p>}
    {outputs.length>1&&<div className="creation-video-output-list" role="group" aria-label="选择视频产物">{outputs.map(output=><button type="button" key={output.id} aria-label={'预览 '+(output.outputRole==='segment'?'片段 '+((output.segmentIndex||0)+1):output.name)} aria-pressed={asset.id===output.id} onClick={()=>setSelected(output.id)}><MediaThumbnail asset={output}/><span>{output.outputRole==='final'?'最终成片':output.outputRole==='segment'?'片段 '+((output.segmentIndex||0)+1):output.name}</span></button>)}</div>}
  </div>;
}
