import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, Mic, Square, X } from 'lucide-react';
import { workspaceFetch } from './workspace-client.mjs';
import { validateMediaFile } from './media';
import './speech-prompt.css';
import SourceIcon from './SourceIcon';

type Session = {controller:AbortController;stream?:MediaStream;recorder?:MediaRecorder;timer?:ReturnType<typeof setTimeout>;chunks:Blob[];bytes:number;source?:File;input?:HTMLInputElement;processing?:boolean;delivered?:boolean};
type Phase = 'idle'|'permission'|'recording'|'selecting'|'uploading'|'transcribing';
const LIMIT = 10*1024*1024;
async function request<T>(path:string,init:RequestInit):Promise<T> {
  const response=await workspaceFetch(path,init);
  let result;try{result=await response.json();}catch{throw new Error('语音服务没有返回有效响应，请稍后重试');}
  if(!response.ok)throw new Error(typeof result?.error==='string'?result.error:'语音转写未完成');
  return result as T;
}
export default function SpeechPromptInput({onText,disabled=false,contextKey='',buttonClassName=''}:{onText:(text:string)=>void;disabled?:boolean;contextKey?:string;buttonClassName?:string}) {
  const [phase,setPhase]=useState<Phase>('idle'),[error,setError]=useState('');
  const current=useRef<Session|null>(null),alive=useRef(true),callback=useRef(onText);callback.current=onText;
  const release=(session:Session)=>{if(session.timer)clearTimeout(session.timer);session.stream?.getTracks().forEach(track=>track.stop());if(session.input){session.input.onchange=null;session.input.oncancel=null;session.input.remove();delete session.input;}};
  const cancel=(message='')=>{
    const session=current.current;current.current=null;
    if(session){session.controller.abort();if(session.recorder){session.recorder.ondataavailable=null;session.recorder.onstop=null;session.recorder.onerror=null;if(session.recorder.state!=='inactive')session.recorder.stop();}release(session);}
    if(alive.current){setPhase('idle');setError(message);}
  };
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;cancel();};},[]);
  useEffect(()=>{cancel();},[contextKey]);
  useEffect(()=>{if(disabled)cancel();},[disabled]);
  const valid=(session:Session)=>alive.current&&current.current===session&&!session.controller.signal.aborted;
  const transcribe=async(session:Session)=>{
    if(!valid(session)||session.processing)return;session.processing=true;release(session);setPhase('uploading');
    try{
      const extension=session.source?.name.split('.').pop()?.toLowerCase()||'';
      const inferred:Record<string,string>={wav:'audio/wav',mp3:'audio/mpeg',m4a:'audio/mp4',ogg:'audio/ogg',webm:'audio/webm',aac:'audio/aac'};
      const sourceMime=session.source?.type.toLowerCase().split(';')[0];
      const mime=(session.source?(sourceMime&&sourceMime!=='application/octet-stream'?sourceMime:inferred[extension]):session.recorder?.mimeType||session.chunks[0]?.type||'audio/webm').split(';')[0];
      const blob=new Blob(session.source?[session.source]:session.chunks,{type:mime});if(!blob.size||blob.size>LIMIT)throw new Error('录音为空或超过 10 MB，请选择最长 30 秒的录音');
      const suffix=mime.includes('mp4')?'m4a':mime.includes('ogg')?'ogg':'webm';
      const form=new FormData();form.append('kind','audio');form.append('file',blob,session.source?.name||'语音输入.'+suffix);
      const asset=await request<{id:string}>('/api/assets',{method:'POST',body:form,signal:session.controller.signal});
      if(!valid(session))return;setPhase('transcribing');
      const result=await request<{status:string;text:string}>('/api/speech/transcriptions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({assetId:asset.id,language:'zh'}),signal:session.controller.signal});
      if(!valid(session))return;
      if(result.status!=='transcribed'||!result.text?.trim())throw new Error('没有识别到清晰语音，请靠近麦克风重新录制');
      if(session.delivered)return;session.delivered=true;current.current=null;setPhase('idle');callback.current(result.text.trim());
    }catch(reason){if(valid(session))cancel(reason instanceof Error?reason.message:'语音输入未完成，请重试');}
  };
  const stop=()=>{const session=current.current;if(!session?.recorder||session.recorder.state==='inactive')return;setPhase('transcribing');session.recorder.stop();release(session);};
  const selectRecording=(session:Session)=>{
    // Each picker belongs to one session. Removing it on cancellation/context
    // changes also removes its listeners, so a late native chooser cannot feed
    // a later conversation. Creation and click stay in this user activation.
    const input=document.createElement('input');session.input=input;input.type='file';input.accept='audio/*,.wav,.mp3,.m4a,.ogg,.webm';input.capture='user';input.hidden=true;input.className='speech-prompt-file';input.setAttribute('aria-label','选择录音文件');document.body.append(input);
    input.onchange=()=>{
      if(!valid(session))return;
      const file=input.files?.[0];
      if(!file){cancel();return;}
      try{if(!file.size||file.size>LIMIT)throw new Error('录音需为不超过 10 MB、最长 30 秒的音频文件');validateMediaFile('audio',file);}catch(reason){cancel(reason instanceof Error?reason.message:'录音文件无效，请重新选择');return;}
      session.source=file;void transcribe(session);
    };
    input.oncancel=()=>{if(valid(session))cancel();};
    setPhase('selecting');
    try{input.click();}catch{if(valid(session))cancel('无法打开录音文件选择器，请重试');}
  };
  const start=async()=>{
    if(disabled||current.current)return;
    setError('');
    const session:Session={controller:new AbortController(),chunks:[],bytes:0};current.current=session;
    if(window.isSecureContext===false||!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined'){selectRecording(session);return;}
    setPhase('permission');
    try{
      // Microphone permission is requested only by this explicit button click.
      const stream=await navigator.mediaDevices.getUserMedia({audio:true,video:false});session.stream=stream;
      if(!valid(session)){release(session);return;}
      const mime=['audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus'].find(type=>MediaRecorder.isTypeSupported(type));
      const recorder=new MediaRecorder(stream,mime?{mimeType:mime}:undefined);session.recorder=recorder;
      recorder.ondataavailable=event=>{if(!valid(session)||!event.data.size)return;session.chunks.push(event.data);session.bytes+=event.data.size;if(session.bytes>LIMIT)cancel('录音超过 10 MB，请缩短录音后重试');};
      recorder.onerror=()=>{if(valid(session))cancel('录音中断，请检查麦克风后重试');};
      recorder.onstop=()=>{void transcribe(session);};
      recorder.start(250);setPhase('recording');
      // Leave room for encoder padding while the server enforces 30 actual seconds.
      session.timer=setTimeout(stop,29500);
    }catch(reason){if(valid(session))cancel(reason instanceof DOMException&&reason.name==='NotAllowedError'?'麦克风权限未开启，请允许访问麦克风后重试':'无法启动录音，请检查麦克风连接及浏览器权限');else release(session);}
  };
  const working=phase!=='idle';
  return <span className="speech-prompt-input"><button type="button" className={buttonClassName+(phase==='recording'?' listening':'')} aria-label={phase==='recording'?'停止录音并转写':phase==='permission'?'正在等待麦克风权限':phase==='uploading'?'正在上传录音':phase==='transcribing'?'正在转写语音':phase==='selecting'?'正在选择录音':'语音输入'} title={phase==='recording'?'点击停止并转写，最长 30 秒':'录音或选择音频后使用本地语音转写'} disabled={disabled||phase==='permission'||phase==='selecting'||phase==='uploading'||phase==='transcribing'} onClick={()=>phase==='recording'?stop():void start()}>{phase==='permission'||phase==='selecting'||phase==='uploading'||phase==='transcribing'?<LoaderCircle size={17} className="spin"/>:phase==='recording'?<Square size={14} fill="currentColor"/>:<SourceIcon name="agent-mic" size={18}/>}</button>{working&&<button type="button" className="speech-prompt-cancel" aria-label="取消语音输入" title="取消语音输入" onClick={()=>cancel()}><X size={13}/></button>}{(working||error)&&<span className={'speech-prompt-feedback'+(error?' error':'')} role={error?'alert':'status'}>{error||({permission:'请允许麦克风权限',recording:'正在录音 · 最长 30 秒 · 点击停止后转写',selecting:'请选择或录制音频 · 最长 30 秒 · 不超过 10 MB',uploading:'正在上传录音，随后本地转写，可取消',transcribing:'正在本地转写，可取消',idle:''}[phase])}{error&&<button type="button" aria-label="关闭语音提示" onClick={()=>setError('')}><X size={12}/></button>}</span>}</span>;
}
