import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {AudioLines,LoaderCircle} from 'lucide-react';
import type {Asset} from '../shared/types';
import {paintVideoFrame,releaseVideoSource,videoDisplayUrl} from './SourceVideoPlayer';

/** Decode one real frame near the viewport, then release the network/video decoder. */
export default function MediaThumbnail({asset,className='',style}:{asset:Asset;className?:string;style?:CSSProperties}) {
  const host=useRef<HTMLSpanElement>(null),video=useRef<HTMLVideoElement>(null),poster=useRef<HTMLCanvasElement>(null),finished=useRef('');
  const identity=asset.id+'\u0000'+asset.url;
  const [visibleKey,setVisibleKey]=useState<string|null>(null),[readyKey,setReadyKey]=useState<string|null>(null),[failedKey,setFailedKey]=useState<string|null>(null);
  const visible=visibleKey===identity,ready=readyKey===identity,failed=failedKey===identity;
  useEffect(()=>{
    let active=true;finished.current='';setReadyKey(null);setFailedKey(null);
    const node=host.current;if(!node)return;
    if(typeof IntersectionObserver==='undefined'){setVisibleKey(identity);return;}
    const observer=new IntersectionObserver(entries=>{if(active)setVisibleKey(entries.some(entry=>entry.isIntersecting)?identity:null);},{rootMargin:'100px'});
    observer.observe(node);return()=>{active=false;observer.disconnect();};
  },[identity]);
  useEffect(()=>{const node=video.current;return()=>releaseVideoSource(node);},[identity,visible,ready]);
  const capture=(node:HTMLVideoElement)=>{
    if(finished.current===identity||video.current!==node||node.seeking)return;
    if(paintVideoFrame(poster.current,node,320)){finished.current=identity;setReadyKey(identity);releaseVideoSource(node);}
  };
  return <span ref={host} className={'media-thumbnail'+(ready?' ready':'')+(className?' '+className:'')} style={style} role="img" aria-label={(asset.mime.startsWith('video/')?'视频封面：':'预览：')+asset.name}>
    {asset.mime.startsWith('video/')&&<canvas ref={poster} width={1} height={1} hidden={!ready} aria-hidden="true" style={{display:ready?'block':'none'}}/>}
    {failed?<span className="media-thumbnail-error">封面读取失败</span>:visible&&!ready&&asset.mime.startsWith('video/')?<video key={identity} ref={video} src={videoDisplayUrl(asset.url)} muted playsInline preload="metadata" tabIndex={-1} aria-hidden="true" style={{position:'absolute',width:1,height:1,opacity:0,pointerEvents:'none'}} onLoadedMetadata={event=>{const node=event.currentTarget;if(Number.isFinite(node.duration)&&node.duration>0)try{node.currentTime=Math.min(.1,node.duration/2);}catch{/* loadeddata can still provide the first decoded frame. */}}} onLoadedData={event=>capture(event.currentTarget)} onSeeked={event=>capture(event.currentTarget)} onError={()=>{if(finished.current!==identity)setFailedKey(identity);}}/>:(visible||ready)&&asset.mime.startsWith('image/')?<img key={identity} src={asset.url} alt="" loading="lazy" onLoad={()=>setReadyKey(identity)} onError={()=>setFailedKey(identity)}/>:asset.mime.startsWith('audio/')?<AudioLines size={21}/>:null}
    {!ready&&!failed&&!asset.mime.startsWith('audio/')&&<LoaderCircle className="media-thumbnail-loading" size={16} aria-hidden="true"/>}
  </span>;
}
