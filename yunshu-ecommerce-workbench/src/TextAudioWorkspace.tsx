import {useEffect,useRef,useState} from 'react';
import type {ModelCatalog,ModelDescriptor} from '../shared/types';
import {normalizeModelParameterSettings} from '../shared/model-parameter-settings.mjs';
import ModelParameterSettings from './ModelParameterSettings';
import {connectedCreativeModel} from './director-availability.mjs';
import CreativeQuoteDetails from './CreativeQuoteDetails';
import {accountApi,validCreativeQuote,type CreativeQuote} from './account-api';
import {workspaceApi,workspaceRequest,isKnownSubmissionRejection,type CreativeTask} from './workspace-api';
import {workspaceStorageKey} from './workspace-client.mjs';
import './text-audio-workspace.css';

export default function TextAudioWorkspace({kind}:{kind:'text'|'audio'}){
 const [loading,setLoading]=useState(true);
 const [presetVoiceId,setPresetVoiceId]=useState('Cherry'),[voices,setVoices]=useState<{id:string;name:string;description?:string}[]>([]);
 const [models,setModels]=useState<ModelDescriptor[]>([]),[settings,setSettings]=useState<{modelId?:string;providerParams?:Record<string,string|number|boolean>}>({});
 const [prompt,setPrompt]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[quote,setQuote]=useState<{value:CreativeQuote;signature:string}|null>(null),[task,setTask]=useState<CreativeTask|null>(null),[unknown,setUnknown]=useState<{signature:string;startedAt:string}|null>(null);
 const locked=useRef(false),alive=useRef(true),signature=JSON.stringify({kind,prompt,settings,presetVoiceId}),current=useRef(signature);current.current=signature;
 const selected=models.find(model=>model.id===settings.modelId&&model.kind===kind&&connectedCreativeModel(model)),active=task&&['queued','running'].includes(task.status);
 const preset=selected?.protocol==='qwen-tts',tooLong=preset&&Array.from(prompt.trim()).length>600;
 const presetRequest=()=>({text:prompt,presetVoiceId,language:'Chinese'});
 const request=()=>({tool:kind==='text'?'chat':'audio',prompt,assetIds:[],settings});
 const pendingKey=workspaceStorageKey('retail.pending.'+kind);
 useEffect(()=>{
  alive.current=true;let mounted=true;setLoading(true);setModels([]);setSettings({});setQuote(null);setUnknown(null);setVoices([]);
  try{const pending=JSON.parse(localStorage.getItem(pendingKey)||'null');if(pending?.signature&&pending?.startedAt)setUnknown(pending);}catch{/* An invalid local marker never authorizes a request. */}
  if(kind==='audio')void workspaceRequest<{voices?:{id:string;name:string;description?:string}[]}>('/api/speech/config').then(value=>{if(mounted)setVoices(value.voices||[]);}).catch(reason=>{if(mounted)setError(reason.message);});
  void workspaceRequest<ModelCatalog>('/api/models').then(catalog=>{if(!mounted)return;const list=((kind==='text'?catalog.texts:catalog.audios)||[]).filter(connectedCreativeModel);setModels(list);if(list[0])setSettings(normalizeModelParameterSettings({},list[0]));}).catch(reason=>{if(mounted)setError(reason.message);}).finally(()=>{if(mounted)setLoading(false);});
  return()=>{mounted=false;alive.current=false;};
 },[kind,pendingKey]);
 useEffect(()=>{setQuote(null);},[signature]);
 useEffect(()=>{
  if(!task||!['queued','running'].includes(task.status))return;
  let mounted=true,inFlight=false;
  const refresh=async()=>{if(inFlight)return;inFlight=true;try{const value=await workspaceApi.task(task.id);if(mounted)setTask(value);}catch(reason){if(mounted)setError((reason as Error).message);}finally{inFlight=false;}};
  const timer=setInterval(()=>void refresh(),1500);void refresh();return()=>{mounted=false;clearInterval(timer);};
 },[task?.id,task?.status]);
 async function readQuote(){
  if(locked.current||!selected||!prompt.trim()||tooLong)return;locked.current=true;setBusy(true);setError('');const scope=current.current;
  try{const value=preset?await workspaceRequest<CreativeQuote>('/api/speech/presets/quote',{method:'POST',body:JSON.stringify(presetRequest())}):await accountApi.quote(request());if(!validCreativeQuote(value))throw new Error('当前费用未核验，尚未提交生成');if(alive.current&&current.current===scope)setQuote({value,signature:scope});}catch(reason){if(alive.current)setError((reason as Error).message);}finally{locked.current=false;if(alive.current)setBusy(false);}
 }
 async function submit(){
  if(locked.current||unknown||!quote||quote.signature!==current.current||!quote.value.sufficientBalance)return;
  locked.current=true;setBusy(true);setError('');const pending={signature:current.current,startedAt:new Date().toISOString()};
  try{
   localStorage.setItem(pendingKey,JSON.stringify(pending));
   const value=preset?await workspaceRequest<CreativeTask>('/api/speech/presets',{method:'POST',body:JSON.stringify({...presetRequest(),quoteFingerprint:quote.value.fingerprint})}):await workspaceApi.generate({...request(),quoteFingerprint:quote.value.fingerprint});
   localStorage.removeItem(pendingKey);if(alive.current){setTask(value);setQuote(null);}
  }catch(reason){if(alive.current){setError((reason as Error).message);if(isKnownSubmissionRejection(reason)){localStorage.removeItem(pendingKey);setQuote(null);}else setUnknown(pending);}}
  finally{locked.current=false;if(alive.current)setBusy(false);}
 }
 async function reconcile(){
  if(!unknown||locked.current)return;locked.current=true;setBusy(true);setError('');
  try{const all=await workspaceApi.tasks();const parsed=JSON.parse(unknown.signature);const found=all.find(value=>value.tool===(kind==='text'?'chat':parsed.settings?.modelId==='qwen3-tts-flash'?'speech':'audio')&&value.prompt===parsed.prompt.trim()&&value.settings?.modelId===parsed.settings?.modelId&&(parsed.settings?.modelId!=='qwen3-tts-flash'||value.metadata?.voiceId===parsed.presetVoiceId)&&value.createdAt>=unknown.startedAt);if(!found)throw new Error('暂未找到明确的原任务，请稍后继续核对；不会自动重发生成');localStorage.removeItem(pendingKey);setTask(found);setUnknown(null);}catch(reason){setError((reason as Error).message);}finally{locked.current=false;setBusy(false);}
 }
 return <div className="text-audio-workspace"><header><h1>{kind==='text'?'AI文字':'AI音频'}</h1><p>{kind==='text'?'按非缓存文本输入与输出 Token 分别计费。':preset?'选择系统音色并输入配音文案，按渠道返回的真实计费字符结算。':'输入配音文案，按当前已接通音频模型的规则计费。'}</p></header><div className="taw-columns"><section className="taw-form" aria-label="生成设置"><label>模型<select aria-label="模型" disabled={loading||busy||!!active||!!unknown} value={settings.modelId||''} onChange={event=>{const model=models.find(value=>value.id===event.target.value);if(model)setSettings(normalizeModelParameterSettings({},model));}}>{models.map(model=><option key={model.id} value={model.id}>{model.name}</option>)}</select></label>{loading?<p role="status">正在读取已接通模型…</p>:!models.length&&<p role="status">当前没有已接通的{kind==='text'?'文字':'音频'}模型，请在电商-api 启用已配置渠道。</p>}{preset&&<label>系统音色<select aria-label="系统音色" value={presetVoiceId} disabled={busy||!!active||!!unknown} onChange={event=>setPresetVoiceId(event.target.value)}>{voices.map(voice=><option key={voice.id} value={voice.id}>{voice.name} · {voice.id}</option>)}</select></label>}<ModelParameterSettings model={selected} settings={settings} setSettings={setSettings} disabled={busy||!!active||!!unknown}/><label>{kind==='audio'?'配音文案':'文字内容'}<textarea aria-label={kind==='audio'?'配音文案':'文字内容'} rows={9} value={prompt} maxLength={kind==='audio'?2000:16000} disabled={busy||!!active||!!unknown} onChange={event=>setPrompt(event.target.value)}/></label>{preset&&<p role={tooLong?'alert':undefined}>{Array.from(prompt.trim()).length} / 600 字符；按最多 2 倍计费字符预占，实际多余预占退回。</p>}{error&&<p role="alert">{error}</p>}{unknown?<button className="button secondary" disabled={busy} onClick={()=>void reconcile()}>核对原提交</button>:<button className="button secondary" disabled={busy||!!active||!selected||!prompt.trim()||tooLong||(preset&&!voices.length)} onClick={()=>void readQuote()}>{busy?'正在处理':'读取当前费用'}</button>}{quote&&quote.signature===signature&&<div className="taw-quote" aria-label="确认生成费用"><CreativeQuoteDetails quote={quote.value}/>{!quote.value.sufficientBalance&&<p role="alert">可用积分不足</p>}<button className="button primary" disabled={busy||!!active||!quote.value.sufficientBalance} onClick={()=>void submit()}>确认费用并生成</button></div>}</section><section className="taw-result" aria-label="生成结果">{task?<><h2>{task.status==='succeeded'?'生成完成':task.stage||task.status}</h2>{active&&<progress max={100} value={task.progress??undefined}/>}<p>{task.error}</p>{(task.text||task.partialText)&&<pre>{task.text||task.partialText}</pre>}{task.outputs.map(asset=><div key={asset.id}>{asset.mime.startsWith('audio/')&&<audio controls src={asset.url}/>}<a href={asset.url} download={asset.name}>下载 {asset.name}</a></div>)}</>:<p>生成结果将在这里显示。</p>}</section></div></div>;
}
