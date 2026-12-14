import {useState} from 'react';
import {ChevronDown,RefreshCw} from 'lucide-react';
import SourceVideoPlayer from './SourceVideoPlayer';
import {creationContentAssetUrl,creationContentText,type CreationContentMode,type CreationContentTemplate,type CreationContentPreset} from './creation-content.mjs';
import type {CreationContentState} from './useCreationContent';
import './creation-content.css';

type Kind='image'|'video';
type Props={state:CreationContentState;kind?:Kind;disabled?:boolean;onTemplate:(kind:Kind,template:CreationContentTemplate)=>void;onPreset:(kind:Kind,preset:CreationContentPreset)=>void};
export default function CreationContentBrowser({state,kind,disabled=false,onTemplate,onPreset}:Props){
 return <section className="creation-content-browser" aria-label="后台创作模板"><header><strong>创作模板</strong><button type="button" disabled={state.status==='loading'} onClick={state.reload} aria-label="刷新后台创作内容"><RefreshCw size={13}/>{state.status==='loading'?'读取中…':'刷新'}</button></header>
  {state.status==='loading'&&<p role="status">正在读取后台创作内容…</p>}
  {state.status==='error'&&<div className="creation-content-message" role="status"><p>{state.error}</p><button type="button" onClick={state.reload}>重新读取</button></div>}
  {state.status==='ready'&&state.content&&(kind?[kind] as Kind[]:['video','image'] as Kind[]).map(mode=><ContentMode key={mode} kind={mode} content={state.content![mode]} disabled={disabled} onTemplate={template=>onTemplate(mode,template)} onPreset={preset=>onPreset(mode,preset)}/>)}
 </section>;
}
function ContentMode({kind,content,disabled,onTemplate,onPreset}:{kind:Kind;content:CreationContentMode;disabled:boolean;onTemplate:(template:CreationContentTemplate)=>void;onPreset:(preset:CreationContentPreset)=>void}){
 const [category,setCategory]=useState('');const activeCategory=content.categories.some(item=>item.id===category)?category:'';
 const templates=content.templates.filter(item=>!activeCategory||item.categoryId===activeCategory);
 return <section className="creation-content-mode" aria-label={kind==='image'?'图片创作模板':'视频创作模板'}><h3>{creationContentText(content.title)||(kind==='image'?'图片创作':'视频创作')}</h3>{creationContentText(content.description)&&<p>{creationContentText(content.description)}</p>}
  {content.presets.length>0&&<div className="creation-content-presets" aria-label="提示词预设"><span>添加预设</span>{content.presets.map(item=><button type="button" key={item.id} disabled={disabled} onClick={()=>onPreset(item)}>{creationContentText(item.label)}</button>)}</div>}
  {content.categories.length>0&&<div className="creation-content-categories" role="group" aria-label="模板分类"><button type="button" aria-pressed={!activeCategory} onClick={()=>setCategory('')}>全部</button>{content.categories.map(item=><button key={item.id} type="button" aria-pressed={activeCategory===item.id} onClick={()=>setCategory(item.id)}>{creationContentText(item.label)}</button>)}</div>}
  {templates.length?<div className="creation-content-templates">{templates.map(item=><TemplateCard key={item.id+':'+item.coverAssetId+':'+item.demoVideoAssetId} template={item} disabled={disabled} onSelect={()=>onTemplate(item)}/>)}</div>:<p className="creation-content-empty" role="status">{content.templates.length?'当前分类暂无模板。':`暂未发布${kind==='image'?'图片':'视频'}模板。`}</p>}
 </section>;
}
function TemplateCard({template,disabled,onSelect}:{template:CreationContentTemplate;disabled:boolean;onSelect:()=>void}){
 const [coverFailed,setCoverFailed]=useState(false),[coverVersion,setCoverVersion]=useState(0),[showVideo,setShowVideo]=useState(false),[videoFailed,setVideoFailed]=useState(false);
 const title=creationContentText(template.title),cover=template.coverAssetId?creationContentAssetUrl(template.coverAssetId):undefined;
 return <article className="creation-content-template"><div className="creation-content-cover">{cover&&!coverFailed?<img key={coverVersion} src={cover} alt={title} loading="lazy" onError={()=>setCoverFailed(true)}/>:<div role="status"><span>{coverFailed?'封面加载失败':'暂无封面'}</span>{coverFailed&&<button type="button" onClick={()=>{setCoverVersion(value=>value+1);setCoverFailed(false);}}>重试封面</button>}</div>}</div><h4>{title}</h4><p>{creationContentText(template.description)}</p><div className="creation-content-actions"><button type="button" disabled={disabled} onClick={onSelect}>使用模板</button>{template.demoVideoAssetId&&<button type="button" aria-expanded={showVideo} onClick={()=>{setShowVideo(value=>!value);setVideoFailed(false);}}>预览样片<ChevronDown size={12}/></button>}</div>{showVideo&&template.demoVideoAssetId&&<div className="creation-content-demo"><SourceVideoPlayer src={creationContentAssetUrl(template.demoVideoAssetId)} poster={coverFailed?undefined:cover} name={title+'样片'} onError={()=>setVideoFailed(true)}/>{videoFailed&&<p role="status">样片暂时无法播放，可关闭后重新预览。</p>}</div>}</article>;
}
