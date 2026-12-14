import { useEffect, useRef, useState } from 'react';
import { AudioLines, Download, LoaderCircle, RefreshCw, Trash2 } from 'lucide-react';
import type { Asset } from '../shared/types';
import { workspaceApi, isKnownSubmissionRejection, type CreativeTask, type SpeechConfig, type SpeechHealth, type WorkspaceRecord } from './workspace-api';
import { validCreativeQuote, type CreativeQuote } from './account-api';
import CreativeQuoteDetails from './CreativeQuoteDetails';

interface RoleVoicePanelProps {
  role: WorkspaceRecord | null;
  assets: Asset[];
  disabled?: boolean;
  hasUnsavedChanges?: boolean;
  onRoleChange: (role: WorkspaceRecord) => void;
  onAssets?: (assets: Asset[]) => void;
  onBusyChange?: (busy: boolean) => void;
}
const activeTask=(task:CreativeTask|null)=>!!task&&['queued','running'].includes(task.status);
type VoiceReview={scope:string;roleId:string;knownTaskIds:string[];quote:CreativeQuote;action:{kind:'voice';input:{referenceText:string;language:string;authorizationConfirmed:boolean;expectedUpdatedAt:string}}|{kind:'speech';input:{text:string;language:string}}};

export default function RoleVoicePanel({role,assets,disabled=false,hasUnsavedChanges=false,onRoleChange,onAssets,onBusyChange}:RoleVoicePanelProps) {
  const [health,setHealth]=useState<SpeechHealth|null>(null),[checking,setChecking]=useState(false),[referenceText,setReferenceText]=useState(''),[text,setText]=useState(''),[busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[confirmed,setConfirmed]=useState(false),[removeOpen,setRemoveOpen]=useState(false),[task,setTask]=useState<CreativeTask|null>(null),[restoring,setRestoring]=useState(!!role?.data.voice?.id),[historyError,setHistoryError]=useState(''),[historyReload,setHistoryReload]=useState(0);
  const [review,setReview]=useState<VoiceReview|null>(null),[submissionUnknown,setSubmissionUnknown]=useState(false);
  const [config,setConfig]=useState<SpeechConfig|null>(null),[presetVoiceId,setPresetVoiceId]=useState('');
  const scope=JSON.stringify([role?.id,role?.data.audioId,role?.data.voice?.id]);
  const currentScope=useRef(scope),operationRef=useRef<object|null>(null),taskRevision=useRef(0);currentScope.current=scope;
  const knownTaskIds=useRef(new Set<string>());
  const mounted=useRef(true),outputReported=useRef<string|null>(null),callbacks=useRef({onAssets,onBusyChange,onRoleChange});callbacks.current={onAssets,onBusyChange,onRoleChange};
  useEffect(()=>()=>{mounted.current=false;callbacks.current.onBusyChange?.(false);},[]);
  const checkHealth=async()=>{setChecking(true);try{const nextConfig=await workspaceApi.speechConfig(),next=await workspaceApi.speechHealth();if(mounted.current){setConfig(nextConfig);setHealth(next);}}catch(reason){if(mounted.current){setConfig(null);setHealth({available:false,error:(reason as Error).message});}}finally{if(mounted.current)setChecking(false);}};
  useEffect(()=>{mounted.current=true;void checkHealth();},[]);
  const applyTask=(next:CreativeTask)=>{if(next.mode==='mock'){setError('正式环境禁止模拟配音输出。');return;}knownTaskIds.current.add(next.id);setTask(next);if(next.status==='succeeded'&&outputReported.current!==next.id){outputReported.current=next.id;callbacks.current.onAssets?.(next.outputs);setNotice('配音已保存到素材库，可试听或下载。');}else if(next.status==='failed')setError(next.error||'配音失败');};
  useEffect(()=>{setReferenceText(role?.data.voice?.referenceText||'');setConfirmed(false);setTask(null);setError('');setNotice('');setRemoveOpen(false);setReview(null);setSubmissionUnknown(false);knownTaskIds.current.clear();setBusy('');operationRef.current=null;outputReported.current=null;},[scope]);
  useEffect(()=>{setText('');},[role?.id]);
  useEffect(()=>{const voices=config?.voices||[];setPresetVoiceId(voices.some(voice=>voice.id===role?.data.voice?.id)?role!.data.voice.id:voices[0]?.id||'');},[scope,config]);
  useEffect(()=>{
    const revision=++taskRevision.current;let cancelled=false;setHistoryError('');
    if(!role?.id||!role.data.voice?.id){setRestoring(false);return;}
    const roleId=role.id,voiceId=role.data.voice.id,audioId=role.data.audioId;setRestoring(true);
    void workspaceApi.tasks().then(tasks=>{
      if(cancelled||!mounted.current||currentScope.current!==scope||taskRevision.current!==revision)return;
      knownTaskIds.current=new Set(tasks.map(value=>value.id));
      const candidates=tasks.filter(item=>item.tool==='speech'&&item.metadata?.operation==='single'&&item.metadata.roleId===roleId&&item.metadata.voiceId===voiceId&&(!item.metadata.referenceAudioId||item.metadata.referenceAudioId===audioId)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
      const previous=candidates.find(item=>activeTask(item))||candidates[0];
      if(previous){applyTask(previous);setText(current=>current.trim()?current:previous.prompt);}
    }).catch(reason=>{if(!cancelled&&mounted.current&&currentScope.current===scope&&taskRevision.current===revision)setHistoryError('读取已有配音任务失败：'+(reason as Error).message);}).finally(()=>{if(!cancelled&&mounted.current&&currentScope.current===scope&&taskRevision.current===revision)setRestoring(false);});
    return()=>{cancelled=true;};
  },[scope,historyReload]);
  useEffect(()=>{callbacks.current.onBusyChange?.(!!busy||restoring||activeTask(task));},[busy,restoring,task?.status]);
  useEffect(()=>{
    if(!activeTask(task))return;
    let cancelled=false;let timeout:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      try {const next=await workspaceApi.task(task!.id);if(cancelled)return;applyTask(next);if(activeTask(next))timeout=setTimeout(()=>void poll(),1200);}
      catch(reason){if(!cancelled){setError('获取任务状态失败：'+(reason as Error).message);timeout=setTimeout(()=>void poll(),2500);}}
    };
    timeout=setTimeout(()=>void poll(),500);return()=>{cancelled=true;clearTimeout(timeout);};
  },[task?.id,task?.status,scope]);
  const reference=role?.data.audioId?assets.find(asset=>asset.id===role.data.audioId&&!asset.archived):undefined;
  const voice=role?.data.voice;
  const presetMode=config?.capabilities.presetVoices===true,voiceMatches=!voice?.provider||voice.provider===config?.provider;
  const minimum=config?.limits?.cloneMinSeconds??health?.limits?.cloneMinSeconds ?? (health?.provider==='minimax'?10:3),maximum=Math.min(30,config?.limits?.cloneMaxSeconds??health?.limits?.cloneMaxSeconds??30),maxCharacters=Math.min(1000,config?.limits?.maxTextCharacters||health?.limits?.maxTextCharacters||1000);
  const modelReady=config?.configured===true&&!!health?.available&&health.tts?.supported!==false&&(!health.tts||health.tts.installed!==false||health.tts.loaded===true);
  const durationInvalid=!!reference?.duration&&(reference.duration<minimum||reference.duration>maximum);
  const blocked=disabled||hasUnsavedChanges||!!busy||restoring||!!historyError||activeTask(task)||!!review||submissionUnknown;
  const operation=async(label:string,work:(valid:()=>boolean)=>Promise<void>)=>{if(operationRef.current||!mounted.current||restoring||historyError||disabled)return;const token={};operationRef.current=token;const valid=()=>mounted.current&&currentScope.current===scope&&operationRef.current===token;taskRevision.current++;setBusy(label);setError('');setNotice('');try{await work(valid);}catch(reason){if(valid())setError((reason as Error).message);}finally{if(operationRef.current===token){operationRef.current=null;if(mounted.current&&currentScope.current===scope)setBusy('');}}};
  const create=()=>void operation('正在读取音色报价',async valid=>{if(!role||review||submissionUnknown)return;const input={referenceText:referenceText.trim(),language:'Chinese',authorizationConfirmed:confirmed,expectedUpdatedAt:role.updatedAt},quote=await workspaceApi.quoteRoleVoice(role.id,input);if(!valid())return;if(!validCreativeQuote(quote))throw new Error('音色报价无法确认，尚未提交声音服务');setReview({scope,roleId:role.id,knownTaskIds:[...knownTaskIds.current],quote,action:{kind:'voice',input}});});
  const selectPreset=()=>void operation('正在绑定系统音色',async valid=>{if(!role||!presetVoiceId)return;const updated=await workspaceApi.selectRoleVoice(role.id,{presetVoiceId,language:'Chinese',expectedUpdatedAt:role.updatedAt});if(valid()){callbacks.current.onRoleChange(updated);setNotice('已绑定系统音色。选择音色免费，生成配音按后台报价计费。');}});
  const remove=()=>void operation('正在清除音色',async valid=>{if(!role)return;const updated=await workspaceApi.deleteRoleVoice(role.id);if(valid()){callbacks.current.onRoleChange(updated);setRemoveOpen(false);setNotice('已清除音色，原始录音和已生成配音仍保留，可用录音重新建立音色。');}});
  const generate=()=>void operation('正在读取配音报价',async valid=>{if(!role||review||submissionUnknown)return;const input={text:text.trim(),language:'Chinese'},quote=await workspaceApi.quoteRoleSpeech(role.id,input);if(!valid())return;if(!validCreativeQuote(quote))throw new Error('配音报价无法确认，尚未提交声音服务');setReview({scope,roleId:role.id,knownTaskIds:[...knownTaskIds.current],quote,action:{kind:'speech',input}});});
  const confirmReview=()=>void operation('正在确认并提交声音任务',async valid=>{
    if(!review||submissionUnknown||review.scope!==currentScope.current||review.roleId!==role?.id||hasUnsavedChanges)return;
    if(!validCreativeQuote(review.quote)||review.quote.chargeable&&!review.quote.sufficientBalance)throw new Error('可用积分不足或报价无效，尚未提交声音服务');
    try{
      if(review.action.kind==='voice'){
        const updated=await workspaceApi.createRoleVoice(review.roleId,{...review.action.input,quoteFingerprint:review.quote.fingerprint});if(!valid())return;
        if(updated.id!==review.roleId||!updated.data.voice?.id)throw new Error('音色创建回执无法确认，请核对原提交');
        callbacks.current.onRoleChange(updated);setNotice('音色已绑定当前录音，可以输入新的口播试听。');
      }else{
        const next=await workspaceApi.roleSpeech(review.roleId,{...review.action.input,quoteFingerprint:review.quote.fingerprint});if(!valid())return;
        if(!next.id||next.tool!=='speech'||next.metadata?.roleId!==review.roleId)throw new Error('配音回执无法确认，请核对原提交');
        outputReported.current=null;applyTask(next);
      }
      setReview(null);
    }catch(reason){
      if(!valid())return;
      if(!isKnownSubmissionRejection(reason)){setSubmissionUnknown(true);throw new Error('声音操作结果尚未确认，请核对原声音提交；不会自动重复提交。');}
      setReview(null);throw reason;
    }
  });
  const checkOriginal=()=>void operation('正在核对原声音提交',async valid=>{
    if(!review||review.scope!==currentScope.current)return;
    const record=await workspaceApi.record('role',review.roleId);if(!valid())return;
    if(review.action.kind==='voice'&&record.data.voice?.id&&record.data.voice.referenceText===review.action.input.referenceText&&record.data.voice.referenceAudioId===role?.data.audioId){callbacks.current.onRoleChange(record);setSubmissionUnknown(false);setReview(null);return;}
    if(review.action.kind==='speech'){
      const input=review.action.input,tasks=await workspaceApi.tasks();if(!valid())return;
      const original=tasks.filter(value=>!review.knownTaskIds.includes(value.id)&&value.tool==='speech'&&value.metadata?.operation==='single'&&value.metadata.roleId===review.roleId&&value.metadata.voiceId===role?.data.voice?.id&&value.prompt===input.text).sort((a,b)=>b.createdAt.localeCompare(a.createdAt))[0];
      if(original){applyTask(original);setSubmissionUnknown(false);setReview(null);return;}
    }
    throw new Error('原声音提交尚未确认，请继续核对，暂不能重新生成。');
  });
  const cancel=()=>void operation('正在取消配音',async valid=>{if(task){const next=await workspaceApi.cancel(task.id);if(valid())applyTask(next);}});
  return <section className="aw-role-voice" aria-label="角色声音与配音">
    <header><strong><AudioLines size={15}/>角色声音与配音</strong><button type="button" className="aw-button" disabled={checking||!!busy} onClick={()=>void checkHealth()}><RefreshCw size={12}/>{checking?'检查中':'检查声音服务'}</button></header>
    <p className={'aw-voice-service '+(modelReady?'ready':'')}>{checking?'正在连接声音服务…':config?.configured&&presetMode?'千问云端配音已连接 · 使用系统音色，按后台报价计费':health?.available?health.provider==='minimax'?'云端声音接口已配置，生成将按用量计费':`声音服务已连接${health.tts?.supported===false?' · 当前仅支持语音转写':health.tts?.loaded?' · 模型已加载':health.tts?.installed?' · 首次生成将加载模型':health.tts?.installed===false?' · 声音模型尚未安装':''}`:config?.error||health?.error||'声音服务暂不可用'}</p>
    {!role?<p>先保存角色档案，再为它建立可复用音色。</p>:<>
      {restoring&&<p role="status">正在读取该角色已有配音任务…</p>}{historyError&&<div className="aw-error" role="alert"><p>{historyError}</p><button type="button" className="aw-button" onClick={()=>setHistoryReload(value=>value+1)}>重新读取配音任务</button></div>}
      {hasUnsavedChanges&&<p className="aw-voice-hint">角色有未保存修改，请先保存，再配置音色或生成配音。</p>}
      {presetMode?<><label>系统音色<select aria-label="角色系统音色" value={presetVoiceId} disabled={blocked||!config?.configured} onChange={event=>setPresetVoiceId(event.target.value)}>{config?.voices.map(preset=><option value={preset.id} key={preset.id}>{preset.name}{preset.description?' · '+preset.description:''}</option>)}</select></label><p className="aw-voice-hint">直接使用系统音色，无需上传录音。当前渠道未接入个人声音克隆。</p><button type="button" className="aw-button" disabled={blocked||!modelReady||!presetVoiceId||!role.data.authorized||voice?.id===presetVoiceId&&voiceMatches} onClick={selectPreset}>{voice?.id&&voiceMatches?'更换系统音色':'绑定系统音色'}</button></>:!reference?<p className="aw-voice-hint">请为角色选择清晰单人录音，并保存角色。</p>:<p className={durationInvalid?'aw-error':'aw-voice-hint'}>当前录音：{reference.name}{reference.duration?` · ${reference.duration.toFixed(1)} 秒`:''}。支持 {minimum}–{maximum} 秒，建议 10–15 秒。</p>}
      {voice?.id?<div className="aw-voice-saved"><div><strong>{voice.method==='system-voice'?'已绑定系统音色':'已保存音色'}</strong><small>{voice.method==='system-voice'?`${config?.voices.find(preset=>preset.id===voice.id)?.name||voice.id} · 千问云端配音`:`绑定录音：${assets.find(asset=>asset.id===voice.referenceAudioId)?.name||reference?.name||'原参考录音'} · ${voice.provider==='minimax'?'云端 MiniMax':'本地 Qwen'}`}</small>{!voiceMatches&&<small className="aw-error">此音色属于原渠道，请按当前渠道重新绑定。</small>}</div><button type="button" className="aw-button" disabled={blocked} onClick={()=>setRemoveOpen(value=>!value)}><Trash2 size={12}/>清除音色</button></div>:!presetMode&&<>
        <label>参考录音逐字稿<textarea aria-label="参考录音逐字稿" value={referenceText} maxLength={2000} disabled={blocked} onChange={event=>setReferenceText(event.target.value)} placeholder="填写录音里实际说出的全部文字，勿填写要生成的新口播。" rows={3}/></label>
        <label className="aw-voice-confirm"><input type="checkbox" checked={confirmed} disabled={blocked} onChange={event=>setConfirmed(event.target.checked)}/>我确认有权使用该录音，逐字稿与录音一致。</label>
        <button type="button" className="aw-button dark" disabled={blocked||!modelReady||!reference||durationInvalid||!role.data.authorized||!referenceText.trim()||!confirmed} onClick={create}>建立可复用音色</button>
      </>}
      {removeOpen&&<div className="aw-voice-remove"><p>清除后可重新选择音色。原录音和已经生成的配音会保留。</p><button type="button" className="aw-button" disabled={!!busy} onClick={()=>setRemoveOpen(false)}>保留音色</button><button type="button" className="aw-button dark" disabled={blocked} onClick={remove}>清除音色</button></div>}
      <label>新的口播文案<textarea aria-label="新的口播文案" value={text} maxLength={maxCharacters*2} disabled={blocked} onChange={event=>setText(Array.from(event.target.value).slice(0,maxCharacters).join(''))} placeholder="输入希望这个角色说出的新文案" rows={3}/><small>{Array.from(text).length}/{maxCharacters} 字</small></label>
      <div className="aw-voice-actions"><button type="button" className="aw-button dark" disabled={blocked||!modelReady||!voiceMatches||!voice?.id||!text.trim()} onClick={generate}>生成角色配音</button>{activeTask(task)&&<button type="button" className="aw-button" disabled={!!busy} onClick={cancel}>取消配音</button>}</div>
      {review&&review.scope===scope&&<div className="aw-registration-review" role="group" aria-label="确认声音任务费用"><strong>{review.action.kind==='voice'?'确认建立音色':'确认生成配音'}</strong><CreativeQuoteDetails quote={review.quote}/>{review.quote.chargeable&&!review.quote.sufficientBalance&&<p className="aw-error" role="alert">可用积分不足，尚未提交声音服务，请先查看账户余额。</p>}{submissionUnknown?<button type="button" className="aw-button" disabled={!!busy} onClick={checkOriginal}>核对原声音提交</button>:<button type="button" className="aw-button" disabled={!!busy} onClick={()=>setReview(null)}>取消费用确认</button>}<button type="button" className="aw-button dark" disabled={!!busy||disabled||hasUnsavedChanges||submissionUnknown||review.quote.chargeable&&!review.quote.sufficientBalance} onClick={confirmReview}>{review.action.kind==='voice'?'确认建立音色':'确认生成配音'}</button></div>}
      {task&&<div className="aw-voice-task"><div><span>{task.stage} · {typeof task.progress==='number'?`${Math.round(task.progress)}%`:'处理中'}</span>{activeTask(task)&&<LoaderCircle className="spin" size={13}/>}</div><progress max={100} value={task.progress??undefined}/>{task.outputs.filter(asset=>asset.mime.startsWith('audio/')).map(asset=><div className="aw-voice-output" key={asset.id}><strong>{asset.name}</strong><audio controls preload="metadata" src={asset.url}/><a className="aw-button" href={asset.url+(asset.url.includes('?')?'&':'?')+'download=1'} download={asset.name}><Download size={12}/>下载配音</a></div>)}</div>}
    </>}
    {busy&&<p className="aw-progress"><LoaderCircle className="spin" size={13}/>{busy}</p>}{error&&<p className="aw-error" role="alert">{error}</p>}{notice&&<p className="aw-voice-hint" role="status">{notice}</p>}
  </section>;
}
