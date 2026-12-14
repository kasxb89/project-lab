import { useEffect, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';
import type { Asset } from '../shared/types';
import { api } from './api';
import { inspectAudio } from './media';
import { startAudioCapture, validateRoleRecordingDuration, type AudioCapture } from './audio-recording';

const READING = '大家好，欢迎来到我的分享。今天想和你聊一聊日常生活中那些简单又实用的好东西。清晰介绍，轻松体验，希望这段声音能让你更好地认识我。';
type RecordingSession = {capture?:AudioCapture;input?:HTMLInputElement;processing?:boolean;delivered?:boolean};

export default function RoleAudioRecorder({disabled=false,onRecorded,onBusyChange,purpose='role'}:{disabled?:boolean;onRecorded:(asset:Asset)=>void|Promise<void>;onBusyChange?:(busy:boolean)=>void;purpose?:'role'|'asset'}) {
  const [recording,setRecording]=useState(false),[opening,setOpening]=useState(false),[selecting,setSelecting]=useState(false),[saving,setSaving]=useState(false),[elapsed,setElapsed]=useState(0),[error,setError]=useState('');
  const mounted=useRef(true),current=useRef<RecordingSession|null>(null);
  const callbacks=useRef({onRecorded,onBusyChange});callbacks.current={onRecorded,onBusyChange};
  const valid=(session:RecordingSession)=>mounted.current&&current.current===session;
  const releaseInput=(session:RecordingSession)=>{if(session.input){session.input.onchange=null;session.input.oncancel=null;session.input.remove();delete session.input;}};
  const cancel=(message='')=>{
    const session=current.current;current.current=null;
    if(session){releaseInput(session);session.capture?.cancel();}
    if(mounted.current){setRecording(false);setOpening(false);setSelecting(false);setSaving(false);setError(message);}
  };
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;cancel();callbacks.current.onBusyChange?.(false);};},[]);
  useEffect(()=>{callbacks.current.onBusyChange?.(recording||opening||selecting||saving);},[recording,opening,selecting,saving]);
  useEffect(()=>{if(disabled)cancel();},[disabled]);
  const stop=()=>current.current?.capture?.stop();
  const saveRecording=async(session:RecordingSession,file:File)=>{
    if(!valid(session)||session.processing)return;session.processing=true;releaseInput(session);
    setRecording(false);setOpening(false);setSelecting(false);setSaving(true);
    try{
      const meta=await inspectAudio(file);
      if(!valid(session))return;
      validateRoleRecordingDuration(meta.duration);
      const asset=await api.upload(file,'audio',meta);
      if(!valid(session)||session.delivered)return;
      session.delivered=true;await callbacks.current.onRecorded(asset);
    }catch(reason){if(valid(session))setError((reason as Error).message);}
    finally{if(valid(session)){current.current=null;setSaving(false);}}
  };
  const selectRecording=(session:RecordingSession)=>{
    // A fresh native picker stays in this button's user activation. Its listeners
    // are removed when the dialog closes, so a late selection cannot reach it.
    const input=document.createElement('input');session.input=input;input.type='file';input.accept='audio/*,.wav,.mp3,.m4a,.ogg,.webm,.aac';input.capture='user';input.hidden=true;input.setAttribute('aria-label','选择朗读录音文件');document.body.append(input);
    input.onchange=()=>{if(!valid(session))return;const file=input.files?.[0];if(!file){cancel();return;}void saveRecording(session,file);};
    input.oncancel=()=>{if(valid(session))cancel();};setSelecting(true);
    try{input.click();}catch{if(valid(session))cancel('无法打开录音文件选择器，请重试。');}
  };
  const start=async()=>{
    if(disabled||current.current)return;
    setError('');setElapsed(0);const session:RecordingSession={};current.current=session;
    if(window.isSecureContext===false||!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined'){selectRecording(session);return;}
    setOpening(true);
    try {
      const audioCapture=await startAudioCapture({
        acquire:()=>navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}}),Recorder:MediaRecorder,
        onElapsed:seconds=>{if(valid(session))setElapsed(seconds);},
        onError:reason=>{if(valid(session))cancel(reason.message);},
        onResult:file=>{void saveRecording(session,file);},
      });
      if(!valid(session)){audioCapture.cancel();return;}
      session.capture=audioCapture;if(!session.processing)setRecording(true);
    } catch(reason) {if(valid(session))cancel((reason as Error).message);}
    finally{if(valid(session))setOpening(false);}
  };
  return <section className="aw-role-recorder" aria-label={purpose==='asset'?'录音素材':'现场朗读录音'}><strong>{purpose==='asset'?'录制音频素材':'直接朗读录音'}</strong>{purpose==='role'&&<p>{READING}</p>}<small>{purpose==='asset'?'录制 3–30 秒音频，停止后保存到我的资产，可继续试听与选择。':'建议清晰朗读 10–15 秒，最长 30 秒。停止后可试听，录音会保存为角色声音参考。'}</small><div><button type="button" className="aw-button" disabled={disabled||opening||saving} onClick={()=>selecting?cancel():recording?stop():void start()}>{recording?<Square size={13}/>:<Mic size={14}/>} {saving?'正在保存录音':opening?'正在开启麦克风':selecting?'取消选择录音':recording?'停止并保存':purpose==='asset'?'开始录音':'开始朗读录音'}</button>{recording&&<span role="status">录音中 · {elapsed.toFixed(1)} / 30 秒</span>}{selecting&&<span role="status">请选择或录制 3–30 秒音频，选择后保存。</span>}</div>{error&&<p className="aw-error" role="alert">{error}</p>}</section>;
}
