import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowDownToLine, ArrowLeft, AudioLines, FileText, Film, Image as ImageIcon, LoaderCircle, PanelRightClose, Pencil, Plus, X } from 'lucide-react';
import type { Asset } from '../shared/types';
import { workspaceFetch } from './workspace-client.mjs';
import { initialAgentPreviewTabs, updateAgentPreviewTabs, type AgentPreviewFile } from './agent-preview-state.mjs';
import SourceVideoPlayer from './SourceVideoPlayer';
import './agent-preview.css';

const textual=(mime:string)=>mime.startsWith('text/')||['application/json','application/xml'].includes(mime.split(';')[0]);
const fileIcon=(mime:string)=>mime.startsWith('image/')?ImageIcon:mime.startsWith('video/')?Film:mime.startsWith('audio/')?AudioLines:FileText;
function downloadText(name:string,text:string){
  const url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'})),link=document.createElement('a');
  link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function TextAsset({file}:{file:Extract<AgentPreviewFile,{kind:'asset'}>}){
  const [text,setText]=useState(''),[error,setError]=useState(''),[loading,setLoading]=useState(true);
  useEffect(()=>{
    const controller=new AbortController();let alive=true;setLoading(true);setText('');setError('');
    void(async()=>{
      let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;
      try{
        const response=await workspaceFetch(file.asset.url,{signal:controller.signal});
        if(!response.ok)throw new Error('该会话文件已不可用或无权访问');
        if(Number(response.headers.get('content-length'))>2*1024*1024)throw new Error('文本超过 2 MB，请下载查看');
        reader=response.body?.getReader();if(!reader)throw new Error('无法读取文本文件');
        const decoder=new TextDecoder();let value='',size=0;
        for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>2*1024*1024)throw new Error('文本超过 2 MB，请下载查看');value+=decoder.decode(part.value,{stream:true});}
        value+=decoder.decode();if(alive)setText(value);
      }catch(reason){if(alive&&!controller.signal.aborted)setError(reason instanceof Error?reason.message:'文本读取失败');}
      finally{void reader?.cancel().catch(()=>{});if(alive)setLoading(false);}
    })();
    return()=>{alive=false;controller.abort();};
  },[file.asset.id,file.asset.url]);
  return loading?<p className="agp-loading" role="status"><LoaderCircle size={16}/>正在读取文件…</p>:error?<p className="agp-error" role="alert">{error}</p>:<pre className="agp-text">{text||'（空文件）'}</pre>;
}
function FilePreview({file,onBack,onEditImage,disabled=false}:{file:AgentPreviewFile;onBack:()=>void;onEditImage?:(asset:Asset)=>void;disabled?:boolean}){
  const [error,setError]=useState('');
  return <div className="agp-file-preview"><div className="agp-file-toolbar"><button type="button" onClick={onBack} aria-label="返回聊天中的文件"><ArrowLeft size={16}/><span>聊天中的文件</span></button><div className="agp-file-actions">{file.kind==='asset'&&file.mime.startsWith('image/')&&onEditImage&&<button type="button" disabled={disabled||!!error} onClick={()=>{if(!disabled&&!error)onEditImage(file.asset);}}><Pencil size={15}/>局部编辑</button>}{file.kind==='text'?<button type="button" onClick={()=>downloadText(file.name,file.text)}><ArrowDownToLine size={15}/>下载</button>:<a href={file.asset.url+'?download=1'} download={file.name}><ArrowDownToLine size={15}/>下载</a>}</div></div><h2 title={file.name}>{file.name}</h2>{error&&<p className="agp-error" role="alert">{error}</p>}{file.kind==='text'?<pre className="agp-text">{file.text}</pre>:file.mime.startsWith('image/')?<img className="agp-image" src={file.asset.url} alt={file.name} onError={()=>setError('图片已不可用，请重新打开当前会话核对。')}/>:file.mime.startsWith('video/')?<SourceVideoPlayer className="agp-video" key={file.id} src={file.asset.url} name={file.name} intrinsic onError={()=>setError('视频无法播放，可下载后核对。')}/>:file.mime.startsWith('audio/')?<audio className="agp-audio" src={file.asset.url} controls preload="metadata" onError={()=>setError('音频无法播放，可下载后核对。')}/>:textual(file.mime)?<TextAsset file={file}/>:<p className="agp-file-description">此文件可下载后查看。</p>}</div>;
}

export default function AgentPreviewPanel({files,onClose,onEditImage,disabled=false}:{files:AgentPreviewFile[];onClose:()=>void;onEditImage?:(asset:Asset)=>void;disabled?:boolean}){
  const instance=useId(),[state,setState]=useState(()=>initialAgentPreviewTabs()),counter=useRef(1),list=useRef<HTMLDivElement>(null);
  const current=state.tabs.find(tab=>tab.id===state.activeId),selected=files.find(file=>file.id===current?.fileId);
  useEffect(()=>{list.current?.querySelector<HTMLButtonElement>('[data-tab="'+state.activeId+'"]')?.scrollIntoView({block:'nearest',inline:'nearest'});},[state.activeId]);
  const title=(id:string|null)=>id?files.find(file=>file.id===id)?.name||'文件不可用':'新标签页';
  const close=(id:string)=>{const next=updateAgentPreviewTabs(state,{type:'close',id});setState(next);if(!next.tabs.length)onClose();};
  const select=(id:string)=>setState(value=>updateAgentPreviewTabs(value,{type:'select',id}));
  const add=()=>{const id='tab-'+(++counter.current);setState(value=>updateAgentPreviewTabs(value,{type:'new',id}));};
  const keys=(event:KeyboardEvent<HTMLDivElement>)=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();const index=state.tabs.findIndex(tab=>tab.id===state.activeId),next=event.key==='Home'?0:event.key==='End'?state.tabs.length-1:(index+(event.key==='ArrowRight'?1:-1)+state.tabs.length)%state.tabs.length,id=state.tabs[next]?.id;
    if(id){select(id);list.current?.querySelector<HTMLButtonElement>('[data-tab="'+id+'"]')?.focus();}
  };
  return <aside className="agp-panel" id="agent-preview-panel" aria-label="预览区域"><header className="agp-header"><div className="agp-tabs" role="tablist" aria-label="预览标签" ref={list} onKeyDown={keys}>{state.tabs.map(tab=><div className={'agp-tab '+(tab.id===state.activeId?'selected':'')} key={tab.id}><button type="button" role="tab" id={instance+'-'+tab.id} aria-selected={tab.id===state.activeId} aria-controls={instance+'-content'} tabIndex={tab.id===state.activeId?0:-1} data-tab={tab.id} onClick={()=>select(tab.id)} title={title(tab.fileId)}>{title(tab.fileId)}</button><button type="button" className="agp-tab-close" aria-label={'关闭'+title(tab.fileId)} onClick={()=>close(tab.id)}><X size={14}/></button></div>)}</div><button type="button" className="agp-new-tab" aria-label="新建标签" onClick={add}><Plus size={16}/></button><button type="button" className="agp-close" aria-label="关闭侧栏" onClick={onClose}><PanelRightClose size={18}/></button></header><div className="agp-content" role="tabpanel" id={instance+'-content'} aria-labelledby={instance+'-'+state.activeId} tabIndex={0}>{selected?<FilePreview key={selected.id} file={selected} onBack={()=>setState(value=>updateAgentPreviewTabs(value,{type:'list'}))} onEditImage={onEditImage} disabled={disabled}/>:<section className="agp-library" aria-label="聊天中的文件"><h2>聊天中的文件</h2><p>{current?.fileId?'此文件已不可用，请从当前会话重新选择。':'你发送和聊天中生成的文件会显示在这里。'}</p><div className="agp-file-grid">{files.map(file=>{const Icon=fileIcon(file.mime);return <button type="button" className="agp-file-card" key={file.id} onClick={()=>setState(value=>updateAgentPreviewTabs(value,{type:'open',fileId:file.id}))}><span className="agp-file-thumbnail">{file.kind==='asset'&&file.mime.startsWith('image/')?<img src={file.asset.url} alt="" loading="lazy"/>:<Icon size={28}/>}</span><strong title={file.name}>{file.name}</strong><small>{file.source==='attachment'?'发送的文件':'生成的文件'}</small></button>;})}</div></section>}</div></aside>;
}
