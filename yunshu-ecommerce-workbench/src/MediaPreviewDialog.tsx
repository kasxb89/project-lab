import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Download, Music2, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { Asset } from '../shared/types';
import './media-preview.css';
import SourceVideoPlayer from './SourceVideoPlayer';

type Props={asset:Asset;onClose:()=>void;assets?:Asset[];onAssetChange?:(asset:Asset)=>void};
const ASSET_ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const mediaUrl=(asset:Asset)=>/^[a-f0-9-]{36}$/i.test(asset.id)?`/api/assets/${asset.id}/file`:asset.url;
function galleryMedia(assets:Asset[]) {
 const seen=new Set<string>();
 return assets.filter(item=>{
  if(!item||item.archived||typeof item.id!=='string'||!ASSET_ID.test(item.id)||seen.has(item.id)||typeof item.mime!=='string'||!/^(image|video|audio)\//.test(item.mime)||typeof item.name!=='string'||typeof item.url!=='string'||!item.url)return false;
  seen.add(item.id);return true;
 });
}

export default function MediaPreviewDialog({asset,onClose,assets,onAssetChange}:Props) {
 const [zoom,setZoom]=useState(1),[error,setError]=useState('');
 const gallery=assets!==undefined,items=useMemo(()=>galleryMedia(assets||[]),[assets]);
 const [selection,setSelection]=useState({originId:asset.id,currentId:asset.id});
 const selectedId=selection.originId===asset.id?selection.currentId:asset.id;
 const current=gallery?items.find(item=>item.id===selectedId):asset;
 const selected=current||asset,image=selected.mime.startsWith('image/'),video=selected.mime.startsWith('video/'),url=mediaUrl(selected);
 const mediaKey=selected.id+'\u0000'+url;
 const dialog=useRef<HTMLElement>(null),close=useRef<HTMLButtonElement>(null),thumbnail=useRef<HTMLButtonElement>(null),closeAction=useRef(onClose);closeAction.current=onClose;
 const selectedMedia=useRef(current?mediaKey:'');selectedMedia.current=current?mediaKey:'';
 const reportError=(key:string,message:string)=>{if(selectedMedia.current===key)setError(message);};
 const navigate=(offset:number)=>{
  if(!gallery||!current||items.length<2)return false;
  const index=items.findIndex(item=>item.id===current.id),next=items[(index+offset+items.length)%items.length];
  setSelection({originId:asset.id,currentId:next.id});onAssetChange?.(next);return true;
 };
 const navigation=useRef(navigate);navigation.current=navigate;
 useEffect(()=>{
  selectedMedia.current=current?mediaKey:'';
  const previous=document.activeElement,overflow=document.body.style.overflow;
  document.body.style.overflow='hidden';close.current?.focus();
  const key=(event:KeyboardEvent)=>{
   if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeAction.current();return;}
   if(!event.defaultPrevented&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&['ArrowLeft','ArrowRight'].includes(event.key)&&!(event.target instanceof Element&&event.target.closest('input,textarea,select,[contenteditable="true"],.source-video-player,audio,video'))){
    if(navigation.current(event.key==='ArrowLeft'?-1:1))event.preventDefault();
   }
   if(event.key==='Tab'&&dialog.current){
    const items=[...dialog.current.querySelectorAll<HTMLElement>('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex="0"],audio')].filter(item=>!item.closest('[hidden],[inert]')&&item.getClientRects().length>0&&getComputedStyle(item).visibility!=='hidden'),first=items[0],last=items.at(-1);
    if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
    else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
   }
  };
  document.addEventListener('keydown',key);
  return()=>{selectedMedia.current='';document.body.style.overflow=overflow;document.removeEventListener('keydown',key);if(previous instanceof HTMLElement&&previous.isConnected)previous.focus();};
 },[]);
 useEffect(()=>{setZoom(1);setError('');thumbnail.current?.scrollIntoView?.({block:'nearest',inline:'center'});},[selected.id,url]);
 const invalidGallery=gallery&&!current;
 useEffect(()=>{if(invalidGallery)closeAction.current();},[invalidGallery]);
 if(invalidGallery)return null;
 return createPortal(<div className="mpv-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)onClose();}}>
  <section ref={dialog} className={"mpv-dialog"+(video?' mpv-video':'')+(gallery?' mpv-gallery':'')} role="dialog" aria-modal="true" aria-label={selected.name}>
   <button ref={close} type="button" className="mpv-close" aria-label="关闭预览" onClick={onClose}><X size={24}/></button>
   <div className="mpv-toolbar" hidden={video}>
    {image&&<><button type="button" aria-label="缩小" disabled={zoom<=1} onClick={()=>setZoom(value=>Math.max(1,value-.25))}><ZoomOut size={18}/></button><button type="button" aria-label="放大" disabled={zoom>=4} onClick={()=>setZoom(value=>Math.min(4,value+.25))}><ZoomIn size={18}/></button></>}
    <a aria-label="下载" href={url+'?download=1'} download={selected.name}><Download size={18}/></a>
   </div>
   {error&&<p className="mpv-error" role="alert">{error}</p>}
   <div className="mpv-stage"><div className="mpv-canvas" onMouseDown={event=>{if(event.target===event.currentTarget)onClose();}}>
    {image?<img key={mediaKey} src={url} alt={selected.name} draggable={false} style={{maxWidth:gallery?`calc((100vw - var(--mpv-gallery-x-gap,160px)) * ${zoom})`:`calc((100vw - 64px) * ${zoom})`,maxHeight:gallery?`calc((100dvh - var(--mpv-gallery-y-gap,276px)) * ${zoom})`:`calc((100dvh - 188px) * ${zoom})`}} onError={()=>reportError(mediaKey,'图片无法读取，请关闭后重新核对素材。')}/>
     :video?<SourceVideoPlayer key={mediaKey} src={url} name={selected.name} intrinsic onError={()=>reportError(mediaKey,'视频无法播放，可以下载后查看。')}/>
     :selected.mime.startsWith('audio/')?<audio key={mediaKey} src={url} controls preload="metadata" onError={()=>reportError(mediaKey,'音频无法播放，可以下载后查看。')}/>
     :<p className="mpv-error">此文件请下载后查看。</p>}
   </div></div>
   {gallery&&<>
    {items.length>1&&<><button type="button" className="mpv-gallery-previous" aria-label="上一个文件" onClick={()=>navigate(-1)}><ChevronLeft size={24}/></button><button type="button" className="mpv-gallery-next" aria-label="下一个文件" onClick={()=>navigate(1)}><ChevronRight size={24}/></button></>}
    <div className="mpv-thumbnails" role="group" aria-label="预览文件">{items.map(item=><button key={item.id} ref={item.id===selected.id?thumbnail:undefined} type="button" className={'mpv-thumbnail'+(item.id===selected.id?' selected':'')} aria-label={'预览 '+item.name} aria-pressed={item.id===selected.id} title={item.name} onClick={()=>{setSelection({originId:asset.id,currentId:item.id});onAssetChange?.(item);}}>
     {item.mime.startsWith('image/')?<img src={mediaUrl(item)} alt="" draggable={false}/>
      :item.mime.startsWith('video/')?<video src={mediaUrl(item)} muted playsInline preload="metadata" tabIndex={-1} aria-hidden="true" onLoadedMetadata={event=>{const node=event.currentTarget;if(Number.isFinite(node.duration)&&node.duration>0)node.currentTime=Math.min(.1,node.duration/2);}}/>
      :<Music2 size={24} aria-hidden="true"/>}
    </button>)}</div>
   </>}
  </section>
 </div>,document.body);
}
