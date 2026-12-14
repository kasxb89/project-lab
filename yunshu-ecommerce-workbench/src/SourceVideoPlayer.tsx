import {useEffect,useRef,useState,type CSSProperties,type KeyboardEvent} from 'react';
import SourceIcon from './SourceIcon';
import './source-video-player.css';

type Props={src:string;name?:string;poster?:string;className?:string;style?:CSSProperties;intrinsic?:boolean;autoPlay?:boolean;onError?:()=>void;onMetadata?:(metadata:{width:number;height:number;duration:number})=>void};
type MobileVideo=HTMLVideoElement & {webkitEnterFullscreen?:()=>void};
const time=(seconds:number)=>{const n=Math.floor(Number.isFinite(seconds)&&seconds>0?seconds:0);return `${String(Math.floor(n/60)).padStart(2,'0')}:${String(n%60).padStart(2,'0')}`;};


const SIGNATURE_REFRESH_MS=10*60*1000;
function ownedVideoAssetUrl(src:string,origin=typeof location==='undefined'?'http://localhost':location.origin){
  try{const url=new URL(src,origin);return url.origin===origin&&/^\/api\/assets\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\/file$/i.test(url.pathname)?url:undefined;}catch{return undefined;}
}
/** Display-only routing never changes tool/local or third-party URLs. */
export function videoDisplayUrl(src:string,origin=typeof location==='undefined'?'http://localhost':location.origin){
  const url=ownedVideoAssetUrl(src,origin);
  if(!url||url.searchParams.getAll('playback').includes('local'))return src;
  url.searchParams.set('playback','display');
  return src.startsWith('/')&&!src.startsWith('//')?url.pathname+url.search+url.hash:url.href;
}
/** Painting may taint this canvas; it is displayed only, never read back or exported. */
export function paintVideoFrame(target:HTMLCanvasElement|null,node:HTMLVideoElement|null,maximum=160){
  if(!target||!node||node.readyState<2||!node.videoWidth||!node.videoHeight)return false;
  const scale=Math.min(1,maximum/Math.max(node.videoWidth,node.videoHeight)),width=Math.max(1,Math.round(node.videoWidth*scale)),height=Math.max(1,Math.round(node.videoHeight*scale));
  try{
    if(target.width!==width||target.height!==height){target.width=width;target.height=height;}
    const context=target.getContext('2d',{alpha:false});if(!context)return false;
    context.drawImage(node,0,0,width,height);return true;
  }catch{return false;}
}
export function releaseVideoSource(node:HTMLVideoElement|null){
  if(!node)return;node.pause();if(node.getAttribute('src')!==null){node.removeAttribute('src');node.load();}
}

export default function SourceVideoPlayer({src,name='视频',poster,className='',style,intrinsic=false,autoPlay=false,onError,onMetadata}:Props) {
  const playbackSrc=videoDisplayUrl(src),display=ownedVideoAssetUrl(playbackSrc)?.searchParams.get('playback')==='display';
  const host=useRef<HTMLDivElement>(null),video=useRef<HTMLVideoElement>(null),blur=useRef<HTMLCanvasElement>(null),generation=useRef(0),lastVolume=useRef(1),loadedAt=useRef(0),needsReload=useRef(false),pendingSeek=useRef<number|null>(null),lastBackgroundPaint=useRef(0);
  const [playing,setPlaying]=useState(false),[started,setStarted]=useState(false),[current,setCurrent]=useState(0),[duration,setDuration]=useState(0),[volume,setVolume]=useState(1),[muted,setMuted]=useState(false),[fullscreen,setFullscreen]=useState(false),[error,setError]=useState(''),[ratio,setRatio]=useState(16/9);
  useEffect(()=>{
    const node=video.current,background=blur.current;generation.current++;
    loadedAt.current=Date.now();needsReload.current=false;pendingSeek.current=null;lastBackgroundPaint.current=0;
    if(node&&!node.getAttribute('src')){node.src=playbackSrc;node.load();}
    if(background)background.width=background.width;
    setPlaying(false);setStarted(false);setCurrent(0);setDuration(0);setError('');
    return()=>{generation.current++;if(node?.getAttribute('src')===playbackSrc)releaseVideoSource(node);else node?.pause();};
  },[playbackSrc]);
  useEffect(()=>{
    const changed=()=>setFullscreen(document.fullscreenElement===host.current);
    document.addEventListener('fullscreenchange',changed);return()=>document.removeEventListener('fullscreenchange',changed);
  },[]);
  const paintBackground=(force=false)=>{if(document.hidden)return;const stamp=Date.now();if(!force&&stamp-lastBackgroundPaint.current<500)return;if(paintVideoFrame(blur.current,video.current))lastBackgroundPaint.current=stamp;};
  const toggle=async()=>{
    const node=video.current,token=generation.current;if(!node)return;
    if(!node.paused){node.pause();return;}
    try{
      if(needsReload.current||display&&Date.now()-loadedAt.current>=SIGNATURE_REFRESH_MS){pendingSeek.current=node.ended?0:node.currentTime;needsReload.current=false;loadedAt.current=Date.now();node.load();}
      else if(node.ended)node.currentTime=0;
      await node.play();if(token===generation.current)setError('');
    }catch(e){if(token===generation.current&&!(e instanceof DOMException&&e.name==='AbortError')){needsReload.current=true;setError('视频暂时无法播放，请重试或下载查看。');}}
  };
  const seek=(seconds:number)=>{
    const node=video.current,token=generation.current;if(!node||!Number.isFinite(node.duration)||node.duration<=0)return;
    const target=Math.min(node.duration,Math.max(0,seconds)),resume=!node.paused;
    if(needsReload.current||display&&Date.now()-loadedAt.current>=SIGNATURE_REFRESH_MS){
      pendingSeek.current=target;needsReload.current=false;loadedAt.current=Date.now();setCurrent(target);
      try{node.load();if(resume)void node.play().then(()=>{if(token===generation.current)setError('');}).catch(reason=>{if(token===generation.current&&!(reason instanceof DOMException&&reason.name==='AbortError')){needsReload.current=true;setError('视频暂时无法播放，请重试或下载查看。');}});}
      catch{if(token===generation.current){needsReload.current=true;setError('视频暂时无法播放，请重试或下载查看。');}}
      return;
    }
    node.currentTime=target;setCurrent(node.currentTime);paintBackground(true);
  };
  const changeVolume=(value:number)=>{const node=video.current;if(!node)return;node.volume=Math.min(1,Math.max(0,value));node.muted=false;if(value>0)lastVolume.current=value;};
  const toggleMute=()=>{const node=video.current;if(!node)return;if(node.muted||node.volume===0){if(node.volume===0)node.volume=lastVolume.current||1;node.muted=false;}else node.muted=true;};
  const expand=async()=>{
    const token=generation.current;
    try{if(document.fullscreenElement===host.current)await document.exitFullscreen();else if(host.current?.requestFullscreen)await host.current.requestFullscreen();else if((video.current as MobileVideo)?.webkitEnterFullscreen)(video.current as MobileVideo).webkitEnterFullscreen?.();else if(token===generation.current)setError('当前浏览器无法全屏，可在设备支持的浏览器打开。');}
    catch{if(token===generation.current)setError('未能进入全屏，请重试。');}
  };
  const key=(event:KeyboardEvent<HTMLDivElement>)=>{
    if(event.target!==event.currentTarget)return;
    if(event.key===' '||event.key==='k'){event.preventDefault();void toggle();}
    else if(event.key==='ArrowLeft'){event.preventDefault();seek(current-5);}
    else if(event.key==='ArrowRight'){event.preventDefault();seek(current+5);}
    else if(event.key.toLowerCase()==='m'){event.preventDefault();toggleMute();}
    else if(event.key.toLowerCase()==='f'){event.preventDefault();void expand();}
  };
  const progress=duration>0?Math.min(100,Math.max(0,current/duration*100)):0;
  const glyph=muted||volume===0?'mute':volume<.34?'low':volume<.67?'mid':'high';
  return <div ref={host} className={`source-video-player ${intrinsic?'svp-intrinsic ':''}${started?'svp-started ':''}${playing?'svp-playing ':''}${className}`} style={{...style,'--svp-ratio':ratio} as CSSProperties} role="group" aria-label={'视频播放 '+name} tabIndex={0} onKeyDown={key}>
    {!intrinsic&&<canvas ref={blur} className="svp-blur" width={160} height={90} aria-hidden="true"/>}
    <video ref={video} className="svp-video" src={playbackSrc} poster={poster} autoPlay={autoPlay} playsInline preload="metadata" tabIndex={-1} aria-label={'播放'+name}
      onLoadStart={()=>{loadedAt.current=Date.now();}}
      onLoadedData={()=>paintBackground(true)}
      onLoadedMetadata={event=>{const node=event.currentTarget;if(pendingSeek.current!==null&&Number.isFinite(node.duration)&&node.duration>0){node.currentTime=Math.min(node.duration,Math.max(0,pendingSeek.current));pendingSeek.current=null;}setDuration(Number.isFinite(node.duration)?node.duration:0);if(node.videoWidth&&node.videoHeight){setRatio(node.videoWidth/node.videoHeight);onMetadata?.({width:node.videoWidth,height:node.videoHeight,duration:Number.isFinite(node.duration)?node.duration:0});}paintBackground(true);}}
      onDurationChange={event=>setDuration(Number.isFinite(event.currentTarget.duration)?event.currentTarget.duration:0)}
      onTimeUpdate={event=>{setCurrent(event.currentTarget.currentTime);paintBackground();}}
      onSeeked={()=>paintBackground(true)} onPlay={()=>{setStarted(true);setPlaying(true);}} onPause={()=>setPlaying(false)} onEnded={()=>setPlaying(false)}
      onVolumeChange={event=>{setVolume(event.currentTarget.volume);setMuted(event.currentTarget.muted);}}
      onClick={()=>void toggle()} onDoubleClick={()=>void expand()} onError={()=>{needsReload.current=true;setPlaying(false);setError('视频无法播放，可以下载后查看。');onError?.();}}/>
    {!playing&&<button type="button" className="svp-center" aria-label={'播放视频 '+name} onClick={()=>void toggle()}><SourceIcon name="video-center-play" size={56}/></button>}
    <div className="svp-controls" role="group" aria-label="视频播放控制">
      <button type="button" className="svp-button" aria-label={playing?'暂停':'播放'} onClick={()=>void toggle()}><span aria-hidden="true" className={'svp-glyph '+(playing?'svp-pause':'svp-play')}/></button>
      <div className="svp-progress"><input aria-label="播放进度" aria-valuetext={`${time(current)} / ${time(duration)}`} type="range" min="0" max="100" step=".1" value={progress} disabled={duration<=0} style={{'--video-progress':progress+'%'} as CSSProperties} onChange={event=>seek(Number(event.target.value)/100*duration)}/></div>
      <span className="svp-time" aria-hidden="true">{time(current)} / {time(duration)}</span>
      <div className="svp-volume"><button type="button" className="svp-button" aria-label={muted||volume===0?'取消静音':'静音'} onClick={toggleMute}><span aria-hidden="true" className={'svp-glyph svp-volume-'+glyph}/></button><div className="svp-volume-popover"><input type="range" aria-label="音量" min="0" max="1" step=".01" value={muted?0:volume} style={{'--video-volume':(muted?0:volume*100)+'%'} as CSSProperties} onChange={event=>changeVolume(Number(event.target.value))}/></div></div>
      <button type="button" className="svp-button" aria-label={fullscreen?'退出全屏':'全屏'} onClick={()=>void expand()}><span aria-hidden="true" className={'svp-glyph '+(fullscreen?'svp-fullscreen-exit':'svp-fullscreen')}/></button>
    </div>
    {error&&<p className="svp-error" role="alert">{error}</p>}
  </div>;
}
